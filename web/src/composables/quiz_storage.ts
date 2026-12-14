/**
 * @fileoverview Local persistence layer and pure domain operations for the
 * vocabulary quiz (`ode-quiz-prefs`, `ode-quiz-session`, `ode-quiz-wrongbook`,
 * `ode-quiz-history`). Handles schema versioning, strict per-field whitelist
 * sanitization, future-version read-only degradation, private-mode memory
 * fallback, and `QuotaExceededError` history trimming.
 */

import {computed, shallowRef, type ComputedRef} from 'vue';
import {
  QUESTION_KINDS,
  QUIZ_CEFR_LEVELS,
  QUIZ_DIFFS,
  QUIZ_MODES,
  QUIZ_SOURCES,
  QUIZ_WORD_DIFFS,
  type DeckCursor,
  type QuestionKind,
  type QuizAccuracyBucket,
  type QuizCefrLevel,
  type QuizDailyTrendEntry,
  type QuizDiff,
  type QuizHistoryAggregates,
  type QuizHistoryData,
  type QuizMode,
  type QuizOption,
  type QuizPrefsData,
  type QuizPrompt,
  type QuizRoundSize,
  type QuizSessionAnswer,
  type QuizSessionData,
  type QuizSessionDeck,
  type QuizSessionQuestion,
  type QuizSessionSummary,
  type QuizSource,
  type QuizStorageEnvelope,
  type QuizStorageMode,
  type QuizWordDiff,
  type QuizWrongBookData,
  type WrongBookEntry,
  type WrongBookStatus,
} from '../quiz_types';
import type {CefrSource, IpaTranscription, WordSense} from '../types';
import {isValidIsoDate} from './today_edition';

/** Current persisted schema version shared by all four quiz keys. */
export const QUIZ_SCHEMA_VERSION = 1;

/** Canonical `localStorage` keys owned by the quiz feature. */
export const QUIZ_STORAGE_KEYS = {
  prefs: 'ode-quiz-prefs',
  session: 'ode-quiz-session',
  wrongBook: 'ode-quiz-wrongbook',
  history: 'ode-quiz-history',
} as const;

export type QuizStorageKeyName = keyof typeof QUIZ_STORAGE_KEYS;

export const MAX_WRONGBOOK_ENTRIES = 500;
export const MAX_WRONGBOOK_SENSES = 3;
export const MASTERED_STREAK_THRESHOLD = 2;
export const MAX_DAILY_TREND_DAYS = 90;
export const MAX_RECENT_SESSIONS = 100;
export const QUOTA_TRIM_RECENT_SESSIONS = 30;

const MAX_QUIZ_OFFSET = 2_147_483_647;
const QUIZ_SEED_RE = /^[0-9a-f]{32}$/;
const QUIZ_REVISION_RE = /^q1\.[0-9]{1,20}$/;

const VALID_MODES: ReadonlySet<string> = new Set<string>(QUIZ_MODES);
const VALID_KINDS: ReadonlySet<string> = new Set<string>(QUESTION_KINDS);
const VALID_SOURCES: ReadonlySet<string> = new Set<string>(QUIZ_SOURCES);
const VALID_CEFR_LEVELS: ReadonlySet<string> = new Set<string>(QUIZ_CEFR_LEVELS);
const VALID_CEFR_SOURCES: ReadonlySet<string> = new Set<string>([
  'cefrj',
  'octanove',
  'curated',
  'inferred',
]);
const VALID_WRONG_STATUSES: ReadonlySet<string> = new Set<string>(['active', 'mastered']);

const DEFAULT_NOW = (): Date => new Date();

// --- Low-Level Guards & Helpers ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/** Sets an own enumerable data property safely (even when `key === '__proto__'`). */
function setOwnProperty<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isValidTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value));
}

function isQuizMode(value: unknown): value is QuizMode {
  return typeof value === 'string' && VALID_MODES.has(value);
}

function isQuestionKind(value: unknown): value is QuestionKind {
  return typeof value === 'string' && VALID_KINDS.has(value);
}

function isQuizSource(value: unknown): value is QuizSource {
  return typeof value === 'string' && VALID_SOURCES.has(value);
}

function isQuizWordDiff(value: unknown): value is QuizWordDiff {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5;
}

function isQuizDiff(value: unknown): value is QuizDiff {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 5;
}

function isQuizRoundSize(value: unknown): value is QuizRoundSize {
  return value === 10 || value === 20 || value === 30;
}

function isQuizCefrLevel(value: unknown): value is QuizCefrLevel {
  return typeof value === 'string' && VALID_CEFR_LEVELS.has(value);
}

function isCefrSource(value: unknown): value is CefrSource {
  return typeof value === 'string' && VALID_CEFR_SOURCES.has(value);
}

function isWrongBookStatus(value: unknown): value is WrongBookStatus {
  return typeof value === 'string' && VALID_WRONG_STATUSES.has(value);
}

function isValidOffset(value: unknown): value is number {
  return isNonNegativeInt(value) && value <= MAX_QUIZ_OFFSET;
}

function isQuotaExceededError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  const candidate = err as {name?: unknown; code?: unknown};
  return (
    candidate.name === 'QuotaExceededError' ||
    candidate.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    candidate.code === 22 ||
    candidate.code === 1014
  );
}

/** Formats a `Date` as a browser-local `YYYY-MM-DD` calendar date string. */
export function formatLocalIsoDate(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// --- Default Factories ---

export function createDefaultQuizPrefs(): QuizPrefsData {
  return {
    mode: 'en-zh',
    diff: 0,
    roundSize: 10,
    decks: {},
  };
}

export function createDefaultQuizWrongBook(): QuizWrongBookData {
  return {
    entries: {},
  };
}

export function createDefaultQuizHistory(): QuizHistoryData {
  return {
    aggregates: {
      totalSessions: 0,
      totalAnswered: 0,
      totalCorrect: 0,
      byDiff: {
        1: {answered: 0, correct: 0},
        2: {answered: 0, correct: 0},
        3: {answered: 0, correct: 0},
        4: {answered: 0, correct: 0},
        5: {answered: 0, correct: 0},
      },
      byKind: {
        'en-zh': {answered: 0, correct: 0},
        'zh-en': {answered: 0, correct: 0},
      },
    },
    dailyTrend: [],
    recentSessions: [],
  };
}

// --- Per-Field Whitelist Sanitizers ---

function sanitizeIpa(raw: unknown): IpaTranscription | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const uk = typeof raw.uk === 'string' && raw.uk.length > 0 ? raw.uk : undefined;
  const us = typeof raw.us === 'string' && raw.us.length > 0 ? raw.us : undefined;
  if (!uk && !us) {
    return undefined;
  }
  return {
    ...(uk ? {uk} : {}),
    ...(us ? {us} : {}),
  };
}

function sanitizeSense(raw: unknown): WordSense | null {
  if (!isRecord(raw) || !isNonEmptyString(raw.pos)) {
    return null;
  }
  const zh = typeof raw.zh === 'string' && raw.zh.length > 0 ? raw.zh : undefined;
  const en = typeof raw.en === 'string' && raw.en.length > 0 ? raw.en : undefined;
  return {
    pos: raw.pos,
    ...(zh ? {zh} : {}),
    ...(en ? {en} : {}),
  };
}

function sanitizeSenses(raw: unknown, maxCount?: number): WordSense[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: WordSense[] = [];
  for (const item of raw) {
    const clean = sanitizeSense(item);
    if (clean) {
      result.push(clean);
      if (maxCount !== undefined && result.length >= maxCount) {
        break;
      }
    }
  }
  return result;
}

function sanitizeDeckCursor(raw: unknown): DeckCursor | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (
    typeof raw.seed !== 'string' ||
    !QUIZ_SEED_RE.test(raw.seed) ||
    typeof raw.revision !== 'string' ||
    !QUIZ_REVISION_RE.test(raw.revision) ||
    (raw.nextOffset !== null && !isValidOffset(raw.nextOffset)) ||
    !isNonNegativeInt(raw.candidateTotal) ||
    !isValidTimestamp(raw.updatedAt)
  ) {
    return null;
  }
  return {
    seed: raw.seed,
    revision: raw.revision,
    nextOffset: raw.nextOffset,
    candidateTotal: raw.candidateTotal,
    updatedAt: raw.updatedAt,
  };
}

/** Sanitizes persisted quiz preferences with per-field fallback to defaults. */
export function sanitizeQuizPrefs(raw: unknown): QuizPrefsData {
  const defaults = createDefaultQuizPrefs();
  if (!isRecord(raw)) {
    return defaults;
  }
  const decks: Partial<Record<QuizDiff, DeckCursor>> = {};
  if (isRecord(raw.decks)) {
    for (const diff of QUIZ_DIFFS) {
      const key = String(diff);
      if (!hasOwn(raw.decks, key)) {
        continue;
      }
      const cleanDeck = sanitizeDeckCursor(raw.decks[key]);
      if (cleanDeck) {
        decks[diff] = cleanDeck;
      }
    }
  }
  return {
    mode: isQuizMode(raw.mode) ? raw.mode : defaults.mode,
    diff: isQuizDiff(raw.diff) ? raw.diff : defaults.diff,
    roundSize: isQuizRoundSize(raw.roundSize) ? raw.roundSize : defaults.roundSize,
    decks,
  };
}

function sanitizeQuizPrompt(raw: unknown): QuizPrompt | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (
    !isPositiveInt(raw.id) ||
    !isNonEmptyString(raw.word) ||
    !isNonEmptyString(raw.pos) ||
    !isQuizWordDiff(raw.diff)
  ) {
    return null;
  }
  const cefr = isQuizCefrLevel(raw.cefr) ? raw.cefr : undefined;
  const cefrSource = isCefrSource(raw.cefr_source) ? raw.cefr_source : undefined;
  const ipa = sanitizeIpa(raw.ipa);
  return {
    id: raw.id,
    word: raw.word,
    pos: raw.pos,
    diff: raw.diff,
    ...(cefr ? {cefr} : {}),
    ...(cefrSource ? {cefr_source: cefrSource} : {}),
    ...(ipa ? {ipa} : {}),
  };
}

function sanitizeQuizOption(raw: unknown): QuizOption | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (
    !isPositiveInt(raw.id) ||
    !isNonEmptyString(raw.word) ||
    !isNonEmptyString(raw.label) ||
    !isNonEmptyString(raw.label_pos) ||
    !isNonNegativeInt(raw.label_sense_index) ||
    !isQuizWordDiff(raw.diff) ||
    !Array.isArray(raw.senses)
  ) {
    return null;
  }
  const senses = sanitizeSenses(raw.senses);
  if (senses.length !== raw.senses.length || raw.label_sense_index >= senses.length) {
    return null;
  }
  const labeledSense = senses[raw.label_sense_index];
  if (!labeledSense || labeledSense.zh !== raw.label) {
    return null;
  }
  const cefr = isQuizCefrLevel(raw.cefr) ? raw.cefr : undefined;
  const cefrSource = isCefrSource(raw.cefr_source) ? raw.cefr_source : undefined;
  const ipa = sanitizeIpa(raw.ipa);
  return {
    id: raw.id,
    word: raw.word,
    label: raw.label,
    label_pos: raw.label_pos,
    label_sense_index: raw.label_sense_index,
    diff: raw.diff,
    ...(cefr ? {cefr} : {}),
    ...(cefrSource ? {cefr_source: cefrSource} : {}),
    ...(ipa ? {ipa} : {}),
    senses,
  };
}

function sanitizeSessionQuestion(raw: unknown): QuizSessionQuestion | null {
  if (!isRecord(raw) || !isQuestionKind(raw.kind) || !isPositiveInt(raw.answer_id)) {
    return null;
  }
  const prompt = sanitizeQuizPrompt(raw.prompt);
  if (!prompt || !Array.isArray(raw.options) || raw.options.length !== 4) {
    return null;
  }
  const options: QuizOption[] = [];
  let answerMatches = 0;
  for (const item of raw.options) {
    const opt = sanitizeQuizOption(item);
    if (!opt) {
      return null;
    }
    if (opt.id === raw.answer_id) {
      answerMatches += 1;
    }
    options.push(opt);
  }
  if (raw.answer_id !== prompt.id || answerMatches !== 1) {
    return null;
  }
  return {
    prompt,
    options,
    answer_id: raw.answer_id,
    kind: raw.kind,
  };
}

function sanitizeSessionAnswer(raw: unknown): QuizSessionAnswer | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (
    (raw.selectedOptionId !== null && !isPositiveInt(raw.selectedOptionId)) ||
    typeof raw.correct !== 'boolean' ||
    !isValidTimestamp(raw.answeredAt)
  ) {
    return null;
  }
  return {
    selectedOptionId: raw.selectedOptionId,
    correct: raw.correct,
    answeredAt: raw.answeredAt,
  };
}

function sanitizeSessionDeck(raw: unknown): QuizSessionDeck | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (
    typeof raw.seed !== 'string' ||
    !QUIZ_SEED_RE.test(raw.seed) ||
    typeof raw.revision !== 'string' ||
    !QUIZ_REVISION_RE.test(raw.revision) ||
    (raw.nextOffset !== null && !isValidOffset(raw.nextOffset))
  ) {
    return null;
  }
  const candidateTotal = isNonNegativeInt(raw.candidateTotal) ? raw.candidateTotal : undefined;
  return {
    seed: raw.seed,
    revision: raw.revision,
    nextOffset: raw.nextOffset,
    ...(candidateTotal !== undefined ? {candidateTotal} : {}),
  };
}

/** Sanitizes a persisted in-progress quiz session; returns `null` if corrupt. */
export function sanitizeQuizSession(raw: unknown): QuizSessionData | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (
    !isNonEmptyString(raw.sessionId) ||
    !isQuizSource(raw.source) ||
    !isQuizMode(raw.mode) ||
    !isQuizDiff(raw.diff) ||
    !isQuizRoundSize(raw.roundSize) ||
    !Array.isArray(raw.questions) ||
    !Array.isArray(raw.answers) ||
    !isNonNegativeInt(raw.currentIndex) ||
    typeof raw.revealed !== 'boolean' ||
    !Array.isArray(raw.pendingReviewWords) ||
    !isValidTimestamp(raw.startedAt) ||
    !isValidTimestamp(raw.updatedAt)
  ) {
    return null;
  }

  let deck: QuizSessionDeck | null = null;
  if (raw.source === 'random') {
    if (raw.deck !== null) {
      deck = sanitizeSessionDeck(raw.deck);
      if (!deck) {
        return null;
      }
    }
  } else if (raw.deck !== null) {
    deck = null;
  }

  const questions: QuizSessionQuestion[] = [];
  for (const item of raw.questions) {
    const cleanQ = sanitizeSessionQuestion(item);
    if (!cleanQ) {
      return null;
    }
    questions.push(cleanQ);
  }

  if (raw.answers.length > questions.length) {
    return null;
  }
  const answers: QuizSessionAnswer[] = [];
  for (const item of raw.answers) {
    const cleanA = sanitizeSessionAnswer(item);
    if (!cleanA) {
      return null;
    }
    answers.push(cleanA);
  }

  const pendingReviewWords: string[] = [];
  for (const word of raw.pendingReviewWords) {
    if (isNonEmptyString(word)) {
      pendingReviewWords.push(word);
    }
  }

  if (questions.length === 0 && pendingReviewWords.length === 0) {
    return null;
  }
  if (raw.currentIndex > questions.length) {
    return null;
  }

  const datasetVersion = isNonNegativeInt(raw.datasetVersion) ? raw.datasetVersion : undefined;

  return {
    sessionId: raw.sessionId,
    source: raw.source,
    mode: raw.mode,
    diff: raw.diff,
    roundSize: raw.roundSize,
    deck,
    questions,
    answers,
    currentIndex: raw.currentIndex,
    revealed: raw.revealed,
    pendingReviewWords,
    startedAt: raw.startedAt,
    updatedAt: raw.updatedAt,
    ...(datasetVersion !== undefined ? {datasetVersion} : {}),
  };
}

function sanitizeWrongBookEntry(expectedKey: string, raw: unknown): WrongBookEntry | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (
    !isNonEmptyString(raw.word) ||
    raw.word !== expectedKey ||
    !isPositiveInt(raw.id) ||
    !isNonNegativeInt(raw.datasetVersion) ||
    !isQuizWordDiff(raw.diff) ||
    !isPositiveInt(raw.wrongCount) ||
    !isNonNegativeInt(raw.correctStreak) ||
    !isWrongBookStatus(raw.status) ||
    !isValidTimestamp(raw.firstWrongAt) ||
    !isValidTimestamp(raw.lastWrongAt) ||
    !isValidTimestamp(raw.lastSeenAt) ||
    !isValidTimestamp(raw.updatedAt)
  ) {
    return null;
  }
  const cefr = isQuizCefrLevel(raw.cefr) ? raw.cefr : undefined;
  const ipa = sanitizeIpa(raw.ipa);
  const senses = sanitizeSenses(raw.senses, MAX_WRONGBOOK_SENSES);
  return {
    word: raw.word,
    id: raw.id,
    datasetVersion: raw.datasetVersion,
    diff: raw.diff,
    ...(cefr ? {cefr} : {}),
    ...(ipa ? {ipa} : {}),
    senses,
    wrongCount: raw.wrongCount,
    correctStreak: raw.correctStreak,
    status: raw.status,
    firstWrongAt: raw.firstWrongAt,
    lastWrongAt: raw.lastWrongAt,
    lastSeenAt: raw.lastSeenAt,
    updatedAt: raw.updatedAt,
  };
}

/**
 * Enforces the wrong-book capacity ceiling (`MAX_WRONGBOOK_ENTRIES`).
 * Evicts oldest `mastered` entries first (by `updatedAt`), then oldest `active` entries.
 */
export function evictWrongBookOverflow(
  entries: Record<string, WrongBookEntry>,
  maxEntries = MAX_WRONGBOOK_ENTRIES,
): Record<string, WrongBookEntry> {
  const keys = Object.keys(entries);
  if (keys.length <= maxEntries) {
    return entries;
  }
  const sorted = keys
    .map((key) => entries[key]!)
    .sort((a, b) => {
      if (a.status !== b.status) {
        return a.status === 'mastered' ? -1 : 1;
      }
      const timeDiff = Date.parse(a.updatedAt) - Date.parse(b.updatedAt);
      if (timeDiff !== 0) {
        return timeDiff;
      }
      if (a.updatedAt !== b.updatedAt) {
        return a.updatedAt < b.updatedAt ? -1 : 1;
      }
      return a.word < b.word ? -1 : a.word > b.word ? 1 : 0;
    });

  const victims = new Set<string>(
    sorted.slice(0, keys.length - maxEntries).map((entry) => entry.word),
  );
  const kept: Record<string, WrongBookEntry> = {};
  for (const key of keys) {
    if (!victims.has(key)) {
      setOwnProperty(kept, key, entries[key]!);
    }
  }
  return kept;
}

/** Sanitizes the wrong-answer notebook, dropping only malformed entries and enforcing the cap. */
export function sanitizeQuizWrongBook(raw: unknown): QuizWrongBookData {
  if (!isRecord(raw) || !isRecord(raw.entries)) {
    return createDefaultQuizWrongBook();
  }
  const cleanEntries: Record<string, WrongBookEntry> = {};
  for (const key of Object.keys(raw.entries)) {
    const clean = sanitizeWrongBookEntry(key, raw.entries[key]);
    if (clean) {
      setOwnProperty(cleanEntries, key, clean);
    }
  }
  return {
    entries: evictWrongBookOverflow(cleanEntries, MAX_WRONGBOOK_ENTRIES),
  };
}

function sanitizeAccuracyBucket(raw: unknown): QuizAccuracyBucket {
  if (!isRecord(raw)) {
    return {answered: 0, correct: 0};
  }
  const answered = isNonNegativeInt(raw.answered) ? raw.answered : 0;
  const correct = isNonNegativeInt(raw.correct) ? Math.min(raw.correct, answered) : 0;
  return {answered, correct};
}

function sanitizeAggregates(raw: unknown): QuizHistoryAggregates {
  const defaults = createDefaultQuizHistory().aggregates;
  if (!isRecord(raw)) {
    return defaults;
  }
  const totalSessions = isNonNegativeInt(raw.totalSessions) ? raw.totalSessions : 0;
  const totalAnswered = isNonNegativeInt(raw.totalAnswered) ? raw.totalAnswered : 0;
  const totalCorrect = isNonNegativeInt(raw.totalCorrect)
    ? Math.min(raw.totalCorrect, totalAnswered)
    : 0;

  const byDiff = {...defaults.byDiff};
  if (isRecord(raw.byDiff)) {
    for (const diff of QUIZ_WORD_DIFFS) {
      const key = String(diff);
      if (hasOwn(raw.byDiff, key)) {
        byDiff[diff] = sanitizeAccuracyBucket(raw.byDiff[key]);
      }
    }
  }

  const byKind = {...defaults.byKind};
  if (isRecord(raw.byKind)) {
    for (const kind of QUESTION_KINDS) {
      if (hasOwn(raw.byKind, kind)) {
        byKind[kind] = sanitizeAccuracyBucket(raw.byKind[kind]);
      }
    }
  }

  return {
    totalSessions,
    totalAnswered,
    totalCorrect,
    byDiff,
    byKind,
  };
}

function sanitizeDailyTrendEntry(raw: unknown): QuizDailyTrendEntry | null {
  if (!isRecord(raw) || typeof raw.date !== 'string' || !isValidIsoDate(raw.date)) {
    return null;
  }
  const sessions = isNonNegativeInt(raw.sessions) ? raw.sessions : 0;
  const answered = isNonNegativeInt(raw.answered) ? raw.answered : 0;
  const correct = isNonNegativeInt(raw.correct) ? Math.min(raw.correct, answered) : 0;
  return {date: raw.date, sessions, answered, correct};
}

function sanitizeSessionSummary(raw: unknown): QuizSessionSummary | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (
    !isNonEmptyString(raw.sessionId) ||
    !isQuizSource(raw.source) ||
    !isQuizMode(raw.mode) ||
    !isQuizDiff(raw.diff) ||
    !isNonNegativeInt(raw.total) ||
    !isNonNegativeInt(raw.correct) ||
    !isNonNegativeInt(raw.durationMs) ||
    !isValidTimestamp(raw.completedAt) ||
    !Array.isArray(raw.wrongWords)
  ) {
    return null;
  }
  const seenWrong = new Set<string>();
  const wrongWords: string[] = [];
  for (const w of raw.wrongWords) {
    if (isNonEmptyString(w) && !seenWrong.has(w)) {
      seenWrong.add(w);
      wrongWords.push(w);
    }
  }
  return {
    sessionId: raw.sessionId,
    source: raw.source,
    mode: raw.mode,
    diff: raw.diff,
    total: raw.total,
    correct: Math.min(raw.correct, raw.total),
    durationMs: raw.durationMs,
    completedAt: raw.completedAt,
    wrongWords,
  };
}

/** Sanitizes quiz history, deduplicating days/sessions and enforcing the 90d / 100-round limits. */
export function sanitizeQuizHistory(raw: unknown): QuizHistoryData {
  if (!isRecord(raw)) {
    return createDefaultQuizHistory();
  }
  const aggregates = sanitizeAggregates(raw.aggregates);

  const trendByDate = new Map<string, QuizDailyTrendEntry>();
  if (Array.isArray(raw.dailyTrend)) {
    for (const item of raw.dailyTrend) {
      const clean = sanitizeDailyTrendEntry(item);
      if (clean) {
        trendByDate.set(clean.date, clean);
      }
    }
  }
  const dailyTrend = Array.from(trendByDate.values())
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .slice(-MAX_DAILY_TREND_DAYS);

  const seenSessionIds = new Set<string>();
  const recentSessions: QuizSessionSummary[] = [];
  if (Array.isArray(raw.recentSessions)) {
    for (const item of raw.recentSessions) {
      const clean = sanitizeSessionSummary(item);
      if (clean && !seenSessionIds.has(clean.sessionId)) {
        seenSessionIds.add(clean.sessionId);
        recentSessions.push(clean);
        if (recentSessions.length >= MAX_RECENT_SESSIONS) {
          break;
        }
      }
    }
  }

  return {
    aggregates,
    dailyTrend,
    recentSessions,
  };
}

// --- Pure Domain Operations ---

/** Minimal word snapshot needed to record or refresh a wrong-book entry. */
export interface WrongWordSnapshot {
  word: string;
  id: number;
  datasetVersion: number;
  diff: QuizWordDiff;
  cefr?: QuizCefrLevel;
  ipa?: IpaTranscription;
  senses: readonly WordSense[];
}

/** Per-question outcome used to update cumulative `byDiff` and `byKind` stats. */
export interface CompletedQuestionOutcome {
  diff: QuizWordDiff;
  kind: QuestionKind;
  correct: boolean;
}

/** Input payload for settling a completed quiz round into history. */
export interface CompleteSessionInput {
  sessionId: string;
  source: QuizSource;
  mode: QuizMode;
  diff: QuizDiff;
  durationMs: number;
  completedAt?: string;
  outcomes: readonly CompletedQuestionOutcome[];
  wrongWords: readonly string[];
}

/** Updates preference fields (`mode`, `diff`, `roundSize`) while preserving deck cursors. */
export function updateQuizPrefs(
  prefs: QuizPrefsData,
  patch: Partial<Pick<QuizPrefsData, 'mode' | 'diff' | 'roundSize'>>,
): QuizPrefsData {
  return {
    mode: patch.mode !== undefined && isQuizMode(patch.mode) ? patch.mode : prefs.mode,
    diff: patch.diff !== undefined && isQuizDiff(patch.diff) ? patch.diff : prefs.diff,
    roundSize:
      patch.roundSize !== undefined && isQuizRoundSize(patch.roundSize)
        ? patch.roundSize
        : prefs.roundSize,
    decks: {...prefs.decks},
  };
}

/** Reads the persisted deck cursor for a difficulty tier, or `null` if none exists. */
export function getDeckCursor(prefs: QuizPrefsData, diff: QuizDiff): DeckCursor | null {
  return hasOwn(prefs.decks, String(diff)) ? (prefs.decks[diff] ?? null) : null;
}

/** Sets or clears a difficulty tier's deck cursor inside preferences. */
export function setDeckCursor(
  prefs: QuizPrefsData,
  diff: QuizDiff,
  cursor: DeckCursor | null,
): QuizPrefsData {
  const nextDecks: Partial<Record<QuizDiff, DeckCursor>> = {...prefs.decks};
  if (cursor === null) {
    delete nextDecks[diff];
  } else {
    nextDecks[diff] = {...cursor};
  }
  return {
    ...prefs,
    decks: nextDecks,
  };
}

/**
 * Records a wrong answer in the wrong-answer notebook: creates or refreshes the
 * entry (`wrongCount + 1`, `correctStreak = 0`, `status = 'active'`, up to 3
 * senses, updated `datasetVersion`) and enforces the 500-entry eviction cap.
 */
export function recordWrongAnswer(
  book: QuizWrongBookData,
  snapshot: WrongWordSnapshot,
  now: () => Date = DEFAULT_NOW,
): QuizWrongBookData {
  if (!isNonEmptyString(snapshot.word)) {
    return book;
  }
  const ts = now().toISOString();
  const existing = hasOwn(book.entries, snapshot.word) ? book.entries[snapshot.word] : undefined;
  const cleanIpa = sanitizeIpa(snapshot.ipa);
  const cleanSenses = sanitizeSenses(snapshot.senses, MAX_WRONGBOOK_SENSES);
  const entry: WrongBookEntry = {
    word: snapshot.word,
    id: snapshot.id,
    datasetVersion: snapshot.datasetVersion,
    diff: snapshot.diff,
    ...(snapshot.cefr && isQuizCefrLevel(snapshot.cefr) ? {cefr: snapshot.cefr} : {}),
    ...(cleanIpa ? {ipa: cleanIpa} : {}),
    senses: cleanSenses,
    wrongCount: (existing?.wrongCount ?? 0) + 1,
    correctStreak: 0,
    status: 'active',
    firstWrongAt: existing?.firstWrongAt ?? ts,
    lastWrongAt: ts,
    lastSeenAt: ts,
    updatedAt: ts,
  };

  const nextEntries: Record<string, WrongBookEntry> = {};
  for (const key of Object.keys(book.entries)) {
    setOwnProperty(nextEntries, key, book.entries[key]!);
  }
  setOwnProperty(nextEntries, snapshot.word, entry);
  return {
    entries: evictWrongBookOverflow(nextEntries, MAX_WRONGBOOK_ENTRIES),
  };
}

/**
 * Records a correct answer for a word already present in the wrong-answer
 * notebook: increments `correctStreak` and promotes to `'mastered'` once it
 * reaches `MASTERED_STREAK_THRESHOLD` (2). Words not in the book are ignored.
 */
export function recordCorrectAnswer(
  book: QuizWrongBookData,
  word: string,
  now: () => Date = DEFAULT_NOW,
): QuizWrongBookData {
  if (!hasOwn(book.entries, word)) {
    return book;
  }
  const existing = book.entries[word]!;
  const ts = now().toISOString();
  const nextStreak = existing.correctStreak + 1;
  const nextStatus: WrongBookStatus =
    nextStreak >= MASTERED_STREAK_THRESHOLD ? 'mastered' : existing.status;

  const nextEntries: Record<string, WrongBookEntry> = {};
  for (const key of Object.keys(book.entries)) {
    setOwnProperty(nextEntries, key, book.entries[key]!);
  }
  setOwnProperty(nextEntries, word, {
    ...existing,
    correctStreak: nextStreak,
    status: nextStatus,
    lastSeenAt: ts,
    updatedAt: ts,
  });
  return {entries: nextEntries};
}

/** Manually toggles a wrong-book entry between `'active'` and `'mastered'`. */
export function setWrongWordStatus(
  book: QuizWrongBookData,
  word: string,
  status: WrongBookStatus,
  now: () => Date = DEFAULT_NOW,
): QuizWrongBookData {
  if (!hasOwn(book.entries, word)) {
    return book;
  }
  const existing = book.entries[word]!;
  const ts = now().toISOString();
  const nextStreak =
    status === 'mastered'
      ? Math.max(existing.correctStreak, MASTERED_STREAK_THRESHOLD)
      : 0;

  const nextEntries: Record<string, WrongBookEntry> = {};
  for (const key of Object.keys(book.entries)) {
    setOwnProperty(nextEntries, key, book.entries[key]!);
  }
  setOwnProperty(nextEntries, word, {
    ...existing,
    status,
    correctStreak: nextStreak,
    updatedAt: ts,
  });
  return {entries: nextEntries};
}

/** Manually marks a wrong-book entry as `'mastered'`. */
export function markWrongWordMastered(
  book: QuizWrongBookData,
  word: string,
  now: () => Date = DEFAULT_NOW,
): QuizWrongBookData {
  return setWrongWordStatus(book, word, 'mastered', now);
}

/** Manually restores a `'mastered'` wrong-book entry back to `'active'`. */
export function restoreWrongWordActive(
  book: QuizWrongBookData,
  word: string,
  now: () => Date = DEFAULT_NOW,
): QuizWrongBookData {
  return setWrongWordStatus(book, word, 'active', now);
}

/** Deletes a single headword from the wrong-answer notebook. */
export function removeWrongWord(book: QuizWrongBookData, word: string): QuizWrongBookData {
  if (!hasOwn(book.entries, word)) {
    return book;
  }
  const nextEntries: Record<string, WrongBookEntry> = {};
  for (const key of Object.keys(book.entries)) {
    if (key !== word) {
      setOwnProperty(nextEntries, key, book.entries[key]!);
    }
  }
  return {entries: nextEntries};
}

/** Removes all `'mastered'` entries while keeping `'active'` wrong words intact. */
export function clearMasteredWrongWords(book: QuizWrongBookData): QuizWrongBookData {
  const keys = Object.keys(book.entries);
  const nextEntries: Record<string, WrongBookEntry> = {};
  let keptCount = 0;
  for (const key of keys) {
    const entry = book.entries[key]!;
    if (entry.status === 'active') {
      setOwnProperty(nextEntries, key, entry);
      keptCount += 1;
    }
  }
  if (keptCount === keys.length) {
    return book;
  }
  return {entries: nextEntries};
}

/**
 * Settles a completed session into cumulative aggregates, local-date daily
 * trends (max 90 days), and recent session summaries (max 100 rounds).
 * Deduplicates by `sessionId` so repeated settlement is idempotent.
 */
export function recordCompletedSession(
  history: QuizHistoryData,
  input: CompleteSessionInput,
  now: () => Date = DEFAULT_NOW,
): QuizHistoryData {
  if (
    !isNonEmptyString(input.sessionId) ||
    history.recentSessions.some((item) => item.sessionId === input.sessionId)
  ) {
    return history;
  }

  const completedAt =
    input.completedAt && isValidTimestamp(input.completedAt)
      ? input.completedAt
      : now().toISOString();
  const localDate = formatLocalIsoDate(new Date(completedAt));

  const total = input.outcomes.length;
  let correct = 0;

  const byDiff: Record<QuizWordDiff, QuizAccuracyBucket> = {
    1: {...history.aggregates.byDiff[1]},
    2: {...history.aggregates.byDiff[2]},
    3: {...history.aggregates.byDiff[3]},
    4: {...history.aggregates.byDiff[4]},
    5: {...history.aggregates.byDiff[5]},
  };
  const byKind: Record<QuestionKind, QuizAccuracyBucket> = {
    'en-zh': {...history.aggregates.byKind['en-zh']},
    'zh-en': {...history.aggregates.byKind['zh-en']},
  };

  for (const outcome of input.outcomes) {
    byDiff[outcome.diff].answered += 1;
    byKind[outcome.kind].answered += 1;
    if (outcome.correct) {
      correct += 1;
      byDiff[outcome.diff].correct += 1;
      byKind[outcome.kind].correct += 1;
    }
  }

  const aggregates: QuizHistoryAggregates = {
    totalSessions: history.aggregates.totalSessions + 1,
    totalAnswered: history.aggregates.totalAnswered + total,
    totalCorrect: history.aggregates.totalCorrect + correct,
    byDiff,
    byKind,
  };

  const trendMap = new Map<string, QuizDailyTrendEntry>();
  for (const day of history.dailyTrend) {
    trendMap.set(day.date, {...day});
  }
  const existingDay = trendMap.get(localDate);
  if (existingDay) {
    existingDay.sessions += 1;
    existingDay.answered += total;
    existingDay.correct += correct;
  } else {
    trendMap.set(localDate, {
      date: localDate,
      sessions: 1,
      answered: total,
      correct,
    });
  }
  const dailyTrend = Array.from(trendMap.values())
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .slice(-MAX_DAILY_TREND_DAYS);

  const seenWrong = new Set<string>();
  const wrongWords: string[] = [];
  for (const word of input.wrongWords) {
    if (isNonEmptyString(word) && !seenWrong.has(word)) {
      seenWrong.add(word);
      wrongWords.push(word);
    }
  }

  const summary: QuizSessionSummary = {
    sessionId: input.sessionId,
    source: input.source,
    mode: input.mode,
    diff: input.diff,
    total,
    correct,
    durationMs: Math.max(0, Math.round(Number.isFinite(input.durationMs) ? input.durationMs : 0)),
    completedAt,
    wrongWords,
  };

  const recentSessions = [summary, ...history.recentSessions].slice(0, MAX_RECENT_SESSIONS);

  return {
    aggregates,
    dailyTrend,
    recentSessions,
  };
}

/** Trims `recentSessions` when recovering from `QuotaExceededError`, preserving aggregates and trends. */
export function trimHistoryForQuota(
  history: QuizHistoryData,
  maxRecent = QUOTA_TRIM_RECENT_SESSIONS,
): QuizHistoryData {
  if (history.recentSessions.length <= maxRecent) {
    return history;
  }
  return {
    aggregates: history.aggregates,
    dailyTrend: history.dailyTrend,
    recentSessions: history.recentSessions.slice(0, maxRecent),
  };
}

// --- Schema Migration Pipeline ---

type MigrationStep = (data: unknown) => unknown;

const MIGRATIONS: Record<QuizStorageKeyName, Record<number, MigrationStep>> = {
  prefs: {},
  session: {},
  wrongBook: {},
  history: {},
};

function runMigrations(keyName: QuizStorageKeyName, fromVersion: number, data: unknown): unknown {
  let version = fromVersion;
  let current = data;
  const steps = MIGRATIONS[keyName];
  while (version < QUIZ_SCHEMA_VERSION) {
    const migrate = steps[version];
    if (migrate) {
      current = migrate(current);
    }
    version += 1;
  }
  return current;
}

interface ParsedEnvelopeResult<T> {
  value: T;
  isFutureVersion: boolean;
}

function parseVersionedEnvelope<T>(
  keyName: QuizStorageKeyName,
  rawString: string | null,
  sanitize: (data: unknown) => T,
  fallback: () => T,
): ParsedEnvelopeResult<T> {
  if (rawString === null) {
    return {value: fallback(), isFutureVersion: false};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawString);
  } catch {
    return {value: fallback(), isFutureVersion: false};
  }
  if (!isRecord(parsed) || !isPositiveInt(parsed.schemaVersion)) {
    return {value: fallback(), isFutureVersion: false};
  }
  if (parsed.schemaVersion > QUIZ_SCHEMA_VERSION) {
    return {
      value: sanitize(parsed.data),
      isFutureVersion: true,
    };
  }
  const migrated =
    parsed.schemaVersion < QUIZ_SCHEMA_VERSION
      ? runMigrations(keyName, parsed.schemaVersion, parsed.data)
      : parsed.data;
  return {
    value: sanitize(migrated),
    isFutureVersion: false,
  };
}

// --- Thin Reactive Persistence Store ---

export interface CreateQuizStorageOptions {
  /** Injectable clock for deterministic timestamps in tests. */
  now?: () => Date;
  /** Optional custom `Storage` backend (defaults to `window.localStorage`). */
  storage?: Storage | null;
}

export interface QuizStorageController {
  readonly storageMode: ComputedRef<QuizStorageMode>;
  readonly prefs: ComputedRef<QuizPrefsData>;
  readonly session: ComputedRef<QuizSessionData | null>;
  readonly wrongBook: ComputedRef<QuizWrongBookData>;
  readonly history: ComputedRef<QuizHistoryData>;

  /** Re-reads all four keys from backing storage (prepared for future cross-tab sync). */
  reload: () => void;

  // Prefs & deck cursors
  updatePrefs: (patch: Partial<Pick<QuizPrefsData, 'mode' | 'diff' | 'roundSize'>>) => void;
  getDeckCursor: (diff: QuizDiff) => DeckCursor | null;
  saveDeckCursor: (diff: QuizDiff, cursor: DeckCursor | null) => void;

  // In-progress session
  saveSession: (nextSession: QuizSessionData | null) => void;
  clearSession: () => void;

  // Wrong-answer notebook
  recordWrong: (snapshot: WrongWordSnapshot) => void;
  recordCorrect: (word: string) => void;
  markMastered: (word: string) => void;
  restoreActive: (word: string) => void;
  deleteWrongWord: (word: string) => void;

  // History settlement
  completeSession: (input: CompleteSessionInput) => boolean;

  // Tiered clearing
  clearMasteredWrongWords: () => void;
  clearHistory: () => void;
  clearAllData: () => void;
}

function resolveBackingStorage(explicit?: Storage | null): Storage | null {
  if (explicit !== undefined) {
    return explicit;
  }
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Creates an isolated quiz persistence store backed by `localStorage` with graceful degradation. */
export function createQuizStorage(options: CreateQuizStorageOptions = {}): QuizStorageController {
  const now = options.now ?? DEFAULT_NOW;

  const storageMode = shallowRef<QuizStorageMode>('persistent');
  const prefs = shallowRef<QuizPrefsData>(createDefaultQuizPrefs());
  const session = shallowRef<QuizSessionData | null>(null);
  const wrongBook = shallowRef<QuizWrongBookData>(createDefaultQuizWrongBook());
  const history = shallowRef<QuizHistoryData>(createDefaultQuizHistory());

  function getBackend(): Storage | null {
    return resolveBackingStorage(options.storage);
  }

  function serializeEnvelope<T>(data: T): string {
    const envelope: QuizStorageEnvelope<T> = {
      schemaVersion: QUIZ_SCHEMA_VERSION,
      updatedAt: now().toISOString(),
      data,
    };
    return JSON.stringify(envelope);
  }

  function readRawKey(backend: Storage, key: string): {ok: boolean; value: string | null} {
    try {
      return {ok: true, value: backend.getItem(key)};
    } catch {
      return {ok: false, value: null};
    }
  }

  function reload(): void {
    const backend = getBackend();
    if (!backend) {
      storageMode.value = 'memory';
      prefs.value = createDefaultQuizPrefs();
      session.value = null;
      wrongBook.value = createDefaultQuizWrongBook();
      history.value = createDefaultQuizHistory();
      return;
    }

    const rawPrefs = readRawKey(backend, QUIZ_STORAGE_KEYS.prefs);
    const rawSession = readRawKey(backend, QUIZ_STORAGE_KEYS.session);
    const rawWrongBook = readRawKey(backend, QUIZ_STORAGE_KEYS.wrongBook);
    const rawHistory = readRawKey(backend, QUIZ_STORAGE_KEYS.history);

    if (!rawPrefs.ok || !rawSession.ok || !rawWrongBook.ok || !rawHistory.ok) {
      storageMode.value = 'memory';
      prefs.value = createDefaultQuizPrefs();
      session.value = null;
      wrongBook.value = createDefaultQuizWrongBook();
      history.value = createDefaultQuizHistory();
      return;
    }

    const parsedPrefs = parseVersionedEnvelope(
      'prefs',
      rawPrefs.value,
      sanitizeQuizPrefs,
      createDefaultQuizPrefs,
    );
    const parsedSession = parseVersionedEnvelope(
      'session',
      rawSession.value,
      sanitizeQuizSession,
      () => null,
    );
    const parsedWrongBook = parseVersionedEnvelope(
      'wrongBook',
      rawWrongBook.value,
      sanitizeQuizWrongBook,
      createDefaultQuizWrongBook,
    );
    const parsedHistory = parseVersionedEnvelope(
      'history',
      rawHistory.value,
      sanitizeQuizHistory,
      createDefaultQuizHistory,
    );

    prefs.value = parsedPrefs.value;
    session.value = parsedSession.value;
    wrongBook.value = parsedWrongBook.value;
    history.value = parsedHistory.value;

    const hasFutureVersion =
      parsedPrefs.isFutureVersion ||
      parsedSession.isFutureVersion ||
      parsedWrongBook.isFutureVersion ||
      parsedHistory.isFutureVersion;

    storageMode.value = hasFutureVersion ? 'readonly' : 'persistent';
  }

  function persistKey<T>(keyName: QuizStorageKeyName, data: T): void {
    if (storageMode.value !== 'persistent') {
      return;
    }
    const backend = getBackend();
    if (!backend) {
      storageMode.value = 'memory';
      return;
    }
    const storageKey = QUIZ_STORAGE_KEYS[keyName];
    const payload = serializeEnvelope(data);
    try {
      backend.setItem(storageKey, payload);
      return;
    } catch (err) {
      if (!isQuotaExceededError(err)) {
        storageMode.value = 'memory';
        return;
      }
    }

    // QuotaExceededError recovery: trim recent session history and retry once.
    const trimmedHistory = trimHistoryForQuota(history.value, QUOTA_TRIM_RECENT_SESSIONS);
    const didTrimHistory = trimmedHistory !== history.value;
    if (!didTrimHistory) {
      storageMode.value = 'memory';
      return;
    }
    history.value = trimmedHistory;
    try {
      if (keyName === 'history') {
        backend.setItem(storageKey, serializeEnvelope(trimmedHistory));
        return;
      }
      backend.setItem(QUIZ_STORAGE_KEYS.history, serializeEnvelope(trimmedHistory));
      backend.setItem(storageKey, payload);
    } catch {
      storageMode.value = 'memory';
    }
  }

  function removePersistedKey(keyName: QuizStorageKeyName): void {
    if (storageMode.value !== 'persistent') {
      return;
    }
    const backend = getBackend();
    if (!backend) {
      storageMode.value = 'memory';
      return;
    }
    try {
      backend.removeItem(QUIZ_STORAGE_KEYS[keyName]);
    } catch {
      storageMode.value = 'memory';
    }
  }

  function updatePrefs(patch: Partial<Pick<QuizPrefsData, 'mode' | 'diff' | 'roundSize'>>): void {
    const next = updateQuizPrefs(prefs.value, patch);
    prefs.value = next;
    persistKey('prefs', next);
  }

  function getDeckCursorForDiff(diff: QuizDiff): DeckCursor | null {
    return getDeckCursor(prefs.value, diff);
  }

  function saveDeckCursor(diff: QuizDiff, cursor: DeckCursor | null): void {
    if (!isQuizDiff(diff)) {
      return;
    }
    const cleanCursor = cursor === null ? null : sanitizeDeckCursor(cursor);
    if (cursor !== null && !cleanCursor) {
      return;
    }
    const next = setDeckCursor(prefs.value, diff, cleanCursor);
    prefs.value = next;
    persistKey('prefs', next);
  }

  function saveSession(nextSession: QuizSessionData | null): void {
    if (nextSession === null) {
      clearSession();
      return;
    }
    const sanitized = sanitizeQuizSession(nextSession);
    if (!sanitized) {
      return;
    }
    session.value = sanitized;
    persistKey('session', sanitized);
  }

  function clearSession(): void {
    session.value = null;
    removePersistedKey('session');
  }

  function recordWrong(snapshot: WrongWordSnapshot): void {
    const next = recordWrongAnswer(wrongBook.value, snapshot, now);
    if (next === wrongBook.value) {
      return;
    }
    wrongBook.value = next;
    persistKey('wrongBook', next);
  }

  function recordCorrect(word: string): void {
    const next = recordCorrectAnswer(wrongBook.value, word, now);
    if (next === wrongBook.value) {
      return;
    }
    wrongBook.value = next;
    persistKey('wrongBook', next);
  }

  function markMastered(word: string): void {
    const next = markWrongWordMastered(wrongBook.value, word, now);
    if (next === wrongBook.value) {
      return;
    }
    wrongBook.value = next;
    persistKey('wrongBook', next);
  }

  function restoreActive(word: string): void {
    const next = restoreWrongWordActive(wrongBook.value, word, now);
    if (next === wrongBook.value) {
      return;
    }
    wrongBook.value = next;
    persistKey('wrongBook', next);
  }

  function deleteWrongWord(word: string): void {
    const next = removeWrongWord(wrongBook.value, word);
    if (next === wrongBook.value) {
      return;
    }
    wrongBook.value = next;
    persistKey('wrongBook', next);
  }

  function completeSession(input: CompleteSessionInput): boolean {
    const next = recordCompletedSession(history.value, input, now);
    if (next === history.value) {
      return false;
    }
    history.value = next;
    persistKey('history', next);
    return true;
  }

  function clearMastered(): void {
    const next = clearMasteredWrongWords(wrongBook.value);
    if (next === wrongBook.value) {
      return;
    }
    wrongBook.value = next;
    persistKey('wrongBook', next);
  }

  function clearHistory(): void {
    history.value = createDefaultQuizHistory();
    removePersistedKey('history');
  }

  function clearAllData(): void {
    prefs.value = createDefaultQuizPrefs();
    session.value = null;
    wrongBook.value = createDefaultQuizWrongBook();
    history.value = createDefaultQuizHistory();
    removePersistedKey('prefs');
    removePersistedKey('session');
    removePersistedKey('wrongBook');
    removePersistedKey('history');
  }

  reload();

  return {
    storageMode: computed(() => storageMode.value),
    prefs: computed(() => prefs.value),
    session: computed(() => session.value),
    wrongBook: computed(() => wrongBook.value),
    history: computed(() => history.value),
    reload,
    updatePrefs,
    getDeckCursor: getDeckCursorForDiff,
    saveDeckCursor,
    saveSession,
    clearSession,
    recordWrong,
    recordCorrect,
    markMastered,
    restoreActive,
    deleteWrongWord,
    completeSession,
    clearMasteredWrongWords: clearMastered,
    clearHistory,
    clearAllData,
  };
}

let sharedQuizStorage: QuizStorageController | null = null;

/** Returns the shared app-wide quiz storage controller, lazily initialized on first use. */
export function useQuizStorage(): QuizStorageController {
  if (!sharedQuizStorage) {
    sharedQuizStorage = createQuizStorage();
  }
  return sharedQuizStorage;
}
