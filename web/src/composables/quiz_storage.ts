/**
 * @fileoverview Local persistence layer and pure domain operations for the
 * vocabulary quiz (`ode-quiz-prefs`, `ode-quiz-session`, `ode-quiz-wrongbook`,
 * `ode-quiz-history`). Handles schema versioning, strict per-field whitelist
 * sanitization, future-version read-only degradation, private-mode memory
 * fallback, and `QuotaExceededError` history trimming.
 */

import {
  computed,
  effectScope,
  getCurrentScope,
  onScopeDispose,
  shallowRef,
  type ComputedRef,
  type EffectScope,
} from 'vue';
import {
  QUESTION_KINDS,
  QUIZ_MODES,
  QUIZ_SOURCES,
  QUIZ_WORD_DIFFS,
  type DeckCursor,
  type QuestionKind,
  type QuizAccuracyBucket,
  type QuizCefrLevel,
  type QuizClearResult,
  type QuizDailyTrendEntry,
  type QuizDeckKey,
  type QuizDiff,
  type QuizExamTag,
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
  type QuizStorageDegradeReason,
  type QuizStorageEnvelope,
  type QuizStorageMode,
  type QuizWordDiff,
  type QuizWrongBookData,
  type WrongBookEntry,
  type WrongBookEntryState,
  type WrongBookStatus,
} from '../quiz_types';
import type {IpaTranscription, WordSense} from '../types';
import {
  isQuizCefrLevel,
  isQuizQuestion,
  isQuizWordDiff,
  isValidQuizHeadword,
  isValidQuizRevision,
  makeQuizDeckKey,
  normalizeQuizDeckKey,
  normalizeQuizExamTag,
  QUIZ_MAX_OFFSET,
  QUIZ_SEED_RE,
} from './quiz_validation';
import {isValidIsoDate} from './today_edition';

export type {QuizClearResult, QuizStorageDegradeReason};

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

const QUIZ_STORAGE_KEY_SET: ReadonlySet<string> = new Set(Object.values(QUIZ_STORAGE_KEYS));

export const MAX_WRONGBOOK_ENTRIES = 500;
export const MAX_WRONGBOOK_SENSES = 3;
export const MASTERED_STREAK_THRESHOLD = 2;
export const MAX_DAILY_TREND_DAYS = 90;
export const MAX_RECENT_SESSIONS = 100;
export const QUOTA_TRIM_RECENT_SESSIONS = 30;

const VALID_MODES: ReadonlySet<string> = new Set<string>(QUIZ_MODES);
const VALID_KINDS: ReadonlySet<string> = new Set<string>(QUESTION_KINDS);
const VALID_SOURCES: ReadonlySet<string> = new Set<string>(QUIZ_SOURCES);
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

function isQuizDiff(value: unknown): value is QuizDiff {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 5;
}

function isQuizRoundSize(value: unknown): value is QuizRoundSize {
  return value === 10 || value === 20 || value === 30;
}

function isWrongBookStatus(value: unknown): value is WrongBookStatus {
  return typeof value === 'string' && VALID_WRONG_STATUSES.has(value);
}

function isValidOffset(value: unknown): value is number {
  return isNonNegativeInt(value) && value <= QUIZ_MAX_OFFSET;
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

/** Returns the inclusive browser-local calendar cutoff (`today - 89 days`) for the 90-day trend. */
function getDailyTrendCutoffDate(now: () => Date): string {
  const today = now();
  const cutoff = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() - (MAX_DAILY_TREND_DAYS - 1),
  );
  return formatLocalIsoDate(cutoff);
}

// --- Default Factories ---

export function createDefaultQuizPrefs(): QuizPrefsData {
  return {
    mode: 'en-zh',
    diff: 0,
    roundSize: 10,
    avoidMastered: true,
    tag: null,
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
        'listen-zh': {answered: 0, correct: 0},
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
    !isValidQuizRevision(raw.revision) ||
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
  const decks: Partial<Record<QuizDeckKey, DeckCursor>> = {};
  if (isRecord(raw.decks)) {
    for (const rawKey of Object.keys(raw.decks)) {
      const normalizedKey = normalizeQuizDeckKey(rawKey);
      if (!normalizedKey) {
        continue;
      }
      const cleanDeck = sanitizeDeckCursor(raw.decks[rawKey]);
      if (!cleanDeck) {
        continue;
      }
      // Prefer canonical key over alias (e.g. '3:ky' over '3:kaoyan') if both appear.
      if (!hasOwn(decks, normalizedKey) || rawKey === normalizedKey) {
        decks[normalizedKey] = cleanDeck;
      }
    }
  }
  return {
    mode: isQuizMode(raw.mode) ? raw.mode : defaults.mode,
    diff: isQuizDiff(raw.diff) ? raw.diff : defaults.diff,
    roundSize: isQuizRoundSize(raw.roundSize) ? raw.roundSize : defaults.roundSize,
    avoidMastered:
      typeof raw.avoidMastered === 'boolean' ? raw.avoidMastered : defaults.avoidMastered,
    tag: normalizeQuizExamTag(raw.tag),
    decks,
  };
}

function cloneSanitizedPrompt(prompt: QuizPrompt): QuizPrompt {
  const ipa = sanitizeIpa(prompt.ipa);
  return {
    id: prompt.id,
    word: prompt.word,
    pos: prompt.pos,
    diff: prompt.diff,
    ...(prompt.cefr ? {cefr: prompt.cefr} : {}),
    ...(prompt.cefr_source ? {cefr_source: prompt.cefr_source} : {}),
    ...(ipa ? {ipa} : {}),
  };
}

function cloneSanitizedOption(option: QuizOption): QuizOption {
  const ipa = sanitizeIpa(option.ipa);
  const senses = sanitizeSenses(option.senses);
  return {
    id: option.id,
    word: option.word,
    label: option.label,
    label_pos: option.label_pos,
    label_sense_index: option.label_sense_index,
    diff: option.diff,
    ...(option.cefr ? {cefr: option.cefr} : {}),
    ...(option.cefr_source ? {cefr_source: option.cefr_source} : {}),
    ...(ipa ? {ipa} : {}),
    senses,
  };
}

function sanitizeSessionQuestion(raw: unknown): QuizSessionQuestion | null {
  if (!isRecord(raw) || !isQuestionKind(raw.kind) || !isQuizQuestion(raw)) {
    return null;
  }
  return {
    prompt: cloneSanitizedPrompt(raw.prompt),
    options: raw.options.map(cloneSanitizedOption),
    answer_id: raw.answer_id,
    kind: raw.kind,
  };
}

function sanitizeSessionAnswer(
  raw: unknown,
  question: QuizSessionQuestion,
): QuizSessionAnswer | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (!isPositiveInt(raw.selectedOptionId) || !isValidTimestamp(raw.answeredAt)) {
    return null;
  }
  const matchesOption = question.options.some((opt) => opt.id === raw.selectedOptionId);
  if (!matchesOption) {
    return null;
  }
  return {
    selectedOptionId: raw.selectedOptionId,
    correct: raw.selectedOptionId === question.answer_id,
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
    !isValidQuizRevision(raw.revision) ||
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
  const seenQuestionWords = new Set<string>();
  for (const item of raw.questions) {
    const cleanQ = sanitizeSessionQuestion(item);
    if (!cleanQ) {
      return null;
    }
    if (seenQuestionWords.has(cleanQ.prompt.word)) {
      return null;
    }
    seenQuestionWords.add(cleanQ.prompt.word);
    questions.push(cleanQ);
  }

  if (raw.answers.length > questions.length) {
    return null;
  }
  const expectedAnswerCount = raw.currentIndex + (raw.revealed ? 1 : 0);
  if (raw.answers.length !== expectedAnswerCount) {
    return null;
  }
  const answers: QuizSessionAnswer[] = [];
  for (let i = 0; i < raw.answers.length; i += 1) {
    const cleanA = sanitizeSessionAnswer(raw.answers[i], questions[i]!);
    if (!cleanA) {
      return null;
    }
    answers.push(cleanA);
  }

  const pendingReviewWords: string[] = [];
  const seenPendingWords = new Set<string>();
  for (const item of raw.pendingReviewWords) {
    if (!isValidQuizHeadword(item)) {
      continue;
    }
    if (seenPendingWords.has(item) || seenQuestionWords.has(item)) {
      return null;
    }
    seenPendingWords.add(item);
    pendingReviewWords.push(item);
  }

  if (questions.length + pendingReviewWords.length > raw.roundSize) {
    return null;
  }

  if (questions.length === 0 && pendingReviewWords.length === 0) {
    return null;
  }

  const datasetVersion = isNonNegativeInt(raw.datasetVersion) ? raw.datasetVersion : undefined;
  const tag = raw.source === 'random' ? normalizeQuizExamTag(raw.tag) : null;

  return {
    sessionId: raw.sessionId,
    source: raw.source,
    mode: raw.mode,
    diff: raw.diff,
    ...(tag !== null ? {tag} : {}),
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
    !isNonNegativeInt(raw.wrongCount) ||
    !isNonNegativeInt(raw.correctStreak) ||
    !isWrongBookStatus(raw.status) ||
    !isValidTimestamp(raw.lastSeenAt) ||
    !isValidTimestamp(raw.updatedAt)
  ) {
    return null;
  }
  if (raw.paused !== undefined && typeof raw.paused !== 'boolean') {
    return null;
  }
  if (raw.answered !== undefined && typeof raw.answered !== 'boolean') {
    return null;
  }
  const paused = raw.paused === true;
  // Reject contradictory answered=false mixtures on entries that carry quiz answers,
  // except streaks above the mastery threshold which can only come from real answers.
  if (
    raw.answered === false &&
    (raw.wrongCount > 0 ||
      (raw.status === 'active' &&
        raw.correctStreak > 0 &&
        raw.correctStreak <= MASTERED_STREAK_THRESHOLD))
  ) {
    return null;
  }
  const hasQuizRecord = hasWrongBookQuizRecord({
    wrongCount: raw.wrongCount,
    correctStreak: raw.correctStreak,
    answered: raw.answered,
  });
  // Paused is only valid for an active-status entry that has real quiz answers.
  if (paused && (raw.status === 'mastered' || !hasQuizRecord)) {
    return null;
  }

  let firstWrongAt: string | undefined;
  let lastWrongAt: string | undefined;
  if (raw.wrongCount === 0) {
    // Reject invalid mixtures where zero misses still carry a miss timestamp.
    if (
      (raw.firstWrongAt !== undefined && raw.firstWrongAt !== null) ||
      (raw.lastWrongAt !== undefined && raw.lastWrongAt !== null)
    ) {
      return null;
    }
  } else {
    if (!isValidTimestamp(raw.firstWrongAt) || !isValidTimestamp(raw.lastWrongAt)) {
      return null;
    }
    firstWrongAt = raw.firstWrongAt;
    lastWrongAt = raw.lastWrongAt;
  }

  const cefr = isQuizCefrLevel(raw.cefr) ? raw.cefr : undefined;
  const ipa = sanitizeIpa(raw.ipa);
  const senses = sanitizeSenses(raw.senses, MAX_WRONGBOOK_SENSES);
  const answered =
    raw.wrongCount === 0
      ? raw.answered === true ||
        (raw.answered === false && raw.correctStreak > MASTERED_STREAK_THRESHOLD)
        ? true
        : raw.answered === false && raw.status === 'mastered'
          ? false
          : undefined
      : undefined;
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
    ...(paused ? {paused: true as const} : {}),
    ...(answered !== undefined ? {answered} : {}),
    ...(firstWrongAt ? {firstWrongAt} : {}),
    ...(lastWrongAt ? {lastWrongAt} : {}),
    lastSeenAt: raw.lastSeenAt,
    updatedAt: raw.updatedAt,
  };
}

/** Reads a wrong-book entry by own property key so prototype names never collide. */
export function getWrongBookEntry(
  book: QuizWrongBookData,
  word: string,
): WrongBookEntry | undefined {
  return hasOwn(book.entries, word) ? book.entries[word] : undefined;
}

/** Returns the logical lifecycle state (`active` | `mastered` | `paused`) of a wrong-book entry. */
export function getWrongBookEntryState(
  entry: Pick<WrongBookEntry, 'status' | 'paused'>,
): WrongBookEntryState {
  if (entry.status === 'mastered') {
    return 'mastered';
  }
  return entry.paused ? 'paused' : 'active';
}

/** True when an entry is actively queued for practice (neither mastered nor paused). */
export function isWrongBookEntryActive(
  entry: Pick<WrongBookEntry, 'status' | 'paused'>,
): boolean {
  return getWrongBookEntryState(entry) === 'active';
}

/** True when an entry has any real quiz answer (missed or answered right at least once). */
export function hasWrongBookQuizRecord(
  entry: Pick<WrongBookEntry, 'wrongCount' | 'correctStreak' | 'answered'>,
): boolean {
  if (entry.wrongCount > 0 || entry.correctStreak > MASTERED_STREAK_THRESHOLD) {
    return true;
  }
  if (entry.answered !== undefined) {
    return entry.answered;
  }
  return entry.correctStreak > 0;
}

function wrongBookEvictionRank(entry: WrongBookEntry): number {
  const state = getWrongBookEntryState(entry);
  if (state === 'mastered') {
    return 0;
  }
  if (state === 'paused') {
    return 1;
  }
  return 2;
}

/**
 * Enforces the wrong-book capacity ceiling (`MAX_WRONGBOOK_ENTRIES`).
 * Evicts oldest `mastered` entries first, then oldest `paused`, then oldest `active` (by `updatedAt`).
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
      const rankDiff = wrongBookEvictionRank(a) - wrongBookEvictionRank(b);
      if (rankDiff !== 0) {
        return rankDiff;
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
  const tag = raw.source === 'random' ? normalizeQuizExamTag(raw.tag) : null;
  return {
    sessionId: raw.sessionId,
    source: raw.source,
    mode: raw.mode,
    diff: raw.diff,
    ...(tag !== null ? {tag} : {}),
    total: raw.total,
    correct: Math.min(raw.correct, raw.total),
    durationMs: raw.durationMs,
    completedAt: raw.completedAt,
    wrongWords,
  };
}

/**
 * Sanitizes quiz history, deduplicating days/sessions, filtering the daily
 * trend to the last 90 browser-local calendar days, and enforcing the 100-round cap.
 */
export function sanitizeQuizHistory(
  raw: unknown,
  now: () => Date = DEFAULT_NOW,
): QuizHistoryData {
  if (!isRecord(raw)) {
    return createDefaultQuizHistory();
  }
  const aggregates = sanitizeAggregates(raw.aggregates);
  const cutoffDate = getDailyTrendCutoffDate(now);

  const trendByDate = new Map<string, QuizDailyTrendEntry>();
  if (Array.isArray(raw.dailyTrend)) {
    for (const item of raw.dailyTrend) {
      const clean = sanitizeDailyTrendEntry(item);
      if (clean && clean.date >= cutoffDate) {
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
  tag?: QuizExamTag;
  durationMs: number;
  completedAt?: string;
  outcomes: readonly CompletedQuestionOutcome[];
  wrongWords: readonly string[];
}

/** Allowed patch fields for `updateQuizPrefs` / `storage.updatePrefs`. */
export type QuizPrefsPatch = Partial<
  Pick<QuizPrefsData, 'mode' | 'diff' | 'roundSize' | 'avoidMastered' | 'tag'>
>;

/** Updates preference fields while preserving all persisted deck cursors. */
export function updateQuizPrefs(prefs: QuizPrefsData, patch: QuizPrefsPatch): QuizPrefsData {
  let nextTag = prefs.tag;
  if (patch.tag === null) {
    nextTag = null;
  } else if (patch.tag !== undefined) {
    const normalized = normalizeQuizExamTag(patch.tag);
    if (normalized !== null) {
      nextTag = normalized;
    }
  }
  return {
    mode: patch.mode !== undefined && isQuizMode(patch.mode) ? patch.mode : prefs.mode,
    diff: patch.diff !== undefined && isQuizDiff(patch.diff) ? patch.diff : prefs.diff,
    roundSize:
      patch.roundSize !== undefined && isQuizRoundSize(patch.roundSize)
        ? patch.roundSize
        : prefs.roundSize,
    avoidMastered:
      typeof patch.avoidMastered === 'boolean' ? patch.avoidMastered : prefs.avoidMastered,
    tag: nextTag,
    decks: {...prefs.decks},
  };
}

/** Reads the persisted deck cursor for a `(diff, tag)` pair, or `null` if none exists. */
export function getDeckCursor(
  prefs: QuizPrefsData,
  diff: QuizDiff,
  tag?: QuizExamTag | null,
): DeckCursor | null {
  const key = makeQuizDeckKey(diff, normalizeQuizExamTag(tag));
  return hasOwn(prefs.decks, key) ? (prefs.decks[key] ?? null) : null;
}

/** Sets or clears a `(diff, tag)` deck cursor inside preferences without disturbing other decks. */
export function setDeckCursor(
  prefs: QuizPrefsData,
  diff: QuizDiff,
  cursor: DeckCursor | null,
  tag?: QuizExamTag | null,
): QuizPrefsData {
  const key = makeQuizDeckKey(diff, normalizeQuizExamTag(tag));
  const nextDecks: Partial<Record<QuizDeckKey, DeckCursor>> = {...prefs.decks};
  if (cursor === null) {
    delete nextDecks[key];
  } else {
    nextDecks[key] = {...cursor};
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

function cloneEntryWithoutPaused(entry: WrongBookEntry): WrongBookEntry {
  if (!entry.paused) {
    return {...entry};
  }
  const copy: WrongBookEntry = {...entry};
  delete copy.paused;
  return copy;
}

/**
 * Manually queues a word for practice from a word card:
 * - Creates a 0-miss active entry with no miss dates if absent.
 * - Re-activates a paused entry while preserving all recorded misses, dates, and streak.
 * - Restores a mastered entry to active (`correctStreak = 0`), preserving prior misses and dates.
 */
export function addWrongBookPracticeWord(
  book: QuizWrongBookData,
  snapshot: WrongWordSnapshot,
  now: () => Date = DEFAULT_NOW,
): QuizWrongBookData {
  if (!isNonEmptyString(snapshot.word)) {
    return book;
  }
  const existing = hasOwn(book.entries, snapshot.word) ? book.entries[snapshot.word] : undefined;
  if (existing) {
    if (isWrongBookEntryActive(existing)) {
      return book;
    }
    return restoreWrongWordActive(book, snapshot.word, now);
  }
  const ts = now().toISOString();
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
    wrongCount: 0,
    correctStreak: 0,
    status: 'active',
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
 * Removes an active word from the practice queue via a word card button:
 * - Deletes the entry outright when it has never been answered in a quiz.
 * - Marks it `paused: true` otherwise so recorded misses, dates, and progress stay intact.
 */
export function removeWrongBookPracticeWord(
  book: QuizWrongBookData,
  word: string,
  now: () => Date = DEFAULT_NOW,
): QuizWrongBookData {
  if (!hasOwn(book.entries, word)) {
    return book;
  }
  const existing = book.entries[word]!;
  if (!isWrongBookEntryActive(existing)) {
    return book;
  }
  if (!hasWrongBookQuizRecord(existing)) {
    return removeWrongWord(book, word);
  }
  const ts = now().toISOString();
  const nextEntries: Record<string, WrongBookEntry> = {};
  for (const key of Object.keys(book.entries)) {
    setOwnProperty(nextEntries, key, book.entries[key]!);
  }
  setOwnProperty(nextEntries, word, {
    ...existing,
    paused: true,
    updatedAt: ts,
  });
  return {entries: nextEntries};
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
  const base = nextStatus === 'mastered' ? cloneEntryWithoutPaused(existing) : {...existing};
  if (existing.wrongCount > 0) {
    delete base.answered;
  }
  setOwnProperty(nextEntries, word, {
    ...base,
    correctStreak: nextStreak,
    status: nextStatus,
    ...(existing.wrongCount === 0 ? {answered: true} : {}),
    lastSeenAt: ts,
    updatedAt: ts,
  });
  return {entries: nextEntries};
}

/**
 * Manually toggles a wrong-book entry between `'active'` and `'mastered'`.
 * Putting a `paused` entry back into `'active'` clears `paused` and preserves its `correctStreak`.
 */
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
  const hadQuizRecord = hasWrongBookQuizRecord(existing);
  const nextStreak =
    status === 'mastered'
      ? Math.max(existing.correctStreak, MASTERED_STREAK_THRESHOLD)
      : existing.status === 'active' && existing.paused
        ? existing.correctStreak
        : 0;

  const nextEntries: Record<string, WrongBookEntry> = {};
  for (const key of Object.keys(book.entries)) {
    setOwnProperty(nextEntries, key, book.entries[key]!);
  }
  const base = cloneEntryWithoutPaused(existing);
  delete base.answered;
  const nextAnswered =
    existing.wrongCount === 0
      ? hadQuizRecord
        ? true
        : status === 'mastered'
          ? false
          : undefined
      : undefined;
  setOwnProperty(nextEntries, word, {
    ...base,
    status,
    correctStreak: nextStreak,
    ...(nextAnswered !== undefined ? {answered: nextAnswered} : {}),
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

/** Removes all `'mastered'` entries while keeping `'active'` and `'paused'` entries intact. */
export function clearMasteredWrongWords(book: QuizWrongBookData): QuizWrongBookData {
  const keys = Object.keys(book.entries);
  const nextEntries: Record<string, WrongBookEntry> = {};
  let keptCount = 0;
  for (const key of keys) {
    const entry = book.entries[key]!;
    if (entry.status !== 'mastered') {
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
    'en-zh': {...(history.aggregates.byKind['en-zh'] ?? {answered: 0, correct: 0})},
    'zh-en': {...(history.aggregates.byKind['zh-en'] ?? {answered: 0, correct: 0})},
    'listen-zh': {...(history.aggregates.byKind['listen-zh'] ?? {answered: 0, correct: 0})},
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

  const cutoffDate = getDailyTrendCutoffDate(now);
  const trendMap = new Map<string, QuizDailyTrendEntry>();
  for (const day of history.dailyTrend) {
    if (day.date >= cutoffDate) {
      trendMap.set(day.date, {...day});
    }
  }
  if (localDate >= cutoffDate) {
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

  const tag = input.source === 'random' ? normalizeQuizExamTag(input.tag) : null;
  const summary: QuizSessionSummary = {
    sessionId: input.sessionId,
    source: input.source,
    mode: input.mode,
    diff: input.diff,
    ...(tag !== null ? {tag} : {}),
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
  /** Attach a `window` `storage` listener so cross-tab changes stay reactive from creation. */
  syncAcrossTabs?: boolean;
}

export interface CompleteSessionResult {
  /** True when the session was newly added to history (false for duplicate `sessionId` or 0 outcomes). */
  recorded: boolean;
  /** True when history durably holds this session in backing storage (written now or already present). */
  persisted: boolean;
}

export type ReloadSessionResult =
  | {status: 'ok'; session: QuizSessionData | null}
  | {status: 'future-version'; session: QuizSessionData | null}
  | {status: 'unavailable'};

export type PeekStoredSessionResult =
  | {status: 'none'}
  | {status: 'ok'; session: QuizSessionData | null}
  | {status: 'future-version'; session: QuizSessionData | null}
  | {status: 'unavailable'};

export interface ClearSessionOptions {
  /**
   * When true, attempt to remove `ode-quiz-session` from backing storage even
   * when degraded to memory mode (for explicit discard/abandon/retry completion
   * after the caller verified backing storage holds the same round).
   */
  removeFromBackend?: boolean;
}

/** Backup payload containing persistent quiz data (`session` excluded). */
export interface QuizBackupPayload {
  prefs: QuizPrefsData;
  wrongBook: QuizWrongBookData;
  history: QuizHistoryData;
}

/** Outcome reported by `importBackup()`. */
export type QuizImportResult = 'ok' | 'readonly' | 'failed' | 'partial';

export interface QuizStorageController {
  readonly storageMode: ComputedRef<QuizStorageMode>;
  readonly storageReason: ComputedRef<QuizStorageDegradeReason>;
  readonly prefs: ComputedRef<QuizPrefsData>;
  readonly session: ComputedRef<QuizSessionData | null>;
  readonly wrongBook: ComputedRef<QuizWrongBookData>;
  readonly history: ComputedRef<QuizHistoryData>;

  /** Re-reads all four keys from backing storage. */
  reload: () => void;
  /** Re-reads only `ode-quiz-session` from backing storage without writing or clearing. */
  reloadSession: () => ReloadSessionResult;
  /** Inspects persisted `ode-quiz-session` without mutating in-memory state or `storageMode`. */
  peekStoredSession: () => PeekStoredSessionResult;
  /** Checks whether a `StorageEvent.storageArea` refers to this store's backing `Storage`. */
  matchesStorageArea: (area: Storage | null) => boolean;
  /** Applies a matching cross-tab `StorageEvent` once; returns true when relevant to this store. */
  syncFromStorageEvent: (event: StorageEvent) => boolean;
  /** Detaches any cross-tab `storage` listener owned by this store. */
  dispose: () => void;

  // Prefs & deck cursors
  updatePrefs: (patch: QuizPrefsPatch) => void;
  getDeckCursor: (diff: QuizDiff, tag?: QuizExamTag | null) => DeckCursor | null;
  saveDeckCursor: (diff: QuizDiff, cursor: DeckCursor | null, tag?: QuizExamTag | null) => void;

  // In-progress session
  saveSession: (nextSession: QuizSessionData | null) => void;
  clearSession: (options?: ClearSessionOptions) => QuizClearResult;

  // Wrong-answer notebook
  addToPractice: (snapshot: WrongWordSnapshot) => void;
  removeFromPractice: (word: string) => void;
  recordWrong: (snapshot: WrongWordSnapshot) => void;
  recordCorrect: (word: string) => void;
  markMastered: (word: string) => void;
  restoreActive: (word: string) => void;
  deleteWrongWord: (word: string) => void;

  // History settlement
  completeSession: (input: CompleteSessionInput) => CompleteSessionResult;

  // Tiered clearing
  clearMasteredWrongWords: () => QuizClearResult;
  clearHistory: () => QuizClearResult;
  clearAllData: () => QuizClearResult;

  // Local backup export & atomic Replace-All import
  exportSnapshot: () => QuizBackupPayload;
  importBackup: (payload: QuizBackupPayload) => QuizImportResult;
}

type BackendResolution =
  | {kind: 'available'; storage: Storage}
  | {kind: 'none'}
  | {kind: 'unavailable'};

function resolveBackingStorage(explicit?: Storage | null): BackendResolution {
  if (explicit !== undefined) {
    return explicit === null ? {kind: 'none'} : {kind: 'available', storage: explicit};
  }
  if (typeof window === 'undefined') {
    return {kind: 'none'};
  }
  try {
    return {kind: 'available', storage: window.localStorage};
  } catch {
    return {kind: 'unavailable'};
  }
}

type FreshKeyRead<T> =
  | {status: 'ok'; value: T}
  | {status: 'future-version'; value: T}
  | {status: 'unavailable'};

type PersistWriteResult<T> =
  | {status: 'ok'; value: T}
  | {status: 'readonly'}
  | {status: 'unavailable'}
  | {status: 'write-failed'};

const ALL_STORAGE_KEYS: readonly QuizStorageKeyName[] = [
  'prefs',
  'session',
  'wrongBook',
  'history',
];

/** Creates an isolated quiz persistence store backed by `localStorage` with graceful degradation. */
export function createQuizStorage(options: CreateQuizStorageOptions = {}): QuizStorageController {
  const now = options.now ?? DEFAULT_NOW;

  const storageMode = shallowRef<QuizStorageMode>('persistent');
  const storageReason = shallowRef<QuizStorageDegradeReason>('none');
  const prefs = shallowRef<QuizPrefsData>(createDefaultQuizPrefs());
  const session = shallowRef<QuizSessionData | null>(null);
  const wrongBook = shallowRef<QuizWrongBookData>(createDefaultQuizWrongBook());
  const history = shallowRef<QuizHistoryData>(createDefaultQuizHistory());

  const sanitizeHistoryNow = (raw: unknown): QuizHistoryData => sanitizeQuizHistory(raw, now);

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

  function readFreshKey<T>(
    backend: Storage,
    keyName: QuizStorageKeyName,
    sanitize: (data: unknown) => T,
    fallback: () => T,
  ): FreshKeyRead<T> {
    const raw = readRawKey(backend, QUIZ_STORAGE_KEYS[keyName]);
    if (!raw.ok) {
      return {status: 'unavailable'};
    }
    const parsed = parseVersionedEnvelope(keyName, raw.value, sanitize, fallback);
    if (parsed.isFutureVersion) {
      return {status: 'future-version', value: parsed.value};
    }
    return {status: 'ok', value: parsed.value};
  }

  function inspectKeyVersion(
    backend: Storage,
    keyName: QuizStorageKeyName,
  ): 'ok' | 'future-version' | 'unavailable' {
    const raw = readRawKey(backend, QUIZ_STORAGE_KEYS[keyName]);
    if (!raw.ok) {
      return 'unavailable';
    }
    if (raw.value === null) {
      return 'ok';
    }
    try {
      const parsed: unknown = JSON.parse(raw.value);
      if (
        isRecord(parsed) &&
        isPositiveInt(parsed.schemaVersion) &&
        parsed.schemaVersion > QUIZ_SCHEMA_VERSION
      ) {
        return 'future-version';
      }
    } catch {
      // Malformed JSON is not a future schema version.
    }
    return 'ok';
  }

  function anyKeyHasFutureVersion(backend: Storage): boolean {
    for (const keyName of ALL_STORAGE_KEYS) {
      if (inspectKeyVersion(backend, keyName) === 'future-version') {
        return true;
      }
    }
    return false;
  }

  function enterReadonly(): void {
    storageMode.value = 'readonly';
    storageReason.value = 'future-version';
  }

  function enterMemory(reason: 'unavailable' | 'write-failed'): void {
    storageMode.value = 'memory';
    storageReason.value = reason;
  }

  function reload(): void {
    const resolved = resolveBackingStorage(options.storage);
    if (resolved.kind !== 'available') {
      enterMemory('unavailable');
      prefs.value = createDefaultQuizPrefs();
      session.value = null;
      wrongBook.value = createDefaultQuizWrongBook();
      history.value = createDefaultQuizHistory();
      return;
    }

    const backend = resolved.storage;
    const freshPrefs = readFreshKey(backend, 'prefs', sanitizeQuizPrefs, createDefaultQuizPrefs);
    const freshSession = readFreshKey(backend, 'session', sanitizeQuizSession, () => null);
    const freshWrongBook = readFreshKey(
      backend,
      'wrongBook',
      sanitizeQuizWrongBook,
      createDefaultQuizWrongBook,
    );
    const freshHistory = readFreshKey(
      backend,
      'history',
      sanitizeHistoryNow,
      createDefaultQuizHistory,
    );

    if (
      freshPrefs.status === 'unavailable' ||
      freshSession.status === 'unavailable' ||
      freshWrongBook.status === 'unavailable' ||
      freshHistory.status === 'unavailable'
    ) {
      enterMemory('unavailable');
      prefs.value = createDefaultQuizPrefs();
      session.value = null;
      wrongBook.value = createDefaultQuizWrongBook();
      history.value = createDefaultQuizHistory();
      return;
    }

    prefs.value = freshPrefs.value;
    session.value = freshSession.value;
    wrongBook.value = freshWrongBook.value;
    history.value = freshHistory.value;

    const hasFutureVersion =
      freshPrefs.status === 'future-version' ||
      freshSession.status === 'future-version' ||
      freshWrongBook.status === 'future-version' ||
      freshHistory.status === 'future-version';

    if (hasFutureVersion) {
      enterReadonly();
    } else {
      storageMode.value = 'persistent';
      storageReason.value = 'none';
    }
  }

  function reloadSession(): ReloadSessionResult {
    const resolved = resolveBackingStorage(options.storage);
    if (resolved.kind === 'none') {
      return {status: 'ok', session: session.value};
    }
    if (resolved.kind === 'unavailable') {
      enterMemory('unavailable');
      return {status: 'unavailable'};
    }
    const fresh = readFreshKey(resolved.storage, 'session', sanitizeQuizSession, () => null);
    if (fresh.status === 'unavailable') {
      enterMemory('unavailable');
      return {status: 'unavailable'};
    }
    session.value = fresh.value;
    if (fresh.status === 'future-version') {
      enterReadonly();
      return {status: 'future-version', session: fresh.value};
    }
    return {status: 'ok', session: fresh.value};
  }

  function peekStoredSession(): PeekStoredSessionResult {
    const resolved = resolveBackingStorage(options.storage);
    if (resolved.kind === 'none') {
      return {status: 'none'};
    }
    if (resolved.kind === 'unavailable') {
      return {status: 'unavailable'};
    }
    const fresh = readFreshKey(resolved.storage, 'session', sanitizeQuizSession, () => null);
    if (fresh.status === 'unavailable') {
      return {status: 'unavailable'};
    }
    if (fresh.status === 'future-version') {
      return {status: 'future-version', session: fresh.value};
    }
    return {status: 'ok', session: fresh.value};
  }

  function matchesStorageArea(area: Storage | null): boolean {
    if (area === null) {
      return true;
    }
    const resolved = resolveBackingStorage(options.storage);
    return resolved.kind === 'available' && resolved.storage === area;
  }

  let lastSyncedEvent: StorageEvent | null = null;
  let lastSyncedMatched = false;

  function syncFromStorageEvent(event: StorageEvent): boolean {
    // Deduplicate when both this store and a session engine observe the same StorageEvent.
    if (event === lastSyncedEvent) {
      return lastSyncedMatched;
    }
    lastSyncedEvent = event;
    if (event.key !== null && !QUIZ_STORAGE_KEY_SET.has(event.key)) {
      lastSyncedMatched = false;
      return false;
    }
    if (event.storageArea !== null && !matchesStorageArea(event.storageArea)) {
      lastSyncedMatched = false;
      return false;
    }
    if (storageMode.value !== 'persistent') {
      // Preserve unsaved in-memory state and degraded warning when another tab updates storage.
      lastSyncedMatched = false;
      return false;
    }
    if (event.key === QUIZ_STORAGE_KEYS.session) {
      reloadSession();
    } else {
      reload();
    }
    lastSyncedMatched = true;
    return true;
  }

  let storageListenerAttached = false;
  function handleWindowStorageEvent(event: StorageEvent): void {
    syncFromStorageEvent(event);
  }

  function dispose(): void {
    if (
      storageListenerAttached &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('storage', handleWindowStorageEvent);
      storageListenerAttached = false;
    }
  }

  function writeKeyWithQuotaRecovery<T>(
    backend: Storage,
    keyName: QuizStorageKeyName,
    data: T,
  ): PersistWriteResult<T> {
    const storageKey = QUIZ_STORAGE_KEYS[keyName];
    const payload = serializeEnvelope(data);
    try {
      backend.setItem(storageKey, payload);
      return {status: 'ok', value: data};
    } catch (err) {
      if (!isQuotaExceededError(err)) {
        return {status: 'write-failed'};
      }
    }

    // QuotaExceededError recovery: re-read target/history from backend, trim
    // recent sessions when possible, and retry the write once even if nothing was trimmed.
    if (keyName === 'history') {
      const versionCheck = inspectKeyVersion(backend, 'history');
      if (versionCheck === 'future-version') {
        return {status: 'readonly'};
      }
      if (versionCheck === 'unavailable') {
        return {status: 'unavailable'};
      }
      const trimmed = trimHistoryForQuota(
        data as unknown as QuizHistoryData,
        QUOTA_TRIM_RECENT_SESSIONS,
      );
      try {
        backend.setItem(storageKey, serializeEnvelope(trimmed));
        return {status: 'ok', value: trimmed as unknown as T};
      } catch {
        return {status: 'write-failed'};
      }
    }

    const freshHistory = readFreshKey(
      backend,
      'history',
      sanitizeHistoryNow,
      createDefaultQuizHistory,
    );
    if (freshHistory.status === 'future-version') {
      return {status: 'readonly'};
    }
    if (freshHistory.status === 'unavailable') {
      return {status: 'unavailable'};
    }

    const targetVersion = inspectKeyVersion(backend, keyName);
    if (targetVersion === 'future-version') {
      return {status: 'readonly'};
    }
    if (targetVersion === 'unavailable') {
      return {status: 'unavailable'};
    }

    const trimmedHistory = trimHistoryForQuota(freshHistory.value, QUOTA_TRIM_RECENT_SESSIONS);
    const didTrimHistory = trimmedHistory !== freshHistory.value;
    try {
      if (didTrimHistory) {
        backend.setItem(QUIZ_STORAGE_KEYS.history, serializeEnvelope(trimmedHistory));
        history.value = trimmedHistory;
      }
      backend.setItem(storageKey, payload);
      return {status: 'ok', value: data};
    } catch {
      return {status: 'write-failed'};
    }
  }

  /**
   * Executes a read-modify-write cycle for `prefs`, `wrongBook`, or `history`
   * so concurrent tabs do not drop each other's updates or overwrite newer schemas.
   */
  function mutatePersistedKey<T>(
    keyName: Exclude<QuizStorageKeyName, 'session'>,
    stateRef: {value: T},
    sanitize: (data: unknown) => T,
    fallback: () => T,
    mutate: (current: T) => T,
  ): {changed: boolean; persisted: boolean} {
    if (storageMode.value !== 'persistent') {
      const prev = stateRef.value;
      const next = mutate(prev);
      if (next === prev) {
        return {changed: false, persisted: false};
      }
      stateRef.value = next;
      return {changed: true, persisted: false};
    }

    const resolved = resolveBackingStorage(options.storage);
    if (resolved.kind !== 'available') {
      enterMemory('unavailable');
      const prev = stateRef.value;
      const next = mutate(prev);
      if (next !== prev) {
        stateRef.value = next;
      }
      return {changed: next !== prev, persisted: false};
    }

    const fresh = readFreshKey(resolved.storage, keyName, sanitize, fallback);
    if (fresh.status === 'unavailable') {
      enterMemory('unavailable');
      const prev = stateRef.value;
      const next = mutate(prev);
      if (next !== prev) {
        stateRef.value = next;
      }
      return {changed: next !== prev, persisted: false};
    }
    if (fresh.status === 'future-version') {
      enterReadonly();
      const next = mutate(fresh.value);
      stateRef.value = next;
      return {changed: next !== fresh.value, persisted: false};
    }

    const next = mutate(fresh.value);
    if (next === fresh.value) {
      stateRef.value = fresh.value;
      return {changed: false, persisted: true};
    }

    const writeResult = writeKeyWithQuotaRecovery(resolved.storage, keyName, next);
    if (writeResult.status === 'ok') {
      stateRef.value = writeResult.value;
      return {changed: true, persisted: true};
    }
    if (writeResult.status === 'readonly') {
      enterReadonly();
      stateRef.value = next;
      return {changed: true, persisted: false};
    }
    enterMemory(writeResult.status === 'unavailable' ? 'unavailable' : 'write-failed');
    stateRef.value = next;
    return {changed: true, persisted: false};
  }

  function removeKeysFromBackend(
    keyNames: readonly QuizStorageKeyName[],
    allowFutureVersion: boolean,
  ): QuizClearResult {
    const resolved = resolveBackingStorage(options.storage);
    if (resolved.kind === 'none') {
      return 'ok';
    }
    if (resolved.kind === 'unavailable') {
      enterMemory('unavailable');
      return 'failed';
    }

    const backend = resolved.storage;
    let succeeded = 0;
    let failed = 0;
    let failedFutureKey = false;

    for (const keyName of keyNames) {
      const versionCheck = inspectKeyVersion(backend, keyName);
      if (!allowFutureVersion) {
        if (versionCheck === 'future-version') {
          enterReadonly();
          failed += 1;
          continue;
        }
        if (storageMode.value === 'readonly') {
          failed += 1;
          continue;
        }
      }
      try {
        backend.removeItem(QUIZ_STORAGE_KEYS[keyName]);
        succeeded += 1;
      } catch {
        failed += 1;
        if (versionCheck === 'future-version') {
          failedFutureKey = true;
        }
      }
    }

    if (failed === 0) {
      if (
        allowFutureVersion &&
        keyNames.length === ALL_STORAGE_KEYS.length &&
        storageMode.value === 'readonly' &&
        !anyKeyHasFutureVersion(backend)
      ) {
        storageMode.value = 'persistent';
        storageReason.value = 'none';
      } else if (
        allowFutureVersion &&
        keyNames.length === ALL_STORAGE_KEYS.length &&
        storageMode.value === 'memory' &&
        storageReason.value === 'write-failed'
      ) {
        storageMode.value = 'persistent';
        storageReason.value = 'none';
      }
      return 'ok';
    }

    if (failedFutureKey) {
      enterReadonly();
    } else if (storageMode.value === 'persistent') {
      enterMemory('write-failed');
    }
    return succeeded === 0 ? 'failed' : 'partial';
  }

  function mutatePrefs(mutate: (current: QuizPrefsData) => QuizPrefsData): void {
    mutatePersistedKey('prefs', prefs, sanitizeQuizPrefs, createDefaultQuizPrefs, mutate);
  }

  function mutateWrongBook(mutate: (current: QuizWrongBookData) => QuizWrongBookData): void {
    mutatePersistedKey(
      'wrongBook',
      wrongBook,
      sanitizeQuizWrongBook,
      createDefaultQuizWrongBook,
      mutate,
    );
  }

  function updatePrefs(patch: QuizPrefsPatch): void {
    mutatePrefs((current) => updateQuizPrefs(current, patch));
  }

  function getDeckCursorForKey(diff: QuizDiff, tag?: QuizExamTag | null): DeckCursor | null {
    return getDeckCursor(prefs.value, diff, tag);
  }

  function saveDeckCursor(
    diff: QuizDiff,
    cursor: DeckCursor | null,
    tag?: QuizExamTag | null,
  ): void {
    if (!isQuizDiff(diff)) {
      return;
    }
    const cleanCursor = cursor === null ? null : sanitizeDeckCursor(cursor);
    if (cursor !== null && !cleanCursor) {
      return;
    }
    mutatePrefs((current) => setDeckCursor(current, diff, cleanCursor, tag));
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
    if (storageMode.value !== 'persistent') {
      session.value = sanitized;
      return;
    }
    const resolved = resolveBackingStorage(options.storage);
    if (resolved.kind !== 'available') {
      enterMemory('unavailable');
      session.value = sanitized;
      return;
    }
    const versionCheck = inspectKeyVersion(resolved.storage, 'session');
    if (versionCheck === 'unavailable') {
      enterMemory('unavailable');
      session.value = sanitized;
      return;
    }
    if (versionCheck === 'future-version') {
      enterReadonly();
      session.value = sanitized;
      return;
    }
    const writeResult = writeKeyWithQuotaRecovery(resolved.storage, 'session', sanitized);
    session.value = sanitized;
    if (writeResult.status === 'readonly') {
      enterReadonly();
    } else if (writeResult.status === 'unavailable') {
      enterMemory('unavailable');
    } else if (writeResult.status === 'write-failed') {
      enterMemory('write-failed');
    }
  }

  function clearSession(clearOptions?: ClearSessionOptions): QuizClearResult {
    if (clearOptions?.removeFromBackend) {
      const result = removeKeysFromBackend(['session'], false);
      if (result === 'ok') {
        session.value = null;
      }
      return result;
    }
    if (storageMode.value !== 'persistent') {
      // Never delete a persisted session (such as an unsettled recovery copy or another
      // tab's round) from localStorage on automatic clear once degraded.
      session.value = null;
      return resolveBackingStorage(options.storage).kind === 'none' ? 'ok' : 'failed';
    }
    const result = removeKeysFromBackend(['session'], false);
    if (result === 'ok') {
      session.value = null;
    }
    return result;
  }

  function addToPractice(snapshot: WrongWordSnapshot): void {
    mutateWrongBook((current) => addWrongBookPracticeWord(current, snapshot, now));
  }

  function removeFromPractice(word: string): void {
    mutateWrongBook((current) => removeWrongBookPracticeWord(current, word, now));
  }

  function recordWrong(snapshot: WrongWordSnapshot): void {
    mutateWrongBook((current) => recordWrongAnswer(current, snapshot, now));
  }

  function recordCorrect(word: string): void {
    mutateWrongBook((current) => recordCorrectAnswer(current, word, now));
  }

  function markMastered(word: string): void {
    mutateWrongBook((current) => markWrongWordMastered(current, word, now));
  }

  function restoreActive(word: string): void {
    mutateWrongBook((current) => restoreWrongWordActive(current, word, now));
  }

  function deleteWrongWord(word: string): void {
    mutateWrongBook((current) => removeWrongWord(current, word));
  }

  function completeSession(input: CompleteSessionInput): CompleteSessionResult {
    if (input.outcomes.length === 0) {
      return {recorded: false, persisted: false};
    }
    const result = mutatePersistedKey(
      'history',
      history,
      sanitizeHistoryNow,
      createDefaultQuizHistory,
      (current) => recordCompletedSession(current, input, now),
    );
    return {
      recorded: result.changed,
      persisted: result.persisted,
    };
  }

  function clearMastered(): QuizClearResult {
    if (storageMode.value !== 'persistent') {
      // Work on the newer in-memory state rather than re-reading stale backing storage.
      const next = clearMasteredWrongWords(wrongBook.value);
      if (next !== wrongBook.value) {
        wrongBook.value = next;
      }
      return resolveBackingStorage(options.storage).kind === 'none' ? 'ok' : 'failed';
    }

    const resolved = resolveBackingStorage(options.storage);
    if (resolved.kind === 'none') {
      const next = clearMasteredWrongWords(wrongBook.value);
      if (next !== wrongBook.value) {
        wrongBook.value = next;
      }
      return 'ok';
    }
    if (resolved.kind === 'unavailable') {
      enterMemory('unavailable');
      const next = clearMasteredWrongWords(wrongBook.value);
      if (next !== wrongBook.value) {
        wrongBook.value = next;
      }
      return 'failed';
    }

    const fresh = readFreshKey(
      resolved.storage,
      'wrongBook',
      sanitizeQuizWrongBook,
      createDefaultQuizWrongBook,
    );
    if (fresh.status === 'unavailable') {
      enterMemory('unavailable');
      const next = clearMasteredWrongWords(wrongBook.value);
      if (next !== wrongBook.value) {
        wrongBook.value = next;
      }
      return 'failed';
    }
    if (fresh.status === 'future-version') {
      enterReadonly();
      wrongBook.value = clearMasteredWrongWords(fresh.value);
      return 'failed';
    }

    const next = clearMasteredWrongWords(fresh.value);
    if (next === fresh.value) {
      wrongBook.value = fresh.value;
      return 'ok';
    }

    // If all entries were mastered, remove the key outright (works even at full quota).
    if (Object.keys(next.entries).length === 0) {
      wrongBook.value = next;
      return removeKeysFromBackend(['wrongBook'], false);
    }

    const writeResult = writeKeyWithQuotaRecovery(resolved.storage, 'wrongBook', next);
    if (writeResult.status === 'ok') {
      wrongBook.value = writeResult.value;
      return 'ok';
    }
    wrongBook.value = next;
    if (writeResult.status === 'readonly') {
      enterReadonly();
    } else {
      enterMemory(writeResult.status === 'unavailable' ? 'unavailable' : 'write-failed');
    }
    return 'failed';
  }

  function clearHistory(): QuizClearResult {
    history.value = createDefaultQuizHistory();
    if (storageMode.value !== 'persistent') {
      // Degraded tabs ignore cross-tab updates and may hold unsaved in-memory data;
      // clear only the visible in-memory history without deleting unseen stored rounds
      // or flipping back to persistent with stale keys.
      return resolveBackingStorage(options.storage).kind === 'none' ? 'ok' : 'failed';
    }
    return removeKeysFromBackend(['history'], false);
  }

  function clearAllData(): QuizClearResult {
    prefs.value = createDefaultQuizPrefs();
    session.value = null;
    wrongBook.value = createDefaultQuizWrongBook();
    history.value = createDefaultQuizHistory();
    return removeKeysFromBackend(ALL_STORAGE_KEYS, true);
  }

  function exportSnapshot(): QuizBackupPayload {
    if (storageMode.value === 'persistent') {
      const resolved = resolveBackingStorage(options.storage);
      if (resolved.kind === 'available') {
        const backend = resolved.storage;
        const freshPrefs = readFreshKey(backend, 'prefs', sanitizeQuizPrefs, createDefaultQuizPrefs);
        const freshWrongBook = readFreshKey(
          backend,
          'wrongBook',
          sanitizeQuizWrongBook,
          createDefaultQuizWrongBook,
        );
        const freshHistory = readFreshKey(
          backend,
          'history',
          sanitizeHistoryNow,
          createDefaultQuizHistory,
        );
        if (
          freshPrefs.status !== 'unavailable' &&
          freshWrongBook.status !== 'unavailable' &&
          freshHistory.status !== 'unavailable'
        ) {
          return {
            prefs: freshPrefs.value,
            wrongBook: freshWrongBook.value,
            history: freshHistory.value,
          };
        }
      }
    }
    return {
      prefs: sanitizeQuizPrefs(prefs.value),
      wrongBook: sanitizeQuizWrongBook(wrongBook.value),
      history: sanitizeHistoryNow(history.value),
    };
  }

  function importBackup(payload: QuizBackupPayload): QuizImportResult {
    const cleanPrefs = sanitizeQuizPrefs(payload.prefs);
    const cleanWrongBook = sanitizeQuizWrongBook(payload.wrongBook);
    const cleanHistory = sanitizeHistoryNow(payload.history);

    const resolved = resolveBackingStorage(options.storage);
    if (resolved.kind === 'none') {
      prefs.value = cleanPrefs;
      wrongBook.value = cleanWrongBook;
      history.value = cleanHistory;
      session.value = null;
      return 'ok';
    }
    if (resolved.kind === 'unavailable') {
      return 'failed';
    }

    const backend = resolved.storage;
    const snapshot: Record<QuizStorageKeyName, string | null> = {
      prefs: null,
      session: null,
      wrongBook: null,
      history: null,
    };
    for (const keyName of ALL_STORAGE_KEYS) {
      const raw = readRawKey(backend, QUIZ_STORAGE_KEYS[keyName]);
      if (!raw.ok) {
        return 'failed';
      }
      snapshot[keyName] = raw.value;
    }

    if (anyKeyHasFutureVersion(backend)) {
      enterReadonly();
      return 'readonly';
    }

    const writes: ReadonlyArray<{keyName: 'wrongBook' | 'history' | 'prefs'; raw: string}> = [
      {keyName: 'wrongBook', raw: serializeEnvelope(cleanWrongBook)},
      {keyName: 'history', raw: serializeEnvelope(cleanHistory)},
      {keyName: 'prefs', raw: serializeEnvelope(cleanPrefs)},
    ];
    const touchedKeys: QuizStorageKeyName[] = [];

    try {
      for (const item of writes) {
        backend.setItem(QUIZ_STORAGE_KEYS[item.keyName], item.raw);
        touchedKeys.push(item.keyName);
      }
      backend.removeItem(QUIZ_STORAGE_KEYS.session);
      touchedKeys.push('session');
    } catch {
      // Roll back every modified key in reverse order so storage remains unchanged.
      let rollbackFailed = false;
      for (let i = touchedKeys.length - 1; i >= 0; i -= 1) {
        const keyName = touchedKeys[i]!;
        const prev = snapshot[keyName];
        try {
          if (prev === null) {
            backend.removeItem(QUIZ_STORAGE_KEYS[keyName]);
          } else {
            backend.setItem(QUIZ_STORAGE_KEYS[keyName], prev);
          }
        } catch {
          rollbackFailed = true;
        }
      }
      if (rollbackFailed) {
        reload();
        return 'partial';
      }
      return 'failed';
    }

    storageMode.value = 'persistent';
    storageReason.value = 'none';
    prefs.value = cleanPrefs;
    wrongBook.value = cleanWrongBook;
    history.value = cleanHistory;
    session.value = null;
    return 'ok';
  }

  reload();

  if (
    options.syncAcrossTabs &&
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function'
  ) {
    window.addEventListener('storage', handleWindowStorageEvent);
    storageListenerAttached = true;
    if (getCurrentScope()) {
      onScopeDispose(dispose);
    }
  }

  return {
    storageMode: computed(() => storageMode.value),
    storageReason: computed(() => storageReason.value),
    prefs: computed(() => prefs.value),
    session: computed(() => session.value),
    wrongBook: computed(() => wrongBook.value),
    history: computed(() => history.value),
    reload,
    reloadSession,
    peekStoredSession,
    matchesStorageArea,
    syncFromStorageEvent,
    dispose,
    updatePrefs,
    getDeckCursor: getDeckCursorForKey,
    saveDeckCursor,
    saveSession,
    clearSession,
    addToPractice,
    removeFromPractice,
    recordWrong,
    recordCorrect,
    markMastered,
    restoreActive,
    deleteWrongWord,
    completeSession,
    clearMasteredWrongWords: clearMastered,
    clearHistory,
    clearAllData,
    exportSnapshot,
    importBackup,
  };
}

let sharedQuizStorageScope: EffectScope | null = null;
let sharedQuizStorage: QuizStorageController | null = null;

/**
 * Returns the shared app-wide quiz storage controller, lazily initialized inside
 * a detached scope with cross-tab `storage` syncing enabled from creation.
 */
export function useQuizStorage(): QuizStorageController {
  if (!sharedQuizStorage) {
    sharedQuizStorageScope = effectScope(true);
    sharedQuizStorage = sharedQuizStorageScope.run(() =>
      createQuizStorage({syncAcrossTabs: true}),
    )!;
  }
  return sharedQuizStorage;
}

/** Disposes and clears the shared quiz storage singleton (for test isolation). */
export function resetSharedQuizStorage(): void {
  sharedQuizStorage?.dispose();
  sharedQuizStorageScope?.stop();
  sharedQuizStorage = null;
  sharedQuizStorageScope = null;
}
