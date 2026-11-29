/**
 * @fileoverview Wire-format interfaces for the Open Daily English REST API v1.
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
  source?: string;
}

/** License-attributed bilingual example sentence pair. */
export interface ExampleSentence {
  en: string;
  zh: string;
  source: string;
  attribution: string;
  license: string;
  audio_url?: string;
}

/** Bilingual lexical card returned by daily, random, and headword endpoints. */
export interface LexicalWord {
  id: number;
  word: string;
  ipa?: IpaTranscription;
  cefr?: string;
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
  id: number;
  en: string;
  zh: string;
  author: string;
  category: string;
  source: string;
  attribution: string;
  license: string;
}

/** Authoritative daily edition pairing one word and one quote for a date. */
export interface DailyEdition {
  date: string;
  server_tz: string;
  word: LexicalWord;
  quote: BilingualQuote;
}

/** Server timezone, dataset version, seed, and attribution metadata. */
export interface ResponseMeta {
  dataset_version: number;
  server_date: string;
  server_timezone: string;
  utc_offset: string;
  next_rollover_in_sec?: number;
  count?: number;
  seed?: string;
  fallback_from_date?: string;
  license_notice: string;
}

/** Standard JSON envelope wrapping all `/api/v1` payloads. */
export interface ApiEnvelope<T> {
  data: T;
  meta: ResponseMeta;
}

/** Count summary for an enumerated CEFR level, POS tag, or corpus tag. */
export interface TagStat {
  name: string;
  count: number;
}

/** Service capability and dataset inventory returned by `/api/v1/meta`. */
export interface ServiceMeta {
  service: string;
  version?: string;
  dataset_version: number;
  word_count: number;
  example_count: number;
  quote_count: number;
  updated_at: string;
  server_date: string;
  server_timezone: string;
  utc_offset: string;
  formats: string[];
  cefr_levels: TagStat[];
  pos_list: TagStat[];
  tags: TagStat[];
  quote_categories: TagStat[];
  attributions: string[];
}

/** Supported output formats exposed by the dual-track content negotiator. */
export type OutputFormat =
  | 'json'
  | 'text'
  | 'csv'
  | 'xml'
  | 'yaml'
  | 'markdown'
  | 'svg'
  | 'js';

/** Filter state controlling random word sampling. */
export interface RandomFilterOptions {
  cefr: string;
  pos: string;
  tag: string;
  ipaVariant: 'both' | 'us' | 'uk';
}
