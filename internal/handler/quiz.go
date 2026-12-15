package handler

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/go-sql-driver/mysql"

	"github.com/MR-MonkeyRay/open-daily-english/internal/formatter"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/quiz"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
)

const (
	quizPath         = "/api/v1/quiz"
	invalidQuizQuery = "Invalid Query Parameter"
)

var (
	quizFormats  = stringSet([]string{formatter.FormatJSON})
	quizParams   = stringSet([]string{"seed", "diff", "tag", "offset", "count", "revision", "word", "format"})
	quizExamTags = stringSet([]string{"zk", "gk", "cet4", "cet6", "ky", "kaoyan", "ielts", "toefl", "gre"})
	quizRevision = regexp.MustCompile(`^q1\.[0-9]{1,20}$`)
	quizInteger  = regexp.MustCompile(`^[+-]?[0-9]+$`)
)

type quizRequest struct {
	seed                [16]byte
	revision            string
	words               []string
	tags                map[string]bool
	diff, offset, count int
}

type quizQueryError struct{ title, detail string }

func parseQuizRequest(query url.Values) (quizRequest, *quizQueryError) {
	var req quizRequest
	for key, values := range query {
		if !quizParams[key] {
			return req, &quizQueryError{invalidQuizQuery, "unknown quiz query parameter"}
		}
		if key != "word" && len(values) != 1 {
			return req, &quizQueryError{invalidQuizQuery, key + " must be specified at most once"}
		}
	}
	seed := query.Get("seed")
	if len(seed) != 32 || strings.ToLower(seed) != seed {
		return req, &quizQueryError{invalidQuizQuery, "seed must be 32 lowercase hexadecimal digits"}
	}
	if _, err := hex.Decode(req.seed[:], []byte(seed)); err != nil {
		return req, &quizQueryError{invalidQuizQuery, "seed must be 32 lowercase hexadecimal digits"}
	}
	if query.Has("revision") {
		req.revision = query.Get("revision")
		if !quizRevision.MatchString(req.revision) {
			return req, &quizQueryError{invalidQuizQuery, "revision must be q1. followed by 1 to 20 decimal digits"}
		}
	}
	if words, review := query["word"]; review {
		if query.Has("diff") || query.Has("tag") || query.Has("offset") || query.Has("count") {
			return req, &quizQueryError{invalidQuizQuery, "word cannot be combined with diff, tag, offset, or count"}
		}
		if len(words) < 1 || len(words) > 5 {
			return req, &quizQueryError{invalidQuizQuery, "review mode requires 1 to 5 words"}
		}
		seen := make(map[string]bool, len(words))
		for _, word := range words {
			if !utf8.ValidString(word) || word == "" || utf8.RuneCountInString(word) > 128 {
				return req, &quizQueryError{invalidQuizQuery, "each word must contain 1 to 128 Unicode code points"}
			}
			if seen[word] {
				return req, &quizQueryError{invalidQuizQuery, "review words must be distinct"}
			}
			seen[word] = true
		}
		req.words = words
		return req, nil
	}
	if query.Has("tag") {
		req.tags = parseCSVSet(query.Get("tag"))
		if len(req.tags) == 0 {
			return req, &quizQueryError{invalidQuizQuery, "tag must contain at least one exam code"}
		}
		for tag := range req.tags {
			if !quizExamTags[tag] {
				return req, &quizQueryError{invalidQuizQuery, "unknown exam code in tag"}
			}
		}
		if req.tags["ky"] || req.tags["kaoyan"] {
			req.tags["ky"], req.tags["kaoyan"] = true, true
		}
	}
	for _, field := range []struct {
		name, rangeTitle     string
		dst                  *int
		defaultVal, min, max int
	}{
		{"diff", "Invalid Diff Parameter", &req.diff, 0, 0, 5},
		{"offset", invalidQuizQuery, &req.offset, 0, 0, math.MaxInt32},
		{"count", "Invalid Count Parameter", &req.count, 10, 1, 10},
	} {
		if !query.Has(field.name) {
			*field.dst = field.defaultVal
			continue
		}
		raw := query.Get(field.name)
		if !quizInteger.MatchString(raw) {
			return req, &quizQueryError{invalidQuizQuery, field.name + " must be an integer"}
		}
		value, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || value < int64(field.min) || value > int64(field.max) {
			return req, &quizQueryError{field.rangeTitle, fmt.Sprintf("%s must be between %d and %d", field.name, field.min, field.max)}
		}
		*field.dst = int(value)
	}
	if req.offset > 0 && req.revision == "" {
		return req, &quizQueryError{invalidQuizQuery, "revision is required when offset is greater than zero"}
	}
	return req, nil
}

func (a *API) handleQuiz(w http.ResponseWriter, r *http.Request, snap *sampler.Snapshot) {
	query := requestQuery(r)
	req, problem := parseQuizRequest(query)
	if problem != nil {
		formatter.WriteProblem(w, http.StatusBadRequest, problem.title, problem.detail)
		return
	}
	explicit, ok := formatter.Normalize(query.Get("format"))
	// An explicit query format still has to be valid when a suffix is supplied.
	if query.Has("format") && (!ok || explicit != formatter.FormatJSON) {
		writeNegotiationProblem(w, formatter.ErrUnsupportedFormat)
		return
	}
	if _, err := formatter.Resolve(r, explicit, pathExtFromContext(r), quizFormats); err != nil {
		if !errors.Is(err, formatter.ErrNotAcceptable) {
			err = formatter.ErrUnsupportedFormat
		}
		writeNegotiationProblem(w, err)
		return
	}
	revision := "q1." + strconv.FormatUint(snap.Version, 10)
	if req.revision != "" && req.revision != revision {
		formatter.WriteProblem(w, http.StatusConflict, "Quiz Revision Changed", "the requested quiz revision does not match the current dataset")
		return
	}
	meta := quiz.Meta{ResponseMeta: a.buildMeta(a.clk.Now(), snap.Version, 0, "", ""), Revision: revision}
	if req.words != nil {
		data, err := a.readQuizReview(r.Context(), snap, req)
		if err != nil {
			writeQuizReadError(w, r, snap.Version, err)
			return
		}
		meta.Count = len(data.Questions)
		writeQuizJSON(w, r, quiz.Envelope[quiz.ReviewData]{Data: data, Meta: meta})
		return
	}
	data, err := a.readQuizRandom(r.Context(), snap, req)
	if err != nil {
		writeQuizReadError(w, r, snap.Version, err)
		return
	}
	meta.Count = len(data.Questions)
	writeQuizJSON(w, r, quiz.Envelope[quiz.RandomData]{Data: data, Meta: meta})
}

type quizPromptPlan struct {
	id          uint32
	diff        int
	distractors []uint32
}

func planQuizPrompt(snap *sampler.Snapshot, seed [16]byte, id uint32) quizPromptPlan {
	diff, _, ok := snap.QuizWordInfo(id)
	if !ok {
		return quizPromptPlan{}
	}
	return quizPromptPlan{id: id, diff: diff, distractors: snap.QuizDistractorIDs(seed, id)}
}

func fetchQuizBatch(r quiz.Reader, plans []quizPromptPlan) (map[uint32]lexicon.Word, error) {
	seen := make(map[uint32]bool)
	var ids []uint32
	add := func(id uint32) {
		if !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	for _, plan := range plans {
		if plan.diff == 0 {
			continue
		}
		add(plan.id)
		for _, id := range plan.distractors {
			add(id)
		}
	}
	return r.FetchWords(ids)
}

func (p quizPromptPlan) assemble(snap *sampler.Snapshot, seed [16]byte, words map[uint32]lexicon.Word) (quiz.Question, bool) {
	prompt, found := words[p.id]
	if p.diff == 0 || !found {
		return quiz.Question{}, false
	}
	candidates := make([]quiz.Candidate, 0, len(p.distractors))
	for _, id := range p.distractors {
		if word, found := words[id]; found {
			if diff, _, ok := snap.QuizWordInfo(id); ok {
				candidates = append(candidates, quiz.Candidate{Word: word, Diff: diff})
			}
		}
	}
	question, skip := quiz.AssembleQuestion(prompt, p.diff, candidates, seed, snap.Version)
	return question, skip == quiz.NoSkip
}

func (a *API) readQuizRandom(ctx context.Context, snap *sampler.Snapshot, req quizRequest) (quiz.RandomData, error) {
	page := snap.QuizDeckPageFiltered(req.seed, req.diff, req.tags, req.offset, req.count)
	plans := make([]quizPromptPlan, len(page.IDs))
	for i, id := range page.IDs {
		plans[i] = planQuizPrompt(snap, req.seed, id)
	}
	var words map[uint32]lexicon.Word
	err := a.db.WithQuizRead(ctx, snap.Version, func(r quiz.Reader) error {
		var err error
		words, err = fetchQuizBatch(r, plans)
		return err
	})
	if err != nil {
		return quiz.RandomData{}, err
	}
	data := quiz.RandomData{Page: quiz.Page{Offset: req.offset, CandidateTotal: page.CandidateTotal}}
	if !page.Exhausted {
		data.Page.NextOffset = new(req.offset + page.Scanned)
	}
	for _, plan := range plans {
		if question, ok := plan.assemble(snap, req.seed, words); ok {
			data.Questions = append(data.Questions, question)
		}
	}
	data.Page.Skipped = page.Scanned - len(data.Questions)
	return data, nil
}

func (a *API) readQuizReview(ctx context.Context, snap *sampler.Snapshot, req quizRequest) (quiz.ReviewData, error) {
	plans := make([]quizPromptPlan, len(req.words))
	var resolved map[string]uint32
	var words map[uint32]lexicon.Word
	err := a.db.WithQuizRead(ctx, snap.Version, func(r quiz.Reader) error {
		var err error
		if resolved, err = r.ResolveHeadwords(req.words); err != nil {
			return err
		}
		for i, word := range req.words {
			if id, ok := resolved[word]; ok {
				plans[i] = planQuizPrompt(snap, req.seed, id)
			}
		}
		words, err = fetchQuizBatch(r, plans)
		return err
	})
	if err != nil {
		return quiz.ReviewData{}, err
	}
	var data quiz.ReviewData
	for i, word := range req.words {
		_, found := resolved[word]
		var reason quiz.UnavailableReason
		switch {
		case !found:
			reason = quiz.WordNotFound
		case plans[i].diff == 0:
			reason = quiz.NotInCore
		default:
			if question, ok := plans[i].assemble(snap, req.seed, words); ok {
				data.Questions = append(data.Questions, question)
				continue
			}
			reason = quiz.NotEnoughOptions
		}
		data.Unavailable = append(data.Unavailable, quiz.Unavailable{Word: word, Reason: reason})
	}
	return data, nil
}

func writeQuizReadError(w http.ResponseWriter, r *http.Request, version uint64, err error) {
	if errors.Is(err, quiz.ErrSnapshotMismatch) {
		writeDatasetNotReady(w, r)
		return
	}
	// A storage diagnostic could contain request input. Log only safe context.
	attrs := []any{"dataset_version", version, "request_id", requestID(r.Context())}
	category := "other"
	var mysqlErr *mysql.MySQLError
	switch {
	case errors.Is(err, context.DeadlineExceeded):
		category = "timeout"
	case errors.Is(err, context.Canceled):
		category = "canceled"
	case errors.As(err, &mysqlErr):
		category = "mysql"
		attrs = append(attrs, "mysql_errno", uint(mysqlErr.Number))
	}
	slog.ErrorContext(r.Context(), "Quiz read failed", append(attrs, "category", category)...)
	writeServerError(w, r, http.StatusInternalServerError, "Word Query Error", "quiz read", nil)
}

func writeQuizJSON(w http.ResponseWriter, r *http.Request, env any) {
	w.Header().Set("Cache-Control", "no-store")
	// Encode before writing and never hand the quiz payload to the ETag path.
	body, err := json.Marshal(env)
	if err != nil {
		slog.ErrorContext(r.Context(), "Quiz response encoding failed", "request_id", requestID(r.Context()), "category", "other")
		writeServerError(w, r, http.StatusInternalServerError, "Response Encoding Error", "quiz response encoding", nil)
		return
	}
	w.Header().Add("Vary", "Accept")
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if r.Method == http.MethodHead {
		w.Header().Set("Content-Length", strconv.Itoa(len(body)))
		return
	}
	_, _ = w.Write(body)
}
