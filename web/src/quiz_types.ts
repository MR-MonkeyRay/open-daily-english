/**
 * @fileoverview Vocabulary quiz API DTOs, domain enums, and localStorage
 * persistence models aligned with `api/openapi.yaml` (`getQuiz` / `Quiz*`).
 */

import type {CefrSource, IpaTranscription, ResponseMeta, WordSense} from './types';

// --- Business Enums & Constants ---

/** Concrete difficulty tier of a quiz word (1=A1, 2=A2, 3=B1, 4=B2, 5=C1-C2). */
export type QuizWordDiff = 1 | 2 | 3 | 4 | 5;

/** All concrete difficulty tiers in ascending order. */
export const QUIZ_WORD_DIFFS: readonly QuizWordDiff[] = [1, 2, 3, 4, 5] as const;

/** Difficulty selector (`0` mixes all tiers; `1`–`5` selects a single tier). */
export type QuizDiff = 0 | QuizWordDiff;

/** All allowed difficulty selector values. */
export const QUIZ_DIFFS: readonly QuizDiff[] = [0, 1, 2, 3, 4, 5] as const;

/** User-selected quiz direction preference. */
export type QuizMode = 'en-zh' | 'zh-en' | 'listen-zh' | 'mixed';

/** All allowed quiz direction modes. */
export const QUIZ_MODES: readonly QuizMode[] = ['en-zh', 'zh-en', 'listen-zh', 'mixed'] as const;

/** Resolved direction for a single question. */
export type QuestionKind = 'en-zh' | 'zh-en' | 'listen-zh';

/** All allowed per-question directions. */
export const QUESTION_KINDS: readonly QuestionKind[] = ['en-zh', 'zh-en', 'listen-zh'] as const;

/** Origin of a quiz session. */
export type QuizSource = 'random' | 'review' | 'retry';

/** All allowed quiz session origins. */
export const QUIZ_SOURCES: readonly QuizSource[] = ['random', 'review', 'retry'] as const;

/** Allowed question counts per random quiz round. */
export type QuizRoundSize = 10 | 20 | 30;

/** All allowed round sizes. */
export const QUIZ_ROUND_SIZES: readonly QuizRoundSize[] = [10, 20, 30] as const;

/** Canonical exam word-list codes accepted by random-mode `GET /api/v1/quiz?tag=`. */
export type QuizExamTag = 'zk' | 'gk' | 'cet4' | 'cet6' | 'ky' | 'ielts' | 'toefl' | 'gre';

/** All canonical exam word-list codes in display order (`oxford` is not a quiz tag). */
export const QUIZ_EXAM_TAGS: readonly QuizExamTag[] = [
  'zk',
  'gk',
  'cet4',
  'cet6',
  'ky',
  'ielts',
  'toefl',
  'gre',
] as const;

/** Deck cursor key: `'<diff>'` when untagged, `'<diff>:<tag>'` when filtered by word list. */
export type QuizDeckKey = `${QuizDiff}` | `${QuizDiff}:${QuizExamTag}`;

/** CEFR level enum matching OpenAPI `QuizPrompt.cefr` and `QuizOption.cefr`. */
export type QuizCefrLevel = 'A1' | 'A2' | 'B1' | 'B2' | 'C1' | 'C2';

/** All valid CEFR level labels. */
export const QUIZ_CEFR_LEVELS: readonly QuizCefrLevel[] = [
  'A1',
  'A2',
  'B1',
  'B2',
  'C1',
  'C2',
] as const;

/** Reason a requested review headword could not produce a question. */
export type QuizUnavailableReason =
  | 'word_not_found'
  | 'not_in_core'
  | 'not_enough_options';

/** All allowed unavailability reasons. */
export const QUIZ_UNAVAILABLE_REASONS: readonly QuizUnavailableReason[] = [
  'word_not_found',
  'not_in_core',
  'not_enough_options',
] as const;

// --- Contract DTOs (`GET /api/v1/quiz`) ---

/** Prompt word metadata returned inside `QuizQuestion.prompt`. */
export interface QuizPrompt {
  id: number;
  word: string;
  pos: string;
  diff: QuizWordDiff;
  cefr?: QuizCefrLevel;
  cefr_source?: CefrSource;
  ipa?: IpaTranscription;
}

/** One of the four multiple-choice options in `QuizQuestion.options`. */
export interface QuizOption {
  id: number;
  word: string;
  label: string;
  label_pos: string;
  label_sense_index: number;
  diff: QuizWordDiff;
  cefr?: QuizCefrLevel;
  cefr_source?: CefrSource;
  ipa?: IpaTranscription;
  senses: WordSense[];
}

/** Four-option question returned by `GET /api/v1/quiz`. */
export interface QuizQuestion {
  prompt: QuizPrompt;
  options: QuizOption[];
  answer_id: number;
}

/** Pagination cursor for random-mode quiz responses. */
export interface QuizPage {
  offset: number;
  next_offset: number | null;
  candidate_total: number;
  skipped: number;
}

/** Headword skipped during review-mode quiz assembly. */
export interface QuizUnavailable {
  word: string;
  reason: QuizUnavailableReason;
}

/** `data` payload for random-mode `GET /api/v1/quiz`. */
export interface QuizRandomData {
  questions: QuizQuestion[];
  page: QuizPage;
}

/** `data` payload for review-mode `GET /api/v1/quiz`. */
export interface QuizReviewData {
  questions: QuizQuestion[];
  unavailable: QuizUnavailable[];
}

/** `meta` payload for `GET /api/v1/quiz` (`revision` is always required). */
export interface QuizMeta extends ResponseMeta {
  revision: string;
  utc_offset?: string;
  count?: number;
  license_notice?: string;
}

/** Standard envelope returned by `GET /api/v1/quiz`. */
export interface QuizEnvelope<
  T extends QuizRandomData | QuizReviewData = QuizRandomData | QuizReviewData,
> {
  data: T;
  meta: QuizMeta;
}

// --- Local Persistence Types ---

/** Versioned envelope wrapping every quiz `localStorage` entry. */
export interface QuizStorageEnvelope<T> {
  schemaVersion: number;
  updatedAt: string;
  data: T;
}

/** Runtime persistence mode for quiz local storage. */
export type QuizStorageMode = 'persistent' | 'memory' | 'readonly';

/** Reason why quiz local storage is degraded or read-only. */
export type QuizStorageDegradeReason = 'none' | 'unavailable' | 'write-failed' | 'future-version';

/** Outcome reported by quiz local-storage clear operations. */
export type QuizClearResult = 'ok' | 'partial' | 'failed';

/** Per-difficulty deterministic deck cursor persisted in `ode-quiz-prefs`. */
export interface DeckCursor {
  seed: string;
  revision: string;
  nextOffset: number | null;
  candidateTotal: number;
  updatedAt: string;
}

/** User preferences and per-(difficulty, word list) deck cursors (`ode-quiz-prefs`). */
export interface QuizPrefsData {
  mode: QuizMode;
  diff: QuizDiff;
  roundSize: QuizRoundSize;
  /** Whether random rounds skip words marked `mastered` in the local wrong book. */
  avoidMastered: boolean;
  /** Optional single exam word-list filter (`null` = all words). */
  tag: QuizExamTag | null;
  decks: Partial<Record<QuizDeckKey, DeckCursor>>;
}

/** Deck cursor snapshot captured for an in-progress random session. */
export interface QuizSessionDeck {
  seed: string;
  revision: string;
  nextOffset: number | null;
  candidateTotal?: number;
}

/** Question stored in an in-progress session with its resolved direction. */
export interface QuizSessionQuestion extends QuizQuestion {
  kind: QuestionKind;
}

/** Recorded answer for one question in an in-progress session. */
export interface QuizSessionAnswer {
  selectedOptionId: number;
  correct: boolean;
  answeredAt: string;
}

/** In-progress quiz session persisted in `ode-quiz-session`. */
export interface QuizSessionData {
  sessionId: string;
  source: QuizSource;
  mode: QuizMode;
  diff: QuizDiff;
  /** Exam word-list filter active for this random round (omitted when untagged or non-random). */
  tag?: QuizExamTag;
  roundSize: QuizRoundSize;
  deck: QuizSessionDeck | null;
  questions: QuizSessionQuestion[];
  answers: QuizSessionAnswer[];
  currentIndex: number;
  revealed: boolean;
  pendingReviewWords: string[];
  startedAt: string;
  updatedAt: string;
  datasetVersion?: number;
}

/** Mastery lifecycle status persisted on a wrong-book entry (`paused` marks non-practice). */
export type WrongBookStatus = 'active' | 'mastered';

/** Logical lifecycle state of a wrong-book entry across UI filters and practice selection. */
export type WrongBookEntryState = 'active' | 'mastered' | 'paused';

/** Single headword record stored in `ode-quiz-wrongbook`. */
export interface WrongBookEntry {
  /** Verbatim headword (primary key). */
  word: string;
  id: number;
  datasetVersion: number;
  diff: QuizWordDiff;
  cefr?: QuizCefrLevel;
  ipa?: IpaTranscription;
  /** Up to the first 3 senses captured when the word was missed or queued. */
  senses: WordSense[];
  /** Number of quiz misses (`0` when added manually and not yet missed). */
  wrongCount: number;
  correctStreak: number;
  status: WrongBookStatus;
  /** True when taken out of practice while preserving real quiz history (omitted otherwise). */
  paused?: true;
  /**
   * Distinguishes quiz-answered 0-miss entries (`true`) from manually mastered
   * entries with no quiz answers (`false`); omitted otherwise.
   */
  answered?: boolean;
  /** ISO timestamp of the first real quiz miss (omitted when `wrongCount === 0`). */
  firstWrongAt?: string;
  /** ISO timestamp of the latest real quiz miss (omitted when `wrongCount === 0`). */
  lastWrongAt?: string;
  lastSeenAt: string;
  updatedAt: string;
}

/** Wrong-answer notebook keyed by verbatim headword (`ode-quiz-wrongbook`). */
export interface QuizWrongBookData {
  entries: Record<string, WrongBookEntry>;
}

/** Cumulative answered/correct counter pair. */
export interface QuizAccuracyBucket {
  answered: number;
  correct: number;
}

/** Cumulative quiz statistics across all completed sessions. */
export interface QuizHistoryAggregates {
  totalSessions: number;
  totalAnswered: number;
  totalCorrect: number;
  byDiff: Record<QuizWordDiff, QuizAccuracyBucket>;
  byKind: Record<QuestionKind, QuizAccuracyBucket>;
}

/** One browser-local day's quiz activity (`YYYY-MM-DD`). */
export interface QuizDailyTrendEntry {
  date: string;
  sessions: number;
  answered: number;
  correct: number;
}

/** Summary of a single completed quiz session. */
export interface QuizSessionSummary {
  sessionId: string;
  source: QuizSource;
  mode: QuizMode;
  diff: QuizDiff;
  /** Exam word-list filter active for this random round (omitted when untagged or non-random). */
  tag?: QuizExamTag;
  total: number;
  correct: number;
  durationMs: number;
  completedAt: string;
  wrongWords: string[];
}

/** Cumulative stats, 90-day local trend, and recent sessions (`ode-quiz-history`). */
export interface QuizHistoryData {
  aggregates: QuizHistoryAggregates;
  dailyTrend: QuizDailyTrendEntry[];
  recentSessions: QuizSessionSummary[];
}
