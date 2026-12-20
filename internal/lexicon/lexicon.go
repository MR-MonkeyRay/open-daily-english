// Package lexicon defines bilingual dictionary, example sentence, quote, and API envelope types.
package lexicon

// IPA holds British and American International Phonetic Alphabet transcriptions.
type IPA struct {
	UK string `json:"uk,omitempty" yaml:"uk,omitempty" xml:"uk,omitempty"`
	US string `json:"us,omitempty" yaml:"us,omitempty" xml:"us,omitempty"`
}

// Sense represents a single part-of-speech aligned bilingual definition.
type Sense struct {
	POS    string `json:"pos" yaml:"pos" xml:"pos"`
	ZH     string `json:"zh,omitempty" yaml:"zh,omitempty" xml:"zh,omitempty"`
	EN     string `json:"en,omitempty" yaml:"en,omitempty" xml:"en,omitempty"`
	Source string `json:"source,omitempty" yaml:"source,omitempty" xml:"source,omitempty"`
}

// Example represents a license-attributed bilingual example sentence pair.
type Example struct {
	EN          string `json:"en" yaml:"en" xml:"en"`
	ZH          string `json:"zh" yaml:"zh" xml:"zh"`
	Source      string `json:"source" yaml:"source" xml:"source"`
	Attribution string `json:"attribution" yaml:"attribution" xml:"attribution"`
	License     string `json:"license" yaml:"license" xml:"license"`
	AudioURL    string `json:"audio_url,omitempty" yaml:"audio_url,omitempty" xml:"audio_url,omitempty"`
}

// Word represents a bilingual lexical card with phonetics, tags, senses, and examples.
type Word struct {
	ID         uint32            `json:"id" yaml:"id" xml:"id"`
	Word       string            `json:"word" yaml:"word" xml:"word"`
	IPA        *IPA              `json:"ipa,omitempty" yaml:"ipa,omitempty" xml:"ipa,omitempty"`
	CEFR       string            `json:"cefr,omitempty" yaml:"cefr,omitempty" xml:"cefr,omitempty"`
	CEFRSource string            `json:"cefr_source,omitempty" yaml:"cefr_source,omitempty" xml:"cefr_source,omitempty"`
	NGSLTier   string            `json:"ngsl_tier,omitempty" yaml:"ngsl_tier,omitempty" xml:"ngsl_tier,omitempty"`
	Collins    uint8             `json:"collins,omitempty" yaml:"collins,omitempty" xml:"collins,omitempty"`
	Oxford     bool              `json:"oxford_3000,omitempty" yaml:"oxford_3000,omitempty" xml:"oxford_3000,omitempty"`
	Tags       []string          `json:"tags,omitempty" yaml:"tags,omitempty" xml:"tags>tag,omitempty"`
	Exchange   map[string]string `json:"exchange,omitempty" yaml:"exchange,omitempty" xml:"-"`
	Senses     []Sense           `json:"senses,omitempty" yaml:"senses,omitempty" xml:"senses>sense,omitempty"`
	Examples   []Example         `json:"examples,omitempty" yaml:"examples,omitempty" xml:"examples>example,omitempty"`
}

// Quote represents a bilingual proverb or daily inspirational quote.
type Quote struct {
	ID          uint32 `json:"id" yaml:"id" xml:"id"`
	EN          string `json:"en" yaml:"en" xml:"en"`
	ZH          string `json:"zh" yaml:"zh" xml:"zh"`
	Author      string `json:"author" yaml:"author" xml:"author"`
	Category    string `json:"category" yaml:"category" xml:"category"`
	Source      string `json:"source" yaml:"source" xml:"source"`
	Attribution string `json:"attribution" yaml:"attribution" xml:"attribution"`
	License     string `json:"license" yaml:"license" xml:"license"`
}

// DailyEdition bundles the authoritative daily word and daily bilingual quote.
type DailyEdition struct {
	Date     string `json:"date" yaml:"date" xml:"date"`
	ServerTZ string `json:"server_tz" yaml:"server_tz" xml:"server_tz"`
	Word     Word   `json:"word" yaml:"word" xml:"word"`
	Quote    Quote  `json:"quote" yaml:"quote" xml:"quote"`
}

// CalendarDay summarizes one persisted daily edition for a month calendar.
type CalendarDay struct {
	Date string `json:"date" yaml:"date"`
	Word string `json:"word" yaml:"word"`
	CEFR string `json:"cefr,omitempty" yaml:"cefr,omitempty"`
	ZH   string `json:"zh,omitempty" yaml:"zh,omitempty"` // First non-empty Chinese gloss.
}

// DailyCalendar lists the persisted editions of one month, oldest first, and
// the first and last persisted edition dates overall.
type DailyCalendar struct {
	Month     string        `json:"month" yaml:"month"`
	FirstDate string        `json:"first_date,omitempty" yaml:"first_date,omitempty"`
	LastDate  string        `json:"last_date,omitempty" yaml:"last_date,omitempty"`
	Days      []CalendarDay `json:"days" yaml:"days"`
}

// DailyResolution describes a resolved edition and its persistence status.
type DailyResolution struct {
	Edition      DailyEdition
	FallbackFrom string // Requested date if an earlier edition was returned.
	Persisted    bool   // Whether the returned edition has a row in daily_editions.
}

// ResponseMeta carries server timezone, dataset version, seed, and attribution metadata.
type ResponseMeta struct {
	DatasetVersion uint64 `json:"dataset_version" yaml:"dataset_version" xml:"dataset_version"`
	ServerDate     string `json:"server_date" yaml:"server_date" xml:"server_date"`
	ServerTimezone string `json:"server_timezone" yaml:"server_timezone" xml:"server_timezone"`
	UTCOffset      string `json:"utc_offset" yaml:"utc_offset" xml:"utc_offset"`
	// Deprecated: use NextRolloverAt.
	NextRolloverInSec int    `json:"next_rollover_in_sec,omitempty" yaml:"next_rollover_in_sec,omitempty" xml:"next_rollover_in_sec,omitempty"`
	NextRolloverAt    string `json:"next_rollover_at,omitempty" yaml:"next_rollover_at,omitempty" xml:"next_rollover_at,omitempty"`
	Count             int    `json:"count,omitempty" yaml:"count,omitempty" xml:"count,omitempty"`
	Seed              string `json:"seed,omitempty" yaml:"seed,omitempty" xml:"seed,omitempty"`
	FallbackFromDate  string `json:"fallback_from_date,omitempty" yaml:"fallback_from_date,omitempty" xml:"fallback_from_date,omitempty"`
	LicenseNotice     string `json:"license_notice" yaml:"license_notice" xml:"license_notice"`
}

// Envelope wraps API data payloads and response metadata consistently.
type Envelope struct {
	Data any          `json:"data" yaml:"data"`
	Meta ResponseMeta `json:"meta" yaml:"meta"`
}

// TagStat summarizes an available filter tag or level and its entry count.
type TagStat struct {
	Name  string `json:"name" yaml:"name" xml:"name"`
	Count int    `json:"count" yaml:"count" xml:"count"`
}

// CorpusStats summarizes the immutable in-memory lexical dataset.
type CorpusStats struct {
	DatasetVersion     uint64    `json:"dataset_version" yaml:"dataset_version"`
	UpdatedAt          string    `json:"updated_at" yaml:"updated_at"`
	WordCount          int       `json:"word_count" yaml:"word_count"`
	ExampleCount       int       `json:"example_count" yaml:"example_count"`
	QuoteCount         int       `json:"quote_count" yaml:"quote_count"`
	DailyPoolWordCount int       `json:"daily_pool_word_count" yaml:"daily_pool_word_count"`
	CEFRLevels         []TagStat `json:"cefr_levels" yaml:"cefr_levels"`
	POSList            []TagStat `json:"pos_list" yaml:"pos_list"`
	Tags               []TagStat `json:"tags" yaml:"tags"`
	QuoteCategories    []TagStat `json:"quote_categories" yaml:"quote_categories"`
	NGSLTiers          []TagStat `json:"ngsl_tiers" yaml:"ngsl_tiers"`
	CollinsStars       []TagStat `json:"collins_stars" yaml:"collins_stars"`
	WordLengthBuckets  []TagStat `json:"word_length_buckets" yaml:"word_length_buckets"`
}

// RecentEdition is the compact public representation of a materialized daily edition.
type RecentEdition struct {
	Date string  `json:"date" yaml:"date"`
	Word string  `json:"word" yaml:"word"`
	CEFR *string `json:"cefr" yaml:"cefr"`
}

// EditionsSummary describes the materialized edition range and its newest entries.
type EditionsSummary struct {
	Total      int             `json:"total" yaml:"total"`
	FirstDate  *string         `json:"first_date" yaml:"first_date"`
	LatestDate *string         `json:"latest_date" yaml:"latest_date"`
	Recent     []RecentEdition `json:"recent" yaml:"recent"`
}

// ServiceMeta describes server capabilities, dataset counts, and filter enumerations.
type ServiceMeta struct {
	Service         string    `json:"service" yaml:"service"`
	Version         string    `json:"version" yaml:"version"`
	DatasetVersion  uint64    `json:"dataset_version" yaml:"dataset_version"`
	WordCount       int       `json:"word_count" yaml:"word_count"`
	ExampleCount    int       `json:"example_count" yaml:"example_count"`
	QuoteCount      int       `json:"quote_count" yaml:"quote_count"`
	UpdatedAt       string    `json:"updated_at" yaml:"updated_at"`
	ServerDate      string    `json:"server_date" yaml:"server_date"`
	ServerTimezone  string    `json:"server_timezone" yaml:"server_timezone"`
	UTCOffset       string    `json:"utc_offset" yaml:"utc_offset"`
	Formats         []string  `json:"formats" yaml:"formats"`
	CEFRLevels      []TagStat `json:"cefr_levels" yaml:"cefr_levels"`
	POSList         []TagStat `json:"pos_list" yaml:"pos_list"`
	Tags            []TagStat `json:"tags" yaml:"tags"`
	QuoteCategories []TagStat `json:"quote_categories" yaml:"quote_categories"`
	Attributions    []string  `json:"attributions" yaml:"attributions"`
}

// ProblemDetails implements RFC 9457 structured HTTP error responses.
type ProblemDetails struct {
	Type   string `json:"type"`
	Title  string `json:"title"`
	Status int    `json:"status"`
	Detail string `json:"detail"`
}

// ProjectWord trims optional fields on w according to include and ipaVariant ("both", "uk", or "us").
func ProjectWord(w Word, include map[string]bool, ipaVariant string) Word {
	out := w
	if len(include) > 0 {
		if !include["ipa"] {
			out.IPA = nil
		}
		if !include["senses"] && !include["zh"] && !include["en"] {
			out.Senses = nil
		} else if !include["senses"] && len(out.Senses) > 0 && include["zh"] != include["en"] {
			trimmed := make([]Sense, len(out.Senses))
			for i, s := range out.Senses {
				if include["zh"] {
					s.EN = ""
				} else {
					s.ZH = ""
				}
				trimmed[i] = s
			}
			out.Senses = trimmed
		}
		if !include["examples"] {
			out.Examples = nil
		}
		if !include["exchange"] {
			out.Exchange = nil
		}
		if !include["tags"] {
			out.Tags = nil
		}
	}
	if out.IPA != nil {
		cp := *out.IPA
		switch ipaVariant {
		case "uk":
			cp.US = ""
		case "us":
			cp.UK = ""
		}
		if cp.UK == "" && cp.US == "" {
			out.IPA = nil
		} else {
			out.IPA = &cp
		}
	}
	return out
}
