/**
 * @fileoverview API fields and state consumed by the Open Daily English SPA.
 * Follows Google TypeScript Style Guide: named exports only, zero `any`.
 */

/** International Phonetic Alphabet transcriptions for UK and US English. */
interface IpaTranscription {
  uk?: string;
  us?: string;
}

/** Part-of-speech aligned bilingual sense definition. */
interface WordSense {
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

/** Server timezone, dataset version, and rollover metadata. */
export interface ResponseMeta {
  dataset_version: number;
  server_date: string;
  server_timezone: string;
  next_rollover_in_sec?: number;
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
