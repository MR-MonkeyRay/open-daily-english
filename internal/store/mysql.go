// Package store implements MySQL data access and daily edition materialization.
package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/go-sql-driver/mysql"

	"github.com/MR-MonkeyRay/open-daily-english/internal/clock"
	"github.com/MR-MonkeyRay/open-daily-english/internal/lexicon"
	"github.com/MR-MonkeyRay/open-daily-english/internal/sampler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/store/dblock"
)

var nonAlphaNumRe = regexp.MustCompile(`[^a-zA-Z0-9]+`)

// MySQL provides read-mostly lexical queries and idempotent daily edition persistence.
type MySQL struct {
	db       *sql.DB
	recovery snapshotRecovery
}

// MySQLOption configures a store before the pool is used.
type MySQLOption func(*MySQL)

// WithRecoveryTimeout bounds a shared daily-edition recovery independently
// from any individual HTTP waiter.
func WithRecoveryTimeout(timeout time.Duration) MySQLOption {
	return func(s *MySQL) { s.recovery.timeout = timeout }
}

// NewMySQL opens a configured MySQL connection pool for dsn.
func NewMySQL(dsn string, maxOpen, maxIdle int, connMaxLifetime time.Duration, opts ...MySQLOption) (*MySQL, error) {
	db, err := sql.Open("mysql", dsn)
	if err != nil {
		return nil, fmt.Errorf("open mysql: %w", err)
	}
	return newPool(db, maxOpen, maxIdle, connMaxLifetime, opts), nil
}

// NewConfiguredMySQL opens a pool without using a serialized DSN or global TLS profile.
func NewConfiguredMySQL(cfg *mysql.Config, maxOpen, maxIdle int, connMaxLifetime time.Duration, opts ...MySQLOption) (*MySQL, error) {
	if cfg == nil {
		return nil, errors.New("open mysql: missing driver configuration")
	}
	connector, err := mysql.NewConnector(cfg)
	if err != nil {
		return nil, fmt.Errorf("open mysql: %w", err)
	}
	return newPool(sql.OpenDB(connector), maxOpen, maxIdle, connMaxLifetime, opts), nil
}

func newPool(db *sql.DB, maxOpen, maxIdle int, connMaxLifetime time.Duration, opts []MySQLOption) *MySQL {
	db.SetMaxOpenConns(maxOpen)
	db.SetMaxIdleConns(maxIdle)
	if connMaxLifetime <= 0 {
		connMaxLifetime = 15 * time.Minute
	}
	db.SetConnMaxLifetime(connMaxLifetime)
	s := &MySQL{db: db}
	for _, opt := range opts {
		opt(s)
	}
	return s
}

// Close releases all pooled database connections.
func (s *MySQL) Close() error {
	return s.db.Close()
}

// Ping verifies database connectivity.
func (s *MySQL) Ping(ctx context.Context) error {
	if err := s.db.PingContext(ctx); err != nil {
		return fmt.Errorf("ping mysql: %w", err)
	}
	return nil
}

// FetchDatasetVersion returns zero if dataset_meta has no version row.
func (s *MySQL) FetchDatasetVersion(ctx context.Context) (uint64, error) {
	var ver uint64
	err := s.db.QueryRowContext(ctx, "SELECT version FROM dataset_meta WHERE id = 1").Scan(&ver)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, fmt.Errorf("query dataset_meta version: %w", err)
	}
	return ver, nil
}

// LoadSnapshot streams compact lexical and quote filter metadata into an immutable Snapshot.
func (s *MySQL) LoadSnapshot(ctx context.Context) (*sampler.Snapshot, error) {
	var (
		ver       uint64
		wordCnt   int
		exCnt     int
		quoteCnt  int
		updatedAt time.Time
	)
	err := s.db.QueryRowContext(
		ctx,
		"SELECT version, word_count, example_count, quote_count, updated_at FROM dataset_meta WHERE id = 1",
	).Scan(&ver, &wordCnt, &exCnt, &quoteCnt, &updatedAt)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("query dataset_meta summary: %w", err)
	}

	rows, err := s.db.QueryContext(
		ctx,
		// Only core-pool headwords are kept, so skip sending the rest.
		`SELECT id, CASE WHEN is_daily_eligible = 1 THEN word ELSE '' END,
		        word_len, collins, COALESCE(cefr,''), COALESCE(ngsl_tier,''),
		        pos_mask, COALESCE(tag_csv,''), is_daily_eligible
		 FROM words ORDER BY id ASC`,
	)
	if err != nil {
		return nil, fmt.Errorf("query words index: %w", err)
	}
	defer rows.Close() //nolint:errcheck // rows.Err() is checked after iteration.

	// Metadata counts are hints, not allocation limits. Rows beyond the
	// initial capacity grow the index normally.
	wordIndex := sampler.NewWordIndexBuilder(min(max(wordCnt, 64), 1_000_000))
	var (
		entry                        sampler.WordEntry
		headword, cefr, ngsl, tagCSV sql.RawBytes
		eligible                     int
	)
	for rows.Next() {
		if err := rows.Scan(
			&entry.ID, &headword, &entry.WordLen, &entry.Collins, &cefr, &ngsl,
			&entry.POSMask, &tagCSV, &eligible,
		); err != nil {
			return nil, fmt.Errorf("scan word index row: %w", err)
		}
		entry.DailyEligible = eligible == 1
		if entry.DailyEligible {
			entry.Headword = string(headword)
		} else {
			entry.Headword = ""
		}
		entry.CEFR, entry.NGSLTier = string(cefr), string(ngsl)
		entry.Tags = entry.Tags[:0]
		for tag := range strings.SplitSeq(string(tagCSV), ",") {
			tag = strings.TrimSpace(strings.ToLower(tag))
			if tag != "" {
				entry.Tags = append(entry.Tags, tag)
			}
		}
		wordIndex.Add(entry)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate words index: %w", err)
	}

	qRows, err := s.db.QueryContext(ctx, "SELECT id, category, char_len FROM daily_quotes ORDER BY id ASC")
	if err != nil {
		return nil, fmt.Errorf("query quotes index: %w", err)
	}
	defer qRows.Close() //nolint:errcheck // qRows.Err() is checked after iteration.

	quotes := make([]sampler.QuoteEntry, 0, min(max(quoteCnt, 16), 16_384))
	for qRows.Next() {
		var entry sampler.QuoteEntry
		if err := qRows.Scan(&entry.ID, &entry.Category, &entry.CharLen); err != nil {
			return nil, fmt.Errorf("scan quote index row: %w", err)
		}
		quotes = append(quotes, entry)
	}
	if err := qRows.Err(); err != nil {
		return nil, fmt.Errorf("iterate quotes index: %w", err)
	}

	if wordCnt == 0 {
		wordCnt = wordIndex.WordCount()
	}
	if quoteCnt == 0 {
		quoteCnt = len(quotes)
	}
	tsStr := ""
	if !updatedAt.IsZero() {
		tsStr = updatedAt.UTC().Format(time.RFC3339)
	}

	return wordIndex.Snapshot(ver, wordCnt, exCnt, quoteCnt, tsStr, quotes), nil
}

// FetchWordsByIDs loads hydrated Word records by primary key while preserving input order.
func (s *MySQL) FetchWordsByIDs(ctx context.Context, ids []uint32, includeExamples bool) ([]lexicon.Word, error) {
	if len(ids) == 0 {
		return []lexicon.Word{}, nil
	}
	return readCorpus(ctx, s.db, func(tx *sql.Tx) ([]lexicon.Word, error) {
		return fetchWordsByIDs(ctx, tx, ids, includeExamples)
	})
}

func fetchWordsByIDs(ctx context.Context, tx *sql.Tx, ids []uint32, includeExamples bool) ([]lexicon.Word, error) {
	if len(ids) == 0 {
		return []lexicon.Word{}, nil
	}
	placeholders, args := buildUint32InClause(ids)

	const wordQuery = `SELECT id, word, COALESCE(ipa_uk,''), COALESCE(ipa_us,''),
	                          COALESCE(cefr,''), %s, COALESCE(ngsl_tier,''), collins, oxford_3000,
	                          COALESCE(tag_csv,''), COALESCE(CAST(exchange_json AS CHAR),'')
	                   FROM words WHERE id IN (%s)`
	wRows, err := tx.QueryContext(ctx, fmt.Sprintf(wordQuery, "COALESCE(cefr_source,'')", placeholders), args...)
	var mysqlErr *mysql.MySQLError
	if errors.As(err, &mysqlErr) && mysqlErr.Number == 1054 {
		// Migration 004 is optional. Retry only unknown-column errors; the legacy
		// query still fails if a required column is missing. No cached schema
		// state can lag an online migration or a database restore.
		wRows, err = tx.QueryContext(ctx, fmt.Sprintf(wordQuery, "''", placeholders), args...)
	}
	if err != nil {
		return nil, fmt.Errorf("query words by id: %w", err)
	}
	defer wRows.Close() //nolint:errcheck // wRows.Err() is checked after iteration.

	byID := make(map[uint32]*lexicon.Word, len(ids))
	for wRows.Next() {
		var (
			item           lexicon.Word
			ipaUK, ipaUS   string
			oxford         int
			tagCSV, exJSON string
		)
		if err := wRows.Scan(
			&item.ID, &item.Word, &ipaUK, &ipaUS,
			&item.CEFR, &item.CEFRSource, &item.NGSLTier, &item.Collins, &oxford,
			&tagCSV, &exJSON,
		); err != nil {
			return nil, fmt.Errorf("scan word row: %w", err)
		}
		if ipaUK != "" || ipaUS != "" {
			item.IPA = &lexicon.IPA{UK: ipaUK, US: ipaUS}
		}
		item.Oxford = oxford == 1
		if tagCSV != "" {
			item.Tags = strings.Split(tagCSV, ",")
		}
		if exJSON != "" && exJSON != "null" {
			var exMap map[string]string
			if json.Unmarshal([]byte(exJSON), &exMap) == nil && len(exMap) > 0 {
				item.Exchange = exMap
			}
		}
		byID[item.ID] = &item
	}
	if err := wRows.Err(); err != nil {
		return nil, fmt.Errorf("iterate word rows: %w", err)
	}

	sRows, err := tx.QueryContext(
		ctx,
		fmt.Sprintf(
			`SELECT word_id, pos, COALESCE(zh_def,''), COALESCE(en_def,''), source
			 FROM word_senses WHERE word_id IN (%s) ORDER BY sort_order ASC, id ASC`,
			placeholders,
		),
		args...,
	)
	if err != nil {
		return nil, fmt.Errorf("query word_senses: %w", err)
	}
	defer sRows.Close() //nolint:errcheck // sRows.Err() is checked after iteration.

	for sRows.Next() {
		var wordID uint32
		var sense lexicon.Sense
		if err := sRows.Scan(&wordID, &sense.POS, &sense.ZH, &sense.EN, &sense.Source); err != nil {
			return nil, fmt.Errorf("scan word_senses row: %w", err)
		}
		if w := byID[wordID]; w != nil {
			w.Senses = append(w.Senses, sense)
		}
	}
	if err := sRows.Err(); err != nil {
		return nil, fmt.Errorf("iterate word_senses: %w", err)
	}

	if includeExamples {
		exRows, err := tx.QueryContext(
			ctx,
			fmt.Sprintf(
				`SELECT m.word_id, e.en_text, e.zh_text, e.source, e.attribution, e.license, COALESCE(e.audio_url,'')
				 FROM (
				     SELECT word_id, example_id,
				            ROW_NUMBER() OVER (PARTITION BY word_id ORDER BY rank_score DESC, example_id ASC) AS rn
				     FROM word_example_map
				     WHERE word_id IN (%s)
				 ) m
				 JOIN examples e ON e.id = m.example_id
				 WHERE m.rn <= 3
				 ORDER BY m.word_id, m.rn`,
				placeholders,
			),
			args...,
		)
		if err != nil {
			return nil, fmt.Errorf("query word examples: %w", err)
		}
		defer exRows.Close() //nolint:errcheck // exRows.Err() is checked after iteration.

		for exRows.Next() {
			var wordID uint32
			var ex lexicon.Example
			if err := exRows.Scan(
				&wordID, &ex.EN, &ex.ZH, &ex.Source, &ex.Attribution, &ex.License, &ex.AudioURL,
			); err != nil {
				return nil, fmt.Errorf("scan example row: %w", err)
			}
			if w := byID[wordID]; w != nil {
				w.Examples = append(w.Examples, ex)
			}
		}
		if err := exRows.Err(); err != nil {
			return nil, fmt.Errorf("iterate examples: %w", err)
		}
	}

	result := make([]lexicon.Word, 0, len(ids))
	for _, id := range ids {
		if w := byID[id]; w != nil {
			result = append(result, *w)
		}
	}
	return result, nil
}

// FetchWordByHeadword matches the case-exact headword first. If none matches, it
// falls back to the lowercase stripword, preferring higher Collins ratings and
// then lower IDs.
func (s *MySQL) FetchWordByHeadword(ctx context.Context, query string, includeExamples bool) (*lexicon.Word, error) {
	return readCorpus(ctx, s.db, func(tx *sql.Tx) (*lexicon.Word, error) {
		return fetchWordByHeadword(ctx, tx, query, includeExamples)
	})
}

func fetchWordByHeadword(ctx context.Context, tx *sql.Tx, query string, includeExamples bool) (*lexicon.Word, error) {
	var id uint32
	err := tx.QueryRowContext(ctx, "SELECT id FROM words WHERE word = ? LIMIT 1", query).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		sw := strings.ToLower(nonAlphaNumRe.ReplaceAllString(query, ""))
		if sw == "" {
			return nil, nil
		}
		err = tx.QueryRowContext(
			ctx,
			"SELECT id FROM words WHERE sw = ? ORDER BY collins DESC, id ASC LIMIT 1",
			sw,
		).Scan(&id)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
	}
	if err != nil {
		return nil, fmt.Errorf("lookup headword: %w", err)
	}
	items, err := fetchWordsByIDs(ctx, tx, []uint32{id}, includeExamples)
	if err != nil || len(items) == 0 {
		return nil, err
	}
	return &items[0], nil
}

// SearchWords performs case-insensitive prefix and substring matching against
// the normalized stripword index, prioritizing exact and prefix hits followed
// by Collins frequency and shorter headwords.
func (s *MySQL) SearchWords(ctx context.Context, query string, limit int) ([]lexicon.Word, error) {
	sw := strings.ToLower(nonAlphaNumRe.ReplaceAllString(query, ""))
	if len(sw) < 3 {
		return []lexicon.Word{}, nil
	}
	if limit <= 0 {
		limit = 8
	}
	if limit > 20 {
		limit = 20
	}

	return readCorpus(ctx, s.db, func(tx *sql.Tx) ([]lexicon.Word, error) {
		return searchWords(ctx, tx, sw, limit)
	})
}

func searchWords(ctx context.Context, tx *sql.Tx, sw string, limit int) ([]lexicon.Word, error) {
	prefixRows, err := tx.QueryContext(
		ctx,
		`SELECT id FROM words
		 WHERE sw LIKE ?
		 ORDER BY (sw = ?) DESC, collins DESC, CHAR_LENGTH(word) ASC, id ASC
		 LIMIT ?`,
		sw+"%", sw, limit,
	)
	if err != nil {
		return nil, fmt.Errorf("search words prefix: %w", err)
	}
	ids := make([]uint32, 0, limit)
	seen := make(map[uint32]struct{}, limit)
	for prefixRows.Next() {
		var id uint32
		if err := prefixRows.Scan(&id); err != nil {
			_ = prefixRows.Close()
			return nil, fmt.Errorf("scan prefix word id: %w", err)
		}
		if _, dup := seen[id]; !dup {
			seen[id] = struct{}{}
			ids = append(ids, id)
		}
	}
	if err := prefixRows.Err(); err != nil {
		_ = prefixRows.Close()
		return nil, fmt.Errorf("iterate prefix word ids: %w", err)
	}
	_ = prefixRows.Close()

	if len(ids) < limit {
		remaining := limit - len(ids)
		subRows, err := tx.QueryContext(
			ctx,
			`SELECT id FROM words
			 WHERE sw LIKE ? AND sw NOT LIKE ?
			 ORDER BY collins DESC, CHAR_LENGTH(word) ASC, id ASC
			 LIMIT ?`,
			"%"+sw+"%", sw+"%", remaining,
		)
		if err != nil {
			return nil, fmt.Errorf("search words substring: %w", err)
		}
		for subRows.Next() {
			var id uint32
			if err := subRows.Scan(&id); err != nil {
				_ = subRows.Close()
				return nil, fmt.Errorf("scan substring word id: %w", err)
			}
			if _, dup := seen[id]; !dup {
				seen[id] = struct{}{}
				ids = append(ids, id)
			}
		}
		if err := subRows.Err(); err != nil {
			_ = subRows.Close()
			return nil, fmt.Errorf("iterate substring word ids: %w", err)
		}
		_ = subRows.Close()
	}

	if len(ids) == 0 {
		return []lexicon.Word{}, nil
	}
	return fetchWordsByIDs(ctx, tx, ids, false)
}

// FetchQuotesByIDs loads Quote records by primary key while preserving input order.
func (s *MySQL) FetchQuotesByIDs(ctx context.Context, ids []uint32) ([]lexicon.Quote, error) {
	return fetchQuotesByIDs(ctx, s.db, ids)
}

func fetchQuotesByIDs(ctx context.Context, q corpusQueryer, ids []uint32) ([]lexicon.Quote, error) {
	if len(ids) == 0 {
		return []lexicon.Quote{}, nil
	}
	placeholders, args := buildUint32InClause(ids)
	rows, err := q.QueryContext(
		ctx,
		fmt.Sprintf(
			`SELECT id, en_quote, zh_quote, author, category, source, attribution, license
			 FROM daily_quotes WHERE id IN (%s)`,
			placeholders,
		),
		args...,
	)
	if err != nil {
		return nil, fmt.Errorf("query daily_quotes: %w", err)
	}
	defer rows.Close() //nolint:errcheck // rows.Err() is checked after iteration.

	byID := make(map[uint32]lexicon.Quote, len(ids))
	for rows.Next() {
		var q lexicon.Quote
		if err := rows.Scan(
			&q.ID, &q.EN, &q.ZH, &q.Author, &q.Category, &q.Source, &q.Attribution, &q.License,
		); err != nil {
			return nil, fmt.Errorf("scan quote row: %w", err)
		}
		byID[q.ID] = q
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate quotes: %w", err)
	}

	out := make([]lexicon.Quote, 0, len(ids))
	for _, id := range ids {
		if q, ok := byID[id]; ok {
			out = append(out, q)
		}
	}
	return out, nil
}

func (s *MySQL) insertDailyEdition(ctx context.Context, date, tz string, wordID, quoteID uint32) (err error) {
	conn, err := s.db.Conn(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = conn.Close() }()
	release, err := dblock.Edition(ctx, conn)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, release()) }()
	// A full publish may have pruned IDs while we waited for the lock.
	_, err = conn.ExecContext(ctx, `INSERT IGNORE INTO daily_editions (edition_date, word_id, quote_id, server_tz)
		SELECT ?, w.id, q.id, ?
		FROM words w JOIN daily_quotes q ON q.id = ?
		WHERE w.id = ?`, date, tz, quoteID, wordID)
	return err
}

// ResolveDailyEdition returns the DailyEdition for targetDate (YYYY-MM-DD).
// When targetDate equals serverToday, it lazily materializes the edition via INSERT IGNORE.
func (s *MySQL) ResolveDailyEdition(
	ctx context.Context,
	targetDate, serverToday, serverTZ, salt string,
	snap *sampler.Snapshot,
	includeExamples bool,
) (lexicon.DailyResolution, error) {
	const editionQuery = "SELECT edition_date, word_id, quote_id, server_tz FROM daily_editions WHERE edition_date = ?"
	var (
		edDate  time.Time
		wordID  uint32
		quoteID uint32
		tzSaved string
	)
	err := s.db.QueryRowContext(ctx, editionQuery, targetDate).Scan(&edDate, &wordID, &quoteID, &tzSaved)

	fallbackFrom := ""
	persisted := true
	if errors.Is(err, sql.ErrNoRows) {
		if targetDate == serverToday {
			recentW, recentQ, rErr := s.fetchRecentDailyIDs(ctx, serverToday)
			if rErr != nil {
				return lexicon.DailyResolution{}, rErr
			}
			materialize := func(snapshot *sampler.Snapshot) error {
				pickW, pickQ := snapshot.PickDaily(salt, serverToday, recentW, recentQ)
				if pickW == 0 || pickQ == 0 {
					return errors.New("lexicon or quote pool is empty")
				}
				if err := s.insertDailyEdition(ctx, serverToday, serverTZ, pickW, pickQ); err != nil {
					return fmt.Errorf("insert daily edition: %w", err)
				}
				err := s.db.QueryRowContext(ctx, editionQuery, serverToday).Scan(&edDate, &wordID, &quoteID, &tzSaved)
				if err != nil && !errors.Is(err, sql.ErrNoRows) {
					return fmt.Errorf("read materialized daily edition: %w", err)
				}
				return err
			}

			err := materialize(snap)
			if errors.Is(err, sql.ErrNoRows) {
				fresh, loadErr := s.recovery.load(ctx, s.LoadSnapshot)
				if loadErr != nil {
					return lexicon.DailyResolution{}, fmt.Errorf("reload snapshot for daily edition: %w", loadErr)
				}
				err = materialize(fresh)
				if errors.Is(err, sql.ErrNoRows) {
					err = fmt.Errorf("read materialized daily edition after snapshot reload: %w", err)
				}
			}
			if err != nil {
				return lexicon.DailyResolution{}, err
			}
		} else {
			fbErr := s.db.QueryRowContext(
				ctx,
				"SELECT edition_date, word_id, quote_id, server_tz FROM daily_editions WHERE edition_date <= ? ORDER BY edition_date DESC LIMIT 1",
				targetDate,
			).Scan(&edDate, &wordID, &quoteID, &tzSaved)
			if fbErr == nil {
				resolvedDate := clock.FormatDate(edDate)
				if resolvedDate != targetDate {
					fallbackFrom = targetDate
					targetDate = resolvedDate
				}
			} else if errors.Is(fbErr, sql.ErrNoRows) {
				pickW, pickQ := snap.PickDaily(salt, targetDate, nil, nil)
				if pickW == 0 || pickQ == 0 {
					return lexicon.DailyResolution{}, errors.New("lexicon or quote pool is empty")
				}
				wordID, quoteID, tzSaved = pickW, pickQ, serverTZ
				persisted = false
			} else {
				return lexicon.DailyResolution{}, fmt.Errorf("query fallback daily edition: %w", fbErr)
			}
		}
	} else if err != nil {
		return lexicon.DailyResolution{}, fmt.Errorf("query daily_editions: %w", err)
	} else {
		targetDate = clock.FormatDate(edDate)
	}

	return readCorpus(ctx, s.db, func(tx *sql.Tx) (lexicon.DailyResolution, error) {
		words, err := fetchWordsByIDs(ctx, tx, []uint32{wordID}, includeExamples)
		if err != nil {
			return lexicon.DailyResolution{}, err
		}
		quotes, err := fetchQuotesByIDs(ctx, tx, []uint32{quoteID})
		if err != nil {
			return lexicon.DailyResolution{}, err
		}
		if len(words) == 0 || len(quotes) == 0 {
			return lexicon.DailyResolution{}, errors.New("daily word or quote record missing")
		}

		return lexicon.DailyResolution{
			Edition:      lexicon.DailyEdition{Date: targetDate, ServerTZ: tzSaved, Word: words[0], Quote: quotes[0]},
			FallbackFrom: fallbackFrom,
			Persisted:    persisted,
		}, nil
	})
}

// FetchDailyHistory returns up to days materialized daily editions on or before beforeDate.
func (s *MySQL) FetchDailyHistory(ctx context.Context, beforeDate string, days int) ([]lexicon.DailyEdition, error) {
	rows, err := s.db.QueryContext(
		ctx,
		`SELECT edition_date, word_id, quote_id, server_tz
		 FROM daily_editions
		 WHERE edition_date <= ?
		 ORDER BY edition_date DESC
		 LIMIT ?`,
		beforeDate, days,
	)
	if err != nil {
		return nil, fmt.Errorf("query daily_editions history: %w", err)
	}
	defer rows.Close() //nolint:errcheck // rows.Err() is checked after iteration.

	type rawEdition struct {
		dateStr string
		wordID  uint32
		quoteID uint32
		tz      string
	}
	var raws []rawEdition
	var wordIDs, quoteIDs []uint32
	for rows.Next() {
		var dt time.Time
		var r rawEdition
		if err := rows.Scan(&dt, &r.wordID, &r.quoteID, &r.tz); err != nil {
			return nil, fmt.Errorf("scan daily history row: %w", err)
		}
		r.dateStr = clock.FormatDate(dt)
		raws = append(raws, r)
		wordIDs = append(wordIDs, r.wordID)
		quoteIDs = append(quoteIDs, r.quoteID)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate daily history: %w", err)
	}
	if len(raws) == 0 {
		return []lexicon.DailyEdition{}, nil
	}

	return readCorpus(ctx, s.db, func(tx *sql.Tx) ([]lexicon.DailyEdition, error) {
		words, err := fetchWordsByIDs(ctx, tx, wordIDs, true)
		if err != nil {
			return nil, err
		}
		quotes, err := fetchQuotesByIDs(ctx, tx, quoteIDs)
		if err != nil {
			return nil, err
		}

		wordMap := make(map[uint32]lexicon.Word, len(words))
		for _, w := range words {
			wordMap[w.ID] = w
		}
		quoteMap := make(map[uint32]lexicon.Quote, len(quotes))
		for _, q := range quotes {
			quoteMap[q.ID] = q
		}

		out := make([]lexicon.DailyEdition, 0, len(raws))
		for _, r := range raws {
			w, okW := wordMap[r.wordID]
			q, okQ := quoteMap[r.quoteID]
			if okW && okQ {
				out = append(out, lexicon.DailyEdition{
					Date:     r.dateStr,
					ServerTZ: r.tz,
					Word:     w,
					Quote:    q,
				})
			}
		}
		return out, nil
	})
}

// FetchEditionsSummary returns edition coverage and the seven newest editions
// on or before today. Empty CEFR values are represented as null in the API.
func (s *MySQL) FetchEditionsSummary(ctx context.Context, today string) (*lexicon.EditionsSummary, error) {
	rows, err := s.db.QueryContext(
		ctx,
		`SELECT summary.total, summary.first_date, summary.latest_date,
		        recent.edition_date, recent.word, recent.cefr
		 FROM (
		     SELECT COUNT(*) AS total, MIN(edition_date) AS first_date,
		            MAX(edition_date) AS latest_date
		     FROM daily_editions
		     WHERE edition_date <= ?
		 ) AS summary
		 LEFT JOIN (
		     SELECT d.edition_date, w.word, NULLIF(w.cefr, '') AS cefr
		     FROM daily_editions d
		     JOIN words w ON w.id = d.word_id
		     WHERE d.edition_date <= ?
		     ORDER BY d.edition_date DESC
		     LIMIT 7
		 ) AS recent ON TRUE
		 ORDER BY recent.edition_date DESC`,
		today, today,
	)
	if err != nil {
		return nil, fmt.Errorf("query daily_editions summary: %w", err)
	}
	defer rows.Close() //nolint:errcheck // rows.Err() is checked after iteration.

	out := lexicon.EditionsSummary{Recent: []lexicon.RecentEdition{}}
	firstRow := true
	for rows.Next() {
		var (
			first, last, date sql.NullTime
			word, cefr        sql.NullString
		)
		if err := rows.Scan(&out.Total, &first, &last, &date, &word, &cefr); err != nil {
			return nil, fmt.Errorf("scan daily_editions summary: %w", err)
		}
		if firstRow {
			if first.Valid {
				formatted := clock.FormatDate(first.Time)
				out.FirstDate = &formatted
			}
			if last.Valid {
				formatted := clock.FormatDate(last.Time)
				out.LatestDate = &formatted
			}
			firstRow = false
		}
		if !date.Valid {
			continue
		}
		item := lexicon.RecentEdition{Date: clock.FormatDate(date.Time), Word: word.String}
		if cefr.Valid {
			item.CEFR = &cefr.String
		}
		out.Recent = append(out.Recent, item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate daily_editions summary: %w", err)
	}
	return &out, nil
}

// FetchDailyCalendar returns the persisted editions dated fromDate through
// toDate, oldest first, with each word's headword, CEFR level and first
// Chinese gloss. FirstDate and LastDate bound all editions on or before
// maxDate; both are empty when none exist.
func (s *MySQL) FetchDailyCalendar(ctx context.Context, fromDate, toDate, maxDate string) (lexicon.DailyCalendar, error) {
	return readCorpus(ctx, s.db, func(tx *sql.Tx) (lexicon.DailyCalendar, error) {
		return fetchDailyCalendar(ctx, tx, fromDate, toDate, maxDate)
	})
}

func fetchDailyCalendar(ctx context.Context, tx *sql.Tx, fromDate, toDate, maxDate string) (lexicon.DailyCalendar, error) {
	cal := lexicon.DailyCalendar{Days: []lexicon.CalendarDay{}}
	var first, last sql.NullTime
	if err := tx.QueryRowContext(
		ctx,
		"SELECT MIN(edition_date), MAX(edition_date) FROM daily_editions WHERE edition_date <= ?",
		maxDate,
	).Scan(&first, &last); err != nil {
		return lexicon.DailyCalendar{}, fmt.Errorf("query daily_editions range: %w", err)
	}
	if !first.Valid || !last.Valid {
		return cal, nil
	}
	cal.FirstDate, cal.LastDate = clock.FormatDate(first.Time), clock.FormatDate(last.Time)

	// Editions whose word a full import pruned are skipped, as in FetchDailyHistory.
	rows, err := tx.QueryContext(
		ctx,
		`SELECT d.edition_date, w.id, w.word, COALESCE(w.cefr,'')
		 FROM daily_editions d
		 JOIN words w ON w.id = d.word_id
		 WHERE d.edition_date BETWEEN ? AND ?
		 ORDER BY d.edition_date ASC`,
		fromDate, toDate,
	)
	if err != nil {
		return lexicon.DailyCalendar{}, fmt.Errorf("query daily calendar: %w", err)
	}
	defer rows.Close() //nolint:errcheck // rows.Err() is checked after iteration.

	var wordIDs []uint32
	for rows.Next() {
		var (
			dt     time.Time
			wordID uint32
			day    lexicon.CalendarDay
		)
		if err := rows.Scan(&dt, &wordID, &day.Word, &day.CEFR); err != nil {
			return lexicon.DailyCalendar{}, fmt.Errorf("scan daily calendar row: %w", err)
		}
		day.Date = clock.FormatDate(dt)
		cal.Days = append(cal.Days, day)
		wordIDs = append(wordIDs, wordID)
	}
	if err := rows.Err(); err != nil {
		return lexicon.DailyCalendar{}, fmt.Errorf("iterate daily calendar: %w", err)
	}
	if len(wordIDs) == 0 {
		return cal, nil
	}

	placeholders, args := buildUint32InClause(wordIDs)
	sRows, err := tx.QueryContext(
		ctx,
		fmt.Sprintf(
			`SELECT word_id, zh_def FROM word_senses
			 WHERE word_id IN (%s) AND zh_def <> ''
			 ORDER BY sort_order ASC, id ASC`,
			placeholders,
		),
		args...,
	)
	if err != nil {
		return lexicon.DailyCalendar{}, fmt.Errorf("query daily calendar glosses: %w", err)
	}
	defer sRows.Close() //nolint:errcheck // sRows.Err() is checked after iteration.

	glosses := make(map[uint32]string, len(wordIDs))
	for sRows.Next() {
		var (
			wordID uint32
			zh     string
		)
		if err := sRows.Scan(&wordID, &zh); err != nil {
			return lexicon.DailyCalendar{}, fmt.Errorf("scan daily calendar gloss: %w", err)
		}
		if _, ok := glosses[wordID]; !ok {
			glosses[wordID] = zh
		}
	}
	if err := sRows.Err(); err != nil {
		return lexicon.DailyCalendar{}, fmt.Errorf("iterate daily calendar glosses: %w", err)
	}
	for i, id := range wordIDs {
		cal.Days[i].ZH = glosses[id]
	}
	return cal, nil
}

func (s *MySQL) fetchRecentDailyIDs(ctx context.Context, beforeDate string) (map[uint32]string, map[uint32]string, error) {
	rows, err := s.db.QueryContext(
		ctx,
		`SELECT edition_date, word_id, quote_id FROM daily_editions
		 WHERE edition_date < ? AND edition_date >= DATE_SUB(?, INTERVAL 365 DAY)
		 ORDER BY edition_date DESC`,
		beforeDate, beforeDate,
	)
	if err != nil {
		return nil, nil, fmt.Errorf("query recent daily ids: %w", err)
	}
	defer rows.Close() //nolint:errcheck // rows.Err() is checked after iteration.

	lastWords := map[uint32]string{}
	lastQuotes := map[uint32]string{}
	for rows.Next() {
		var date time.Time
		var wID, qID uint32
		if err := rows.Scan(&date, &wID, &qID); err != nil {
			return nil, nil, fmt.Errorf("scan recent daily id: %w", err)
		}
		seen := clock.FormatDate(date)
		if _, ok := lastWords[wID]; !ok {
			lastWords[wID] = seen
		}
		if _, ok := lastQuotes[qID]; !ok {
			lastQuotes[qID] = seen
		}
	}
	if err := rows.Err(); err != nil {
		return nil, nil, fmt.Errorf("iterate recent daily ids: %w", err)
	}
	return lastWords, lastQuotes, nil
}

func buildUint32InClause(ids []uint32) (string, []any) {
	seen := make(map[uint32]bool, len(ids))
	uniq := make([]any, 0, len(ids))
	for _, id := range ids {
		if !seen[id] {
			seen[id] = true
			uniq = append(uniq, id)
		}
	}
	return strings.TrimSuffix(strings.Repeat("?,", len(uniq)), ","), uniq
}
