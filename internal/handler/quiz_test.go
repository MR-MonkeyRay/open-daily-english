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
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/handler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/quiz"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/usagestats"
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
		}
		st.words[id] = word
		entries = append(entries, sampler.WordEntry{ID: id, Headword: headword, CEFR: cefr, POSMask: 1, DailyEligible: core})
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

func quizBody[D quiz.RandomData | quiz.ReviewData](t *testing.T, rec *httptest.ResponseRecorder) quiz.Envelope[D] {
	t.Helper()
	checkQuizHeaders(t, rec)
	var env quiz.Envelope[D]
	if rec.Code != 200 {
		t.Fatalf("quiz status = %d: %s", rec.Code, rec.Body)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatal(err)
	}
	return env
}

func checkQuizHeaders(t *testing.T, rec *httptest.ResponseRecorder) {
	t.Helper()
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
	for _, param := range []string{"diff=3", "offset=0", "count=3", "revision=q1.42", "format=json"} {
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
		{"accept", "GET", "", "", "application/json", 200, ""},
		{"yaml suffix", "GET", ".yaml", "", "", 400, "Unsupported Format"},
		{"xml format", "GET", "", "&format=xml", "", 400, "Unsupported Format"},
		{"empty format", "GET", "", "&format=", "", 400, "Unsupported Format"},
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
			checkQuizHeaders(t, rec)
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
			if tc.method == "HEAD" || tc.method == "OPTIONS" {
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

func TestQuizRevisionAndReadErrors(t *testing.T) {
	const private = "private-headword"
	cause := errors.New(private + " " + quizSeed)
	for _, tc := range []struct {
		name, suffix, title string
		status              int
		unready             bool
		readErr, lookupErr  error
		fetchErr            error
		calls               int32
	}{
		{name: "random stale", suffix: "&offset=1&revision=q1.41", title: "Quiz Revision Changed", status: 409},
		{name: "review stale", suffix: "&word=" + private + "&revision=q1.41", title: "Quiz Revision Changed", status: 409},
		{name: "leading zero", suffix: "&revision=q1.042", title: "Quiz Revision Changed", status: 409},
		{name: "uint64 overflow", suffix: "&revision=q1.18446744073709551616", title: "Quiz Revision Changed", status: 409},
		{name: "snapshot absent", title: "Dataset Not Ready", status: 503, unready: true},
		{name: "version mismatch", title: "Dataset Not Ready", status: 503, readErr: quiz.ErrSnapshotMismatch, calls: 1},
		{name: "1412 wrapped as mismatch", suffix: "&word=word-01", title: "Dataset Not Ready", status: 503,
			fetchErr: fmt.Errorf("%w: Error 1412: table definition changed", quiz.ErrSnapshotMismatch), calls: 1},
		{name: "resolve error", suffix: "&word=" + private, title: "Word Query Error", status: 500, lookupErr: cause, calls: 1},
		{name: "hydrate error", title: "Word Query Error", status: 500, fetchErr: cause, calls: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			logs := captureLogs(t)
			st, snap := quizFixture()
			st.quizReadErr, st.lookupErr, st.wordsErr = tc.readErr, tc.lookupErr, tc.fetchErr
			if tc.unready {
				snap = nil
			}
			rec := get(quizMux(st, snap), quizURL+tc.suffix)
			checkQuizProblem(t, rec, tc.status, tc.title)
			if st.storeCalls.Load() != tc.calls {
				t.Errorf("store calls = %d, want %d", st.storeCalls.Load(), tc.calls)
			}
			for _, value := range []string{private, quizSeed, `"questions"`} {
				if strings.Contains(rec.Body.String(), value) || strings.Contains(logs.String(), value) {
					t.Errorf("error leaked %q or produced a partial page", value)
				}
			}
			if tc.status == 500 && (!strings.Contains(logs.String(), `"dataset_version":42`) ||
				!strings.Contains(logs.String(), rec.Header().Get("X-Request-ID"))) {
				t.Errorf("quiz error missing safe diagnostic context: %s", logs)
			}
		})
	}
}

func TestQuizRandomPagination(t *testing.T) {
	st, snap := quizFixture()
	mux := quizMux(st, snap)
	const target = quizURL + "&diff=3"
	replay := quizBody[quiz.RandomData](t, get(mux, target))
	if len(replay.Data.Questions) != 10 || replay.Meta.Count != 10 || replay.Meta.Revision != "q1.42" {
		t.Fatalf("default page size/revision: %+v", replay)
	}
	if diff := cmp.Diff(replay, quizBody[quiz.RandomData](t, get(mux, target))); diff != "" {
		t.Errorf("same seed did not replay (-first +second):\n%s", diff)
	}
	read := func(count int) []quiz.Question {
		t.Helper()
		var questions []quiz.Question
		for offset := 0; ; {
			calls := st.storeCalls.Load()
			path := fmt.Sprintf("%s&count=%d&offset=%d&revision=q1.42", target, count, offset)
			env := quizBody[quiz.RandomData](t, get(mux, path))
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
	end := quizBody[quiz.RandomData](t, get(mux, target+"&offset=2147483647&revision=q1.42"))
	if end.Data.Questions == nil || len(end.Data.Questions) != 0 || end.Data.Page.NextOffset != nil ||
		end.Data.Page.Skipped != 0 || end.Data.Page.CandidateTotal != 13 || end.Data.Page.Offset != 2147483647 {
		t.Errorf("exhausted page = %+v", end.Data)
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
	env := quizBody[quiz.RandomData](t, get(quizMux(st, snap), quizURL+"&diff=3&count=1"))
	page := env.Data.Page
	if env.Data.Questions == nil || len(env.Data.Questions) != 0 || page.Skipped != 1 ||
		page.NextOffset == nil || *page.NextOffset != 1 || page.CandidateTotal != 13 {
		t.Errorf("missing prompt produced %+v, want empty page advancing by one", env.Data)
	}
}

func TestQuizRandomDoesNotFallBackToAllWords(t *testing.T) {
	st := newMemStore()
	snap := sampler.NewSnapshot(42, 1, 0, 1, "", []sampler.WordEntry{{ID: 1}}, []sampler.QuoteEntry{{ID: 10}})
	env := quizBody[quiz.RandomData](t, get(quizMux(st, snap), quizURL))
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
		data := quizBody[quiz.ReviewData](t, get(mux, quizURL+tc.params)).Data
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
			if rec.Code != 200 {
				t.Fatalf("quiz status = %d: %s", rec.Code, rec.Body)
			}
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
			checkQuizShape(t, "$", want, got)
		})
	}
}

func checkQuizShape(t *testing.T, path string, want, got any) {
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
				checkQuizShape(t, child, value, gotValue)
			} else if !optionalQuizField(path, field) {
				t.Errorf("missing field %s", child)
			}
		}
		for field, value := range fields {
			if _, ok := want[field]; !ok {
				if !optionalQuizField(path, field) {
					t.Errorf("unexpected field %s.%s", path, field)
				} else {
					checkQuizShape(t, path+"."+field, quizOptionalFields[field], value)
				}
			}
		}
	case []any:
		gotArray, ok := got.([]any)
		if !ok || len(gotArray) == 0 {
			t.Fatalf("%s: got %v, want nonempty array", path, got)
		}
		if strings.HasSuffix(path, ".options") && len(gotArray) != 4 {
			t.Errorf("%s: got %d options, want 4", path, len(gotArray))
		}
		for _, value := range gotArray {
			checkQuizShape(t, path+"[]", want[0], value)
		}
	default:
		if fmt.Sprintf("%T", want) != fmt.Sprintf("%T", got) {
			t.Errorf("%s: got %T, want %T", path, got, want)
		}
	}
}

var quizOptionalFields = map[string]any{
	"cefr": "", "cefr_source": "", "ipa": map[string]any{"uk": "", "us": ""},
	"uk": "", "us": "", "zh": "", "en": "", "source": "", "count": float64(0),
}

func optionalQuizField(path, field string) bool {
	switch {
	case path == "$.meta":
		return field == "count"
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
	quizBody[quiz.RandomData](t, get(mux, quizURL))
	quizBody[quiz.ReviewData](t, get(mux, quizURL+"&word=word-01"))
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

func TestQuizCapturesOneSnapshotAndHydratesOneBatch(t *testing.T) {
	for _, tc := range []struct {
		suffix  string
		resolve int
	}{
		{"&diff=3", 0},
		{"&word=word-01&word=word-02", 1},
	} {
		t.Run(tc.suffix, func(t *testing.T) {
			st, snap := quizFixture()
			s := &quizReadProbe{memStore: st, failAfterRead: errors.New("commit failed")}
			p := &quizSnapshotCounter{memSnapProvider: memSnapProvider{snap: snap}}
			mux := handler.New(s, p, fakeClock{tz: "UTC"}, handler.Options{}).Routes()
			rec := get(mux, quizURL+tc.suffix)
			checkQuizProblem(t, rec, 500, "Word Query Error")
			if strings.Contains(rec.Body.String(), `"data"`) {
				t.Error("failed commit returned data")
			}
			if p.calls != 1 || st.storeCalls.Load() != 1 || s.resolveCalls != tc.resolve ||
				s.fetchCalls != 1 || s.version != 42 || rec.Header().Get("X-Dataset-Version") != "42" {
				t.Errorf("snapshots=%d transactions=%d resolutions=%d batches=%d revision=%d header=%s",
					p.calls, st.storeCalls.Load(), s.resolveCalls, s.fetchCalls, s.version, rec.Header().Get("X-Dataset-Version"))
			}
		})
	}
}
