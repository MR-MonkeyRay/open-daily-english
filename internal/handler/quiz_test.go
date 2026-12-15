package handler_test

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/handler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/quiz"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/usagestats"
	"github.com/go-sql-driver/mysql"
	"github.com/google/go-cmp/cmp"
)

const (
	quizPath = "/api/v1/quiz"
	quizSeed = "42000000000000000000000000000000"
	quizURL  = quizPath + "?seed=" + quizSeed
)

func quizFixture() (*memStore, *sampler.Snapshot) {
	st := newMemStore()
	st.words = make(map[uint32]lexicon.Word)
	labels := []string{"港口", "果园", "草地", "走廊", "河流", "山脉", "森林", "海洋", "城市", "村庄", "湖泊", "公路", "隧道"}
	tags := map[uint32][]string{
		1: {"ky"}, 2: {"kaoyan"}, 3: {"ky", "kaoyan", "cet4"}, 4: {"cet6"},
		101: {"cet4", "toefl"}, 102: {"cet4"},
	}
	entries := make([]sampler.WordEntry, 0, len(labels)+3)
	add := func(id uint32, headword, label, cefr string, core bool) {
		word := lexicon.Word{
			ID: id, Word: headword, CEFR: cefr,
			Senses: []lexicon.Sense{{POS: "n", ZH: label, Source: "curated"}},
		}
		if id%2 == 0 {
			word.CEFRSource = "curated"
			word.IPA = &lexicon.IPA{US: "/t/"}
			word.Senses[0].EN = "a test definition"
			word.Senses = append([]lexicon.Sense{{POS: "v", EN: "no Chinese label"}}, word.Senses...)
		}
		st.words[id] = word
		entries = append(entries, sampler.WordEntry{ID: id, Headword: headword, CEFR: cefr, POSMask: 1, DailyEligible: core, Tags: tags[id]})
	}
	for i, label := range labels {
		add(uint32(i+1), fmt.Sprintf("word-%02d", i+1), label, "B1", true)
	}
	add(101, "Xerox", "复印机", "B1", false)
	add(102, "the", "定冠词", "A1", true)
	add(103, "lost", "失去", "C1", true)
	st.quizMissingIDs = map[uint32]bool{103: true}
	snap := sampler.NewSnapshot(42, len(entries), 0, 1, "", entries, []sampler.QuoteEntry{{ID: 10}})
	return st, snap
}

func quizMux(st *memStore, snap *sampler.Snapshot) http.Handler {
	return handler.New(st, memSnapProvider{snap: snap}, fakeClock{tz: "UTC"}, handler.Options{}).Routes()
}

func quizBody[D quiz.RandomData | quiz.ReviewData](t *testing.T, st *memStore, rec *httptest.ResponseRecorder) quiz.Envelope[D] {
	t.Helper()
	checkQuizShape(t, st, rec)
	var env quiz.Envelope[D]
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatal(err)
	}
	return env
}

func checkQuizShape(t *testing.T, st *memStore, rec *httptest.ResponseRecorder) {
	t.Helper()
	checkQuizHeaders(t, rec)
	if rec.Code != http.StatusOK {
		t.Fatalf("quiz status = %d: %s", rec.Code, rec.Body)
	}
	// Preserve the distinction between an omitted key and an explicit null.
	var wire struct {
		Meta struct {
			Count          json.RawMessage
			DatasetVersion uint64 `json:"dataset_version"`
			Revision       string
		}
		Data struct {
			Questions []struct {
				Prompt   quiz.Prompt
				Options  []quiz.Option
				AnswerID uint32 `json:"answer_id"`
			}
			Unavailable json.RawMessage
			Page        *struct {
				Offset         int
				Skipped        int
				CandidateTotal int             `json:"candidate_total"`
				NextOffset     json.RawMessage `json:"next_offset"`
			}
		}
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &wire); err != nil {
		t.Fatal(err)
	}
	if wire.Data.Questions == nil || (wire.Data.Page == nil && wire.Data.Unavailable == nil) {
		t.Fatalf("missing quiz questions or mode-specific data: %s", rec.Body)
	}
	n := len(wire.Data.Questions)
	if n == 0 && wire.Meta.Count != nil || n > 0 && string(wire.Meta.Count) != strconv.Itoa(n) {
		t.Errorf("meta.count = %q for %d questions; must be omitted for zero", wire.Meta.Count, n)
	}
	if wire.Meta.DatasetVersion != 42 || wire.Meta.Revision != fmt.Sprintf("q1.%d", wire.Meta.DatasetVersion) {
		t.Errorf("inconsistent quiz metadata: %+v", wire.Meta)
	}
	if page := wire.Data.Page; page != nil && page.Offset+page.Skipped+n >= page.CandidateTotal && string(page.NextOffset) != "null" {
		t.Errorf("exhausted page.next_offset = %q, want explicit null", page.NextOffset)
	}
	checkWord := func(id uint32, cefr string, ipa *lexicon.IPA) {
		t.Helper()
		word, ok := st.words[id]
		if !ok || cefr != word.CEFR || !cmp.Equal(ipa, word.IPA) {
			t.Errorf("word %d: got cefr=%q ipa=%+v, want %q %+v", id, cefr, ipa, word.CEFR, word.IPA)
		}
	}
	for _, q := range wire.Data.Questions {
		p := q.Prompt
		checkWord(p.ID, p.CEFR, p.IPA)
		if len(q.Options) != 4 {
			t.Errorf("prompt %d: got %d options, want 4", p.ID, len(q.Options))
		}
		matches := 0
		for _, opt := range q.Options {
			checkWord(opt.ID, opt.CEFR, opt.IPA)
			if opt.ID == q.AnswerID {
				matches++
				if p.POS != opt.LabelPOS {
					t.Errorf("prompt %d: pos = %q, answer label_pos = %q", p.ID, p.POS, opt.LabelPOS)
				}
			}
			if i := opt.LabelSenseIndex; i < 0 || i >= len(opt.Senses) || opt.Label != opt.Senses[i].ZH {
				t.Errorf("option %d: label %q does not match sense %d: %+v", opt.ID, opt.Label, i, opt.Senses)
			}
			if opt.Diff != p.Diff {
				t.Errorf("option %d: diff = %d, prompt %d diff = %d", opt.ID, opt.Diff, p.ID, p.Diff)
			}
		}
		if q.AnswerID != p.ID || matches != 1 {
			t.Errorf("prompt %d: answer_id = %d with %d matching options", p.ID, q.AnswerID, matches)
		}
	}
}

func checkQuizHeaders(t *testing.T, rec *httptest.ResponseRecorder) {
	t.Helper()
	if got := rec.Header().Values("X-Dataset-Version"); !slices.Equal(got, []string{"42"}) {
		t.Errorf("X-Dataset-Version = %q, want only 42", got)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", got)
	}
	if got := rec.Header().Get("ETag"); got != "" {
		t.Errorf("unexpected quiz ETag %q", got)
	}
}

func checkQuizProblem(t *testing.T, rec *httptest.ResponseRecorder, status int, title string) {
	t.Helper()
	checkQuizHeaders(t, rec)
	var problem lexicon.ProblemDetails
	if err := json.Unmarshal(rec.Body.Bytes(), &problem); err != nil || rec.Code != status ||
		problem.Status != status || problem.Title != title {
		t.Fatalf("quiz status/body = %d / %s; want %d %s", rec.Code, rec.Body, status, title)
	}
}

func TestQuizParameterValidation(t *testing.T) {
	const invalid = "Invalid Query Parameter"
	for _, tc := range []struct {
		name, suffix, title string
		noSeed              bool
	}{
		{"missing seed", "", invalid, true},
		{"missing review seed", "word=word-01", invalid, true},
		{"empty seed", "seed=", invalid, true},
		{"short seed", "seed=42", invalid, true},
		{"uppercase seed", "seed=ABCDEFabcdefabcdefabcdefabcdefab", invalid, true},
		{"nonhex seed", "seed=zz" + quizSeed[2:], invalid, true},
		{"unknown", "theme=light", invalid, false},
		{"projection", "include=senses", invalid, false},
		{"ipa variant", "ipa_variant=uk", invalid, false},
		{"pool", "pool=core", invalid, false},
		{"malformed query encoding", "word=%ZZ", invalid, false},
		{"revision empty", "revision=", invalid, false},
		{"revision prefix", "revision=q2.42", invalid, false},
		{"revision malformed", "revision=q1.-42", invalid, false},
		{"revision too long", "revision=q1.123456789012345678901", invalid, false},
		{"diff empty", "diff=", invalid, false},
		{"diff not integer", "diff=1.2", invalid, false},
		{"diff negative", "diff=-1", "Invalid Diff Parameter", false},
		{"diff too large", "diff=6", "Invalid Diff Parameter", false},
		{"diff overflows", "diff=9999999999999999999999", "Invalid Diff Parameter", false},
		{"tag empty", "tag=", invalid, false},
		{"tag blank", "tag=++", invalid, false},
		{"tag comma only", "tag=,+,", invalid, false},
		{"tag not an exam", "tag=ngsl", invalid, false},
		{"tag unknown among valid", "tag=cet4,unknown", invalid, false},
		{"review with tag", "word=May&tag=gre", invalid, false},
		{"count empty", "count=", invalid, false},
		{"count not integer", "count=two", invalid, false},
		{"count too small", "count=0", "Invalid Count Parameter", false},
		{"count too large", "count=11", "Invalid Count Parameter", false},
		{"offset empty", "offset=", invalid, false},
		{"offset negative", "offset=-1", invalid, false},
		{"offset too large", "offset=2147483648&revision=q1.42", invalid, false},
		{"offset not integer", "offset=1.0", invalid, false},
		{"offset missing revision", "offset=1", invalid, false},
		{"review with diff", "word=May&diff=0", invalid, false},
		{"review with offset", "word=May&offset=0", invalid, false},
		{"review with count", "word=May&count=10", invalid, false},
		{"empty word", "word=", invalid, false},
		{"long word", "word=" + url.QueryEscape(strings.Repeat("字", 129)), invalid, false},
		{"invalid utf8", "word=%ff", invalid, false},
		{"too many words", "word=a&word=b&word=c&word=d&word=e&word=f", invalid, false},
		{"duplicate words", "word=May&word=%4Day", invalid, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			st, snap := quizFixture()
			target := quizURL + "&" + tc.suffix
			if tc.noSeed {
				target = quizPath + "?" + tc.suffix
			}
			checkQuizProblem(t, get(quizMux(st, snap), target), 400, tc.title)
			if st.storeCalls.Load() != 0 {
				t.Error("invalid request read the store")
			}
		})
	}
	st, snap := quizFixture()
	mux := quizMux(st, snap)
	for _, param := range []string{"diff=3", "tag=cet4", "offset=0", "count=3", "revision=q1.42", "format=json"} {
		t.Run("repeated "+param, func(t *testing.T) {
			checkQuizProblem(t, get(mux, quizURL+"&"+param+"&"+param), 400, invalid)
		})
	}
	checkQuizProblem(t, get(mux, quizURL+"&seed="+quizSeed), 400, invalid)
	if st.storeCalls.Load() != 0 {
		t.Error("duplicate parameters read the store")
	}
}

func TestQuizMethodsAndFormats(t *testing.T) {
	st, snap := quizFixture()
	mux := quizMux(st, snap)
	for _, tc := range []struct {
		name, method, suffix, extra, accept string
		status                              int
		title                               string
	}{
		{"default", "GET", "", "", "", 200, ""},
		{"suffix", "GET", ".json", "", "application/xml", 200, ""},
		{"query format", "GET", "", "&format=json", "application/xml", 200, ""},
		{"uppercase format", "GET", "", "&format=JSON", "application/xml", 200, ""},
		{"spaced format", "GET", "", "&format=%20json", "", 200, ""},
		{"normalized format with suffix", "GET", ".JSON", "&format=JsOn%20", "", 200, ""},
		{"accept", "GET", "", "", "application/json", 200, ""},
		{"yaml suffix", "GET", ".yaml", "", "", 400, "Unsupported Format"},
		{"xml format", "GET", "", "&format=xml", "", 400, "Unsupported Format"},
		{"empty format", "GET", "", "&format=", "", 400, "Unsupported Format"},
		{"blank format", "GET", "", "&format=%20", "", 400, "Unsupported Format"},
		{"empty format with suffix", "GET", ".json", "&format=", "", 400, "Unsupported Format"},
		{"bad query with json suffix", "GET", ".json", "&format=xml", "", 400, "Unsupported Format"},
		{"not acceptable", "GET", "", "", "application/yaml", 406, "Not Acceptable"},
		{"not acceptable q=0", "GET", "", "", "application/json;q=0", 406, "Not Acceptable"},
		{"post", "POST", ".json", "", "", 405, "Method Not Allowed"},
		{"head", "HEAD", ".json", "", "", 200, ""},
		{"options", "OPTIONS", ".json", "", "", 204, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			target := quizPath + tc.suffix + "?seed=" + quizSeed + tc.extra
			req := httptest.NewRequest(tc.method, target, nil)
			req.Header.Set("Accept", tc.accept)
			req.Header.Set("If-None-Match", "*")
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			if rec.Code != tc.status {
				t.Fatalf("status = %d, want %d: %s", rec.Code, tc.status, rec.Body)
			}
			if rec.Header().Get("Access-Control-Allow-Origin") != "*" ||
				rec.Header().Get("Access-Control-Allow-Methods") != "GET, HEAD, OPTIONS" {
				t.Errorf("missing shared CORS headers: %v", rec.Header())
			}
			if tc.status == 405 && rec.Header().Get("Allow") != "GET, HEAD, OPTIONS" {
				t.Errorf("Allow = %q", rec.Header().Get("Allow"))
			}
			if tc.title != "" {
				checkQuizProblem(t, rec, tc.status, tc.title)
				return
			}
			if tc.method == "GET" {
				checkQuizShape(t, st, rec)
			} else {
				checkQuizHeaders(t, rec)
				if rec.Body.Len() != 0 {
					t.Errorf("%s returned %d body bytes", tc.method, rec.Body.Len())
				}
				if tc.method == "HEAD" {
					getRec := get(mux, target)
					if rec.Header().Get("Content-Length") != strconv.Itoa(getRec.Body.Len()) {
						t.Errorf("HEAD length = %q; GET size = %d", rec.Header().Get("Content-Length"), getRec.Body.Len())
					}
				}
			}
			if tc.status == 200 && (rec.Header().Get("Content-Type") != "application/json; charset=utf-8" || rec.Header().Get("Vary") != "Accept") {
				t.Errorf("wrong JSON headers: %v", rec.Header())
			}
		})
	}
}

func TestQuizRedirectHeaders(t *testing.T) {
	st, snap := quizFixture()
	mux := quizMux(st, snap)
	for _, path := range []string{"/api/v1//quiz", "/api/v1/quiz/../quiz", "/api/v1//quiz.json"} {
		t.Run(path, func(t *testing.T) {
			rec := get(mux, path+"?seed="+quizSeed)
			if rec.Code != http.StatusTemporaryRedirect {
				t.Fatalf("status = %d, want 307", rec.Code)
			}
			checkQuizHeaders(t, rec)
		})
	}
}

func TestQuizRateLimit(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		st, snap := quizFixture()
		mux := handler.New(st, memSnapProvider{snap: snap}, fakeClock{tz: "UTC"}, handler.Options{
			RateLimitEnabled: true, RateLimitRPS: 1, RateLimitBurst: 1,
		}).Routes()
		quizBody[quiz.RandomData](t, st, get(mux, quizURL))
		rec := get(mux, quizURL)
		checkRateLimitProblem(t, rec)
		checkQuizHeaders(t, rec)
	})
}

func TestQuizWithoutSnapshot(t *testing.T) {
	st, _ := quizFixture()
	rec := get(quizMux(st, nil), quizURL)
	checkProblem(t, rec, 503, "Dataset Not Ready", "The service is temporarily unavailable.")
	if rec.Header().Values("X-Dataset-Version") != nil || rec.Header().Get("ETag") != "" || st.storeCalls.Load() != 0 {
		t.Errorf("unexpected headers or store access without a snapshot: %v, calls=%d", rec.Header(), st.storeCalls.Load())
	}
}

func TestQuizRevisionAndReadErrors(t *testing.T) {
	const private = "private-headword"
	cause := errors.New(private + " " + quizSeed)
	for _, tc := range []struct {
		name, suffix, title string
		status              int
		category            string
		mysqlErrno          uint
		readErr, lookupErr  error
		fetchErr            error
		calls               int32
	}{
		{name: "random stale", suffix: "&offset=1&revision=q1.41", title: "Quiz Revision Changed", status: 409},
		{name: "tagged stale", suffix: "&tag=cet4&offset=1&revision=q1.41", title: "Quiz Revision Changed", status: 409},
		{name: "review stale", suffix: "&word=" + private + "&revision=q1.41", title: "Quiz Revision Changed", status: 409},
		{name: "leading zero", suffix: "&revision=q1.042", title: "Quiz Revision Changed", status: 409},
		{name: "uint64 overflow", suffix: "&revision=q1.18446744073709551616", title: "Quiz Revision Changed", status: 409},
		{name: "version mismatch", title: "Dataset Not Ready", status: 503, readErr: quiz.ErrSnapshotMismatch, calls: 1},
		{name: "empty tag deck version mismatch", suffix: "&tag=toefl", title: "Dataset Not Ready", status: 503, readErr: quiz.ErrSnapshotMismatch, calls: 1},
		{name: "1412 wrapped as mismatch", suffix: "&word=word-01", title: "Dataset Not Ready", status: 503,
			fetchErr: fmt.Errorf("%w: Error 1412: table definition changed", quiz.ErrSnapshotMismatch), calls: 1},
		{name: "resolve error", suffix: "&word=" + private, title: "Word Query Error", status: 500, lookupErr: cause, calls: 1, category: "other"},
		{name: "hydrate error", title: "Word Query Error", status: 500, fetchErr: cause, calls: 1, category: "other"},
		{name: "tagged hydrate error", suffix: "&tag=cet4,cet6", title: "Word Query Error", status: 500, fetchErr: cause, calls: 1, category: "other"},
		{name: "begin error", title: "Word Query Error", status: 500, readErr: fmt.Errorf("begin: %w", cause), calls: 1, category: "other"},
		{name: "deadline", title: "Word Query Error", status: 500, readErr: fmt.Errorf("%s: %w", private, context.DeadlineExceeded), calls: 1, category: "timeout"},
		{name: "canceled", title: "Word Query Error", status: 500, readErr: context.Canceled, calls: 1, category: "canceled"},
		{name: "mysql", suffix: "&word=" + private, title: "Word Query Error", status: 500, calls: 1, category: "mysql", mysqlErrno: 1267,
			lookupErr: fmt.Errorf("lookup: %w", &mysql.MySQLError{Number: 1267, Message: cause.Error()})},
	} {
		t.Run(tc.name, func(t *testing.T) {
			logs := captureLogs(t)
			st, snap := quizFixture()
			st.quizReadErr, st.lookupErr, st.wordsErr = tc.readErr, tc.lookupErr, tc.fetchErr
			rec := get(quizMux(st, snap), quizURL+tc.suffix)
			checkQuizProblem(t, rec, tc.status, tc.title)
			if st.storeCalls.Load() != tc.calls {
				t.Errorf("store calls = %d, want %d", st.storeCalls.Load(), tc.calls)
			}
			for _, value := range []string{private, quizSeed, "seed=", "word=", "tag=", "cet4,cet6", context.Canceled.Error(), `"questions"`} {
				if strings.Contains(rec.Body.String(), value) || strings.Contains(logs.String(), value) {
					t.Errorf("error leaked %q or produced a partial page", value)
				}
			}
			if tc.status == 500 {
				var record map[string]any
				if err := json.NewDecoder(strings.NewReader(logs.String())).Decode(&record); err != nil {
					t.Fatal(err)
				}
				errno, hasErrno := record["mysql_errno"]
				if record["dataset_version"] != float64(42) || record["request_id"] != rec.Header().Get("X-Request-ID") ||
					record["category"] != tc.category || hasErrno != (tc.category == "mysql") ||
					(hasErrno && errno != float64(tc.mysqlErrno)) {
					t.Errorf("unexpected quiz error attributes: %s", logs)
				}
			}
		})
	}
}

func TestQuizRandomPagination(t *testing.T) {
	st, snap := quizFixture()
	mux := quizMux(st, snap)
	const target = quizURL + "&diff=3"
	replay := quizBody[quiz.RandomData](t, st, get(mux, target))
	if len(replay.Data.Questions) != 10 || replay.Meta.Count != 10 || replay.Meta.Revision != "q1.42" {
		t.Fatalf("default page size/revision: %+v", replay)
	}
	if diff := cmp.Diff(replay, quizBody[quiz.RandomData](t, st, get(mux, target))); diff != "" {
		t.Errorf("same seed did not replay (-first +second):\n%s", diff)
	}
	read := func(count int) []quiz.Question {
		t.Helper()
		var questions []quiz.Question
		for offset := 0; ; {
			calls := st.storeCalls.Load()
			path := fmt.Sprintf("%s&count=%d&offset=%d&revision=q1.42", target, count, offset)
			env := quizBody[quiz.RandomData](t, st, get(mux, path))
			page := env.Data.Page
			if st.storeCalls.Load() != calls+1 {
				t.Error("a random page must use one store transaction")
			}
			if page.CandidateTotal != 13 || page.Offset != offset || page.Skipped != 0 {
				t.Fatalf("unexpected page metadata: %+v", page)
			}
			questions = append(questions, env.Data.Questions...)
			if page.NextOffset == nil {
				break
			}
			if *page.NextOffset != offset+count || *page.NextOffset >= page.CandidateTotal {
				t.Fatalf("unexpected non-terminal next_offset = %d for offset %d count %d", *page.NextOffset, offset, count)
			}
			offset = *page.NextOffset
		}
		return questions
	}
	small, large := read(3), read(10)
	if diff := cmp.Diff(large, small); diff != "" {
		t.Errorf("changing page size changed questions or their order (-10 +3):\n%s", diff)
	}
	ids := quizPromptIDs(large)
	slices.Sort(ids)
	if want := []uint32{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13}; !slices.Equal(want, ids) {
		t.Errorf("deck IDs = %v, want %v", ids, want)
	}
	end := quizBody[quiz.RandomData](t, st, get(mux, target+"&offset=2147483647&revision=q1.42"))
	if end.Data.Questions == nil || len(end.Data.Questions) != 0 || end.Data.Page.NextOffset != nil ||
		end.Data.Page.Skipped != 0 || end.Data.Page.CandidateTotal != 13 || end.Data.Page.Offset != 2147483647 {
		t.Errorf("exhausted page = %+v", end.Data)
	}
}

func TestQuizExamTags(t *testing.T) {
	st, snap := quizFixture()
	mux := quizMux(st, snap)
	read := func(tags string) quiz.RandomData {
		t.Helper()
		return quizBody[quiz.RandomData](t, st, get(mux, quizURL+"&diff=3&tag="+url.QueryEscape(tags))).Data
	}
	ky := read("ky")
	ids := quizPromptIDs(ky.Questions)
	slices.Sort(ids)
	if !slices.Equal(ids, []uint32{1, 2, 3}) || ky.Page != (quiz.Page{CandidateTotal: 3}) {
		t.Fatalf("ky: got prompts %v and page %+v, want both spellings once each and their overlap once", ids, ky.Page)
	}
	for _, tags := range []string{"kaoyan", " KY,kaoyan, ky ,"} {
		if diff := cmp.Diff(ky, read(tags)); diff != "" {
			t.Errorf("tag=%q changed the alias deck (-ky +got):\n%s", tags, diff)
		}
	}
	// Only one tier-3 core prompt matches. Its three distractors must come
	// from outside the selected list; quizBody checks all four options.
	one := read(" CET4 ,cet4")
	if !slices.Equal(quizPromptIDs(one.Questions), []uint32{3}) || one.Page != (quiz.Page{CandidateTotal: 1}) {
		t.Errorf("cet4: got prompts %v and page %+v, want only prompt 3", quizPromptIDs(one.Questions), one.Page)
	}
	all := read("zk,gk,cet4,cet6,ky,kaoyan,ielts,toefl,gre")
	ids = quizPromptIDs(all.Questions)
	slices.Sort(ids)
	if !slices.Equal(ids, []uint32{1, 2, 3, 4}) || all.Page != (quiz.Page{CandidateTotal: 4}) {
		t.Errorf("all tags: got prompts %v and page %+v, want the union of the exam lists", ids, all.Page)
	}
	if diff := cmp.Diff(all, read("gre,toefl,ielts,kaoyan,ky,cet6,cet4,gk,zk")); diff != "" {
		t.Errorf("reversed tag order changed the deck (-first +reversed):\n%s", diff)
	}
	empty := read("toefl")
	if len(empty.Questions) != 0 || empty.Page != (quiz.Page{}) {
		t.Errorf("no matching core words: got %+v, want an empty exhausted page", empty)
	}
}

func TestQuizTaggedSkippedPage(t *testing.T) {
	st, snap := quizFixture()
	mux := quizMux(st, snap)
	st.quizMissingIDs[3], st.quizMissingIDs[4] = true, true
	const target = quizURL + "&diff=3&count=1"
	first := quizBody[quiz.RandomData](t, st, get(mux, target+"&tag=cet4,cet6")).Data
	if len(first.Questions) != 0 || first.Page.CandidateTotal != 2 || first.Page.Skipped != 1 ||
		first.Page.NextOffset == nil || *first.Page.NextOffset != 1 {
		t.Fatalf("first skipped page = %+v, want one more candidate", first)
	}
	last := quizBody[quiz.RandomData](t, st, get(mux, target+"&tag=cet6,cet4&offset=1&revision=q1.42")).Data
	if len(last.Questions) != 0 || last.Page != (quiz.Page{Offset: 1, CandidateTotal: 2, Skipped: 1}) {
		t.Errorf("last skipped page = %+v, want exhausted after two candidates", last)
	}
}

func TestQuizRandomMissingPromptAdvancesScan(t *testing.T) {
	st, snap := quizFixture()
	var seed [16]byte
	if _, err := hex.Decode(seed[:], []byte(quizSeed)); err != nil {
		t.Fatal(err)
	}
	id := snap.QuizDeckPage(seed, 3, 0, 1).IDs[0]
	st.quizMissingIDs[id] = true
	env := quizBody[quiz.RandomData](t, st, get(quizMux(st, snap), quizURL+"&diff=3&count=1"))
	page := env.Data.Page
	if env.Data.Questions == nil || len(env.Data.Questions) != 0 || page.Skipped != 1 ||
		page.NextOffset == nil || *page.NextOffset != 1 || page.CandidateTotal != 13 {
		t.Errorf("missing prompt produced %+v, want empty page advancing by one", env.Data)
	}
}

func TestQuizRandomDoesNotFallBackToAllWords(t *testing.T) {
	st := newMemStore()
	snap := sampler.NewSnapshot(42, 1, 0, 1, "", []sampler.WordEntry{{ID: 1}}, []sampler.QuoteEntry{{ID: 10}})
	env := quizBody[quiz.RandomData](t, st, get(quizMux(st, snap), quizURL))
	if env.Data.Questions == nil || len(env.Data.Questions) != 0 || env.Data.Page != (quiz.Page{}) {
		t.Errorf("quiz with no core = %+v, want an empty exhausted deck", env.Data)
	}
}

func TestQuizReviewOrderAndReasons(t *testing.T) {
	st, snap := quizFixture()
	mux := quizMux(st, snap)
	for _, tc := range []struct {
		params string
		ids    []uint32
		misses []quiz.Unavailable
	}{
		{
			"&word=word-02&word=Xerox&word=WORD-02&word=the&word=word-01", []uint32{2, 1},
			[]quiz.Unavailable{{Word: "Xerox", Reason: quiz.NotInCore}, {Word: "WORD-02", Reason: quiz.WordNotFound},
				{Word: "the", Reason: quiz.NotEnoughOptions}},
		},
		{
			"&word=lost&word=xerox&word=Xerox&word=word-01+&word=" + url.QueryEscape(strings.Repeat("字", 128)), nil,
			[]quiz.Unavailable{{Word: "lost", Reason: quiz.NotEnoughOptions}, {Word: "xerox", Reason: quiz.WordNotFound},
				{Word: "Xerox", Reason: quiz.NotInCore}, {Word: "word-01 ", Reason: quiz.WordNotFound},
				{Word: strings.Repeat("字", 128), Reason: quiz.WordNotFound}},
		},
		{"&word=word-03&revision=q1.42", []uint32{3}, []quiz.Unavailable{}},
	} {
		calls := st.storeCalls.Load()
		data := quizBody[quiz.ReviewData](t, st, get(mux, quizURL+tc.params)).Data
		if !slices.Equal(tc.ids, quizPromptIDs(data.Questions)) || !cmp.Equal(tc.misses, data.Unavailable) || data.Questions == nil {
			t.Errorf("review %s: questions %v, unavailable %v; want %v, %v",
				tc.params, quizPromptIDs(data.Questions), data.Unavailable, tc.ids, tc.misses)
		}
		if st.storeCalls.Load() != calls+1 {
			t.Error("a review batch must use one store transaction")
		}
	}
}

func quizPromptIDs(questions []quiz.Question) []uint32 {
	var ids []uint32
	for _, q := range questions {
		ids = append(ids, q.Prompt.ID)
	}
	return ids
}

func TestQuizContractParity(t *testing.T) {
	st, snap := quizFixture()
	mux := quizMux(st, snap)
	for _, tc := range []struct{ mode, request string }{
		{"random", quizURL + "&diff=3&count=3"},
		{"review", quizURL + "&word=word-01&word=Xerox&word=missing&word=the"},
	} {
		t.Run(tc.mode, func(t *testing.T) {
			rec := get(mux, tc.request)
			checkQuizShape(t, st, rec)
			raw, err := os.ReadFile(filepath.Join("..", "..", "api", "examples", "quiz-"+tc.mode+".json"))
			if err != nil {
				t.Fatal(err)
			}
			var got, want map[string]any
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(raw, &want); err != nil {
				t.Fatal(err)
			}
			checkQuizExampleShape(t, "$", want, got)
		})
	}
}

func checkQuizExampleShape(t *testing.T, path string, want, got any) {
	t.Helper()
	switch want := want.(type) {
	case map[string]any:
		fields, ok := got.(map[string]any)
		if !ok {
			t.Fatalf("%s: got %T, want object", path, got)
		}
		for field, value := range want {
			child := path + "." + field
			if gotValue, ok := fields[field]; ok {
				checkQuizExampleShape(t, child, value, gotValue)
			} else if !optionalQuizField(path, field) {
				t.Errorf("missing field %s", child)
			}
		}
		for field, value := range fields {
			if _, ok := want[field]; !ok {
				if !optionalQuizField(path, field) {
					t.Errorf("unexpected field %s.%s", path, field)
				} else {
					checkQuizExampleShape(t, path+"."+field, quizOptionalFields[field], value)
				}
			}
		}
	case []any:
		gotArray, ok := got.([]any)
		if !ok || len(gotArray) == 0 {
			t.Fatalf("%s: got %v, want nonempty array", path, got)
		}
		for _, value := range gotArray {
			checkQuizExampleShape(t, path+"[]", want[0], value)
		}
	default:
		if fmt.Sprintf("%T", want) != fmt.Sprintf("%T", got) {
			t.Errorf("%s: got %T, want %T", path, got, want)
		} else if strings.HasSuffix(path, ".meta.license_notice") && (want != handler.LicenseNotice || got != handler.LicenseNotice) {
			t.Errorf("%s: example=%q live=%q, want %q", path, want, got, handler.LicenseNotice)
		}
	}
}

var quizOptionalFields = map[string]any{
	"cefr": "", "cefr_source": "", "ipa": map[string]any{"uk": "", "us": ""},
	"uk": "", "us": "", "zh": "", "en": "", "source": "",
}

func optionalQuizField(path, field string) bool {
	switch {
	case strings.HasSuffix(path, ".ipa"):
		return field == "uk" || field == "us"
	case strings.HasSuffix(path, ".senses[]"):
		return field == "zh" || field == "en" || field == "source"
	case strings.HasSuffix(path, ".prompt") || strings.HasSuffix(path, ".options[]"):
		return field == "cefr" || field == "cefr_source" || field == "ipa"
	default:
		return false
	}
}

func TestQuizDoesNotChangePublicStats(t *testing.T) {
	st, snap := quizFixture()
	clk := fakeClock{now: time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC), tz: "UTC"}
	usage := usagestats.New(usagestats.Options{Enabled: true, Clock: clk})
	event := usagestats.Event{Endpoint: "daily", Format: "json"}
	usage.Record(event)
	mux := handler.New(st, memSnapProvider{snap: snap}, clk, handler.Options{UsageStats: usage}).Routes()
	before := get(mux, statsPath)
	statsResult(t, before)
	quizBody[quiz.RandomData](t, st, get(mux, quizURL))
	quizBody[quiz.RandomData](t, st, get(mux, quizURL+"&tag=ky,cet4"))
	quizBody[quiz.ReviewData](t, st, get(mux, quizURL+"&word=word-01"))
	after := get(mux, statsPath)
	statsResult(t, after)
	if before.Body.String() != after.Body.String() || before.Header().Get("ETag") != after.Header().Get("ETag") ||
		usage.Snapshot().TodayRequests(clk.Now()) != 1 {
		t.Fatal("quiz requests changed public statistics")
	}
}

type quizSnapshotCounter struct {
	memSnapProvider
	calls int
}

func (p *quizSnapshotCounter) Snapshot() *sampler.Snapshot {
	p.calls++
	if p.calls == 1 {
		return buildMemSnapshotVersion(41) // Reload between middleware and requireDataset.
	}
	return p.snap
}

type quizReadProbe struct {
	*memStore
	fetchCalls, resolveCalls int
	version                  uint64
	failAfterRead            error
}

func (s *quizReadProbe) WithQuizRead(ctx context.Context, version uint64, read func(quiz.Reader) error) error {
	s.version = version
	err := s.memStore.WithQuizRead(ctx, version, func(r quiz.Reader) error {
		return read(quizReaderProbe{Reader: r, owner: s})
	})
	if err != nil {
		return err
	}
	return s.failAfterRead
}

type quizReaderProbe struct {
	quiz.Reader
	owner *quizReadProbe
}

func (r quizReaderProbe) ResolveHeadwords(words []string) (map[string]uint32, error) {
	r.owner.resolveCalls++
	return r.Reader.ResolveHeadwords(words)
}

func (r quizReaderProbe) FetchWords(ids []uint32) (map[uint32]lexicon.Word, error) {
	r.owner.fetchCalls++
	seen := make(map[uint32]bool, len(ids))
	for _, id := range ids {
		if seen[id] {
			return nil, errors.New("duplicate quiz batch ID")
		}
		seen[id] = true
	}
	return r.Reader.FetchWords(ids)
}

func TestQuizUsesCapturedSnapshotAndHydratesOneBatch(t *testing.T) {
	for _, tc := range []struct {
		suffix    string
		resolve   int
		commitErr error
	}{
		{"&diff=3", 0, nil},
		{"&diff=3&tag=ky,cet6", 0, nil},
		{"&word=word-01&word=word-02", 1, nil},
		{"&count=2", 0, errors.New("commit failed")},
		{"&word=word-02", 1, errors.New("commit failed")},
	} {
		t.Run(tc.suffix, func(t *testing.T) {
			st, snap := quizFixture()
			s := &quizReadProbe{memStore: st, failAfterRead: tc.commitErr}
			p := &quizSnapshotCounter{memSnapProvider: memSnapProvider{snap: snap}}
			mux := handler.New(s, p, fakeClock{tz: "UTC"}, handler.Options{}).Routes()
			rec := get(mux, quizURL+tc.suffix)
			if tc.commitErr != nil {
				checkQuizProblem(t, rec, 500, "Word Query Error")
				if strings.Contains(rec.Body.String(), `"data"`) {
					t.Error("failed commit returned data")
				}
			} else {
				checkQuizShape(t, st, rec)
			}
			if p.calls != 2 || st.storeCalls.Load() != 1 || s.resolveCalls != tc.resolve ||
				s.fetchCalls != 1 || s.version != 42 {
				t.Errorf("snapshots=%d transactions=%d resolutions=%d batches=%d revision=%d header=%s",
					p.calls, st.storeCalls.Load(), s.resolveCalls, s.fetchCalls, s.version, rec.Header().Get("X-Dataset-Version"))
			}
		})
	}
}
