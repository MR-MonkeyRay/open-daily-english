/**
 * @fileoverview API fields and state consumed by the Open Daily English SPA.
 * Follows Google TypeScript Style Guide: named exports only, zero `any`.
 */

/** International Phonetic Alphabet transcriptions for UK and US English. */
export interface IpaTranscription {
  uk?: string;
  us?: string;
}

/** Part-of-speech aligned bilingual sense definition. */
export interface WordSense {
  pos: string;
  zh?: string;
  en?: string;
}

/** License-attributed bilingual example sentence pair. */
export interface ExampleSentence {
  en: string;
  zh: string;
  source: string;
  attribution: string;
  license: string;
}

/** Origin of a word's CEFR difficulty level. */
export type CefrSource = 'cefrj' | 'octanove' | 'curated' | 'inferred';

/** Bilingual lexical card returned by daily, random, and headword endpoints. */
export interface LexicalWord {
  id: number;
  word: string;
  ipa?: IpaTranscription;
  cefr?: string;
  cefr_source?: CefrSource;
  ngsl_tier?: string;
  collins?: number;
  oxford_3000?: boolean;
  tags?: string[];
  exchange?: Record<string, string>;
  senses?: WordSense[];
  examples?: ExampleSentence[];
}

/** Bilingual proverb or inspirational quote entry. */
export interface BilingualQuote {
  en: string;
  zh: string;
  author: string;
  category: string;
  source: string;
  attribution: string;
  license: string;
}

/** Daily edition pairing one word and one quote for a date. */
export interface DailyEdition {
  date: string;
  word: LexicalWord;
  quote: BilingualQuote;
}

/** One stored daily edition as listed by `/api/v1/daily/calendar`. */
export interface CalendarDay {
  date: string;
  word: string;
  cefr?: string;
  /** First Chinese gloss of the word. */
  zh?: string;
}

/** Stored editions of one month plus the first and last stored dates overall. */
export interface DailyCalendar {
  /** `YYYY-MM`. */
  month: string;
  first_date?: string;
  last_date?: string;
  days: CalendarDay[];
}

/** Top-level navigation view identifiers. */
export type ActiveView = 'today' | 'explore' | 'quiz' | 'stats' | 'docs';

/** Server timezone, dataset version, and rollover metadata. */
export interface ResponseMeta {
  dataset_version: number;
  server_date: string;
  server_timezone: string;
  /** @deprecated Prefer `next_rollover_at`. */
  next_rollover_in_sec?: number;
  next_rollover_at?: string;
  fallback_from_date?: string;
}

/** Standard JSON envelope wrapping all `/api/v1` payloads. */
export interface ApiEnvelope<T> {
  data: T;
  meta: ResponseMeta;
}

/** Count summary for an enumerated corpus tag. */
export interface TagStat {
  name: string;
  count: number;
}

/** Service capability and dataset inventory returned by `/api/v1/meta`. */
export interface ServiceMeta {
  version?: string;
  dataset_version: number;
  word_count: number;
  example_count: number;
  quote_count: number;
  server_date: string;
  server_timezone: string;
  tags: TagStat[];
  attributions?: string[];
}

/** Filter state controlling random word sampling. */
export interface RandomFilterOptions {
  cefr: string;
  pos: string;
  tag: string;
  ipaVariant: 'both' | 'us' | 'uk';
}

/** Allowed `/api/v1/stats` time ranges grouped by rolling vs calendar windows. */
export const STATS_RANGE_GROUPS = {
  rolling: ['24h', '3d', '7d', '14d', '30d', '90d', '180d', '1y'],
  calendar: ['today', 'week', 'month', 'year'],
} as const;

/** All allowed `/api/v1/stats` time ranges in display order. */
export const STATS_RANGES = [
  ...STATS_RANGE_GROUPS.rolling,
  ...STATS_RANGE_GROUPS.calendar,
] as const;

/** Time range parameter accepted by `/api/v1/stats`. */
export type StatsRange = (typeof STATS_RANGES)[number];

/** Display group for a stats time range. */
export type StatsRangeGroup = keyof typeof STATS_RANGE_GROUPS;

/** Default time range for `/api/v1/stats`. */
export const DEFAULT_STATS_RANGE: StatsRange = '7d';

/** Allowed sub-tabs for the `?view=quiz` view. */
export const QUIZ_TABS = ['start', 'wrongbook', 'history'] as const;

/** Sub-tab identifier for the Quiz view (`start` is the default, omitted from URL). */
export type QuizTab = (typeof QUIZ_TABS)[number];

/** Default Quiz sub-tab (omitted from `?tab=` query param). */
export const DEFAULT_QUIZ_TAB: QuizTab = 'start';

/** Bucket granularity returned in `StatsUsageSummary.granularity`. */
export type StatsGranularity = 'hour' | 'day';

/** Backing persistence mode reported by `StatsUsage.persistence`. */
export type StatsPersistence = 'file' | 'memory' | 'degraded';

/** Canonical business endpoint identifiers counted by `/api/v1/stats`. */
export type StatsEndpointName =
  | 'daily'
  | 'daily_history'
  | 'daily_calendar'
  | 'random_words'
  | 'random_quotes'
  | 'dictionary_search'
  | 'dictionary_lookup';

/** Canonical negotiated output format identifiers counted by `/api/v1/stats`. */
export type StatsFormatName =
  | 'json'
  | 'text'
  | 'csv'
  | 'xml'
  | 'yaml'
  | 'markdown'
  | 'svg'
  | 'js';

/** Corpus inventory section of `/api/v1/stats` (from in-memory snapshot). */
export interface StatsCorpus {
  dataset_version: number;
  updated_at: string;
  word_count: number;
  example_count: number;
  quote_count: number;
  daily_pool_word_count: number;
  cefr_levels: TagStat[];
  pos_list: TagStat[];
  tags: TagStat[];
  quote_categories: TagStat[];
  ngsl_tiers: TagStat[];
  collins_stars: TagStat[];
  word_length_buckets: TagStat[];
}

/** One entry in `StatsEditions.recent`. */
export interface StatsRecentEdition {
  date: string;
  word: string;
  cefr: string | null;
}

/** Daily edition archive summary in `/api/v1/stats`. */
export interface StatsEditions {
  total: number;
  first_date: string | null;
  latest_date: string | null;
  recent: StatsRecentEdition[];
}

/** Single time bucket in `StatsUsageSummary.series`. */
export interface StatsSeriesPoint {
  /** `YYYY-MM-DD` for day granularity, RFC 3339 local hour start for hour granularity. */
  t: string;
  /** `null` when the bucket predates `since`; `0` when collected with no calls. */
  count: number | null;
}

/** Popular filter dimensions passing anti-gaming thresholds. */
export interface StatsHotFilters {
  cefr: TagStat[];
  tags: TagStat[];
}

/** Popular looked-up word passing anti-gaming thresholds. */
export interface StatsHotWord {
  name: string;
  count: number;
  cefr: string | null;
}

/** Usage statistics for the selected range, returned when `StatsUsage.enabled` is true. */
export interface StatsUsageSummary {
  range: StatsRange;
  timezone: string;
  granularity: StatsGranularity;
  start: string;
  end: string;
  total_requests: number;
  previous_total_requests: number | null;
  previous_start?: string | null;
  previous_end?: string | null;
  series: StatsSeriesPoint[];
  hour_of_day: number[];
  by_endpoint: TagStat[];
  by_format: TagStat[];
  hot_filters: StatsHotFilters;
  hot_words: StatsHotWord[];
}

/** Usage statistics section of `/api/v1/stats`. */
export interface StatsUsage {
  enabled: boolean;
  generated_at: string;
  refresh_interval_seconds: number;
  persistence: StatsPersistence;
  since: string | null;
  today_requests: number;
  summary: StatsUsageSummary | null;
}

/** Full `data` payload returned by `GET /api/v1/stats`. */
export interface StatsPayload {
  corpus: StatsCorpus;
  editions: StatsEditions | null;
  usage: StatsUsage;
}
