/**
 * @fileoverview Vocabulary quiz session engine (`useQuizSession` /
 * `createQuizSession`). Orchestrates random deck paging, wrong-book review
 * batches, client-side retry rounds, background prefetching, wrong-book
 * updates, history settlement, resume/abandon, and error recovery without
 * direct browser dependencies.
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
import type {
  DeckCursor,
  QuestionKind,
  QuizExamTag,
  QuizMode,
  QuizOption,
  QuizQuestion,
  QuizRandomData,
  QuizReviewData,
  QuizRoundSize,
  QuizSessionAnswer,
  QuizSessionData,
  QuizSessionDeck,
  QuizSessionQuestion,
  QuizSessionSummary,
  QuizUnavailable,
} from '../quiz_types';
import {
  buildQuizReviewBatches,
  createQuizRequestRunner,
  fetchQuizPage,
  fetchQuizReview,
  generateQuizSeed,
  QUIZ_MAX_COUNT,
  sanitizeReviewWords,
  type QuizApiResult,
  type QuizPageRequest,
  type QuizRequestRunner,
  type QuizReviewRequest,
} from './quiz_api';
import {
  MAX_WRONGBOOK_SENSES,
  QUIZ_STORAGE_KEYS,
  useQuizStorage,
  type CompletedQuestionOutcome,
  type QuizStorageController,
  type WrongWordSnapshot,
} from './quiz_storage';
import {keyedMessage, rawMessage, type UiMessage} from './ui_message';

/** Trigger background prefetch once remaining fetched-but-unanswered questions hit this count. */
export const QUIZ_PREFETCH_THRESHOLD = 3;

/** Maximum consecutive empty pages fetched in a random round before capping as a short round. */
export const QUIZ_MAX_CONSECUTIVE_EMPTY_PAGES = 20;

/** Lifecycle phase of the quiz session engine. */
export type QuizSessionPhase =
  | 'idle'
  | 'loading'
  | 'answering'
  | 'revealed'
  | 'summary'
  | 'error';

/** Stable notice codes surfaced for F6/F7 localization. */
export type QuizSessionNotice =
  | {code: 'deck-exhausted'; tag?: QuizExamTag; candidateTotal?: number; smallPool?: boolean}
  | {code: 'empty-tag-pool'; tag: QuizExamTag}
  | {code: 'insufficient-pool'; tag?: QuizExamTag; candidateTotal: number}
  | {code: 'revision-changed'}
  | {code: 'revision-changed-mid-round'}
  | {code: 'session-changed-externally'}
  | {code: 'empty-pages-limit'}
  | {code: 'mastered-skipped-short-round'}
  | {code: 'review-unavailable'; items: readonly QuizUnavailable[]};

/** Stable error codes surfaced for F6/F7 localization. */
export type QuizSessionErrorCode =
  | 'not-ready'
  | 'rate-limited'
  | 'network'
  | 'invalid-response'
  | 'http-error'
  | 'request-error';

/** Structured error state kept while `phase === 'error'`. */
export interface QuizSessionError {
  code: QuizSessionErrorCode;
  status?: number;
  detail?: string;
  retryAfter?: string | null;
  retryAfterSeconds?: number | null;
  message?: UiMessage;
}

/** Progress counters for the active or just-finished round. */
export interface QuizSessionProgress {
  /** Zero-based index of the current question (`0` when idle). */
  index: number;
  /** Number of questions answered so far. */
  answered: number;
  /** Number of questions currently loaded in the session. */
  loaded: number;
  /** Target total for the round (or finalized total once the round can no longer grow). */
  total: number;
  /** Number of correct answers recorded so far. */
  correct: number;
}

export type FetchQuizPageFn = (
  params: QuizPageRequest,
  signal?: AbortSignal,
) => Promise<QuizApiResult<QuizRandomData>>;

export type FetchQuizReviewFn = (
  params: QuizReviewRequest,
  signal?: AbortSignal,
) => Promise<QuizApiResult<QuizReviewData>>;

export interface CreateQuizSessionOptions {
  /** Quiz persistence controller (defaults to `useQuizStorage()`). */
  storage?: QuizStorageController;
  /** Random-mode page fetcher (defaults to `fetchQuizPage`). */
  fetchPage?: FetchQuizPageFn;
  /** Review-mode batch fetcher (defaults to `fetchQuizReview`). */
  fetchReview?: FetchQuizReviewFn;
  /** Optional request runner for abort/sequence coordination (defaults to `createQuizRequestRunner()`). */
  runner?: QuizRequestRunner;
  /** Clock returning current `Date` (defaults to `() => new Date()`). */
  now?: () => Date;
  /** Uniform random source in `[0, 1)` for mixed directions and retry option shuffles (defaults to `Math.random`). */
  random?: () => number;
  /** Optional 32-hex seed generator (defaults to `generateQuizSeed`). */
  generateSeed?: () => string;
  /** Optional session ID generator (defaults to `generateQuizSeed`). */
  generateSessionId?: () => string;
}

export interface QuizSessionController {
  readonly phase: ComputedRef<QuizSessionPhase>;
  readonly session: ComputedRef<QuizSessionData | null>;
  readonly resumableSession: ComputedRef<QuizSessionData | null>;
  readonly hasResumableSession: ComputedRef<boolean>;
  readonly currentQuestion: ComputedRef<QuizSessionQuestion | null>;
  readonly currentDirection: ComputedRef<QuestionKind | null>;
  readonly currentAnswer: ComputedRef<QuizSessionAnswer | null>;
  readonly progress: ComputedRef<QuizSessionProgress>;
  readonly notice: ComputedRef<QuizSessionNotice | null>;
  readonly error: ComputedRef<QuizSessionError | null>;
  readonly lastSummary: ComputedRef<QuizSessionSummary | null>;
  readonly lastWrongQuestions: ComputedRef<readonly QuizSessionQuestion[]>;
  readonly canRetryWrong: ComputedRef<boolean>;
  readonly isEmptyPoolExhausted: ComputedRef<boolean>;
  readonly isPrefetching: ComputedRef<boolean>;

  startRandomRound: () => Promise<void>;
  startReviewRound: (words: readonly string[]) => Promise<void>;
  startRetryRound: () => boolean;
  answer: (optionId: number) => boolean;
  next: () => Promise<void>;
  retry: () => Promise<void>;
  /** Abandons the active round owned by this tab; returns false if storage held a newer/different unfinished round. */
  abandon: () => boolean;
  /** Discards a saved resumable session only if backing storage still matches that exact snapshot. */
  discardResumable: (expected?: QuizSessionData | null) => boolean;
  /** Fully resets all in-memory session, summary, retry, notice, and error state without touching storage. */
  reset: () => void;
  resume: () => Promise<void>;
  dispose: () => void;
}

interface RandomDeckProgress {
  seed: string;
  revision?: string;
  nextOffset: number | null;
  candidateTotal?: number;
}

const DEFAULT_NOW = (): Date => new Date();

function isAbortLikeError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as {name?: unknown}).name === 'AbortError'
  );
}

function resolveQuestionKind(mode: QuizMode, random: () => number): QuestionKind {
  if (mode === 'en-zh' || mode === 'zh-en' || mode === 'listen-zh') {
    return mode;
  }
  // Mixed stays EN->ZH + ZH->EN only; listening is strictly opt-in.
  return random() < 0.5 ? 'en-zh' : 'zh-en';
}

function shuffleOptions(options: readonly QuizOption[], random: () => number): QuizOption[] {
  const copy = options.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const raw = random();
    const clamped = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), 0.9999999999999999) : 0;
    const j = Math.floor(clamped * (i + 1));
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

function buildWrongWordSnapshot(
  question: QuizSessionQuestion,
  datasetVersion: number,
): WrongWordSnapshot {
  const answerOption = question.options.find((opt) => opt.id === question.answer_id);
  const {prompt} = question;
  return {
    word: prompt.word,
    id: prompt.id,
    datasetVersion,
    diff: prompt.diff,
    ...(prompt.cefr ? {cefr: prompt.cefr} : {}),
    ...(prompt.ipa ? {ipa: prompt.ipa} : {}),
    senses: (answerOption?.senses ?? []).slice(0, MAX_WRONGBOOK_SENSES),
  };
}

function cloneSession(source: QuizSessionData): QuizSessionData {
  return {
    ...source,
    deck: source.deck ? {...source.deck} : null,
    questions: source.questions.map((q) => ({
      ...q,
      prompt: {...q.prompt, ...(q.prompt.ipa ? {ipa: {...q.prompt.ipa}} : {})},
      options: q.options.map((opt) => ({
        ...opt,
        ...(opt.ipa ? {ipa: {...opt.ipa}} : {}),
        senses: opt.senses.map((s) => ({...s})),
      })),
    })),
    answers: source.answers.map((a) => ({...a})),
    pendingReviewWords: [...source.pendingReviewWords],
  };
}

function mapApiFailureToError<T>(
  result: Exclude<QuizApiResult<T>, {kind: 'ok'} | {kind: 'aborted'}>,
): QuizSessionError {
  if (result.kind === 'not-ready') {
    return {
      code: 'not-ready',
      ...(result.detail ? {detail: result.detail} : {}),
    };
  }
  if (result.kind === 'rate-limited') {
    return {
      code: 'rate-limited',
      retryAfter: result.retryAfter,
      retryAfterSeconds: result.retryAfterSeconds,
      ...(result.detail ? {detail: result.detail} : {}),
    };
  }
  if (result.kind === 'revision-changed') {
    return {
      code: 'http-error',
      status: 409,
      ...(result.detail ? {detail: result.detail} : {}),
    };
  }
  if ('key' in result.message && result.message.key === 'quiz.error.network') {
    return {
      code: 'network',
      message: result.message,
    };
  }
  if ('key' in result.message && result.message.key === 'quiz.error.invalidResponse') {
    return {
      code: 'invalid-response',
      ...(result.status !== undefined ? {status: result.status} : {}),
      message: result.message,
    };
  }
  if (result.status !== undefined) {
    return {
      code: 'http-error',
      status: result.status,
      ...('text' in result.message ? {detail: result.message.text} : {}),
      message: result.message,
    };
  }
  return {
    code: 'request-error',
    ...('text' in result.message ? {detail: result.message.text} : {}),
    message: result.message,
  };
}

/** Creates an isolated quiz session engine backed by the injected storage, API, clock, and RNG. */
export function createQuizSession(options: CreateQuizSessionOptions = {}): QuizSessionController {
  const storage = options.storage ?? useQuizStorage();
  const runner = options.runner ?? createQuizRequestRunner();
  const customFetchPage = options.fetchPage;
  const customFetchReview = options.fetchReview;
  const now = options.now ?? DEFAULT_NOW;
  const random = options.random ?? Math.random;
  const generateSeed = options.generateSeed ?? generateQuizSeed;
  const generateSessionId = options.generateSessionId ?? generateQuizSeed;

  const phaseState = shallowRef<QuizSessionPhase>('idle');
  const activeSession = shallowRef<QuizSessionData | null>(null);
  const noticeState = shallowRef<QuizSessionNotice | null>(null);
  const errorState = shallowRef<QuizSessionError | null>(null);
  const lastSummaryState = shallowRef<QuizSessionSummary | null>(null);
  const lastWrongQuestionsState = shallowRef<QuizSessionQuestion[]>([]);
  const isPrefetchingState = shallowRef<boolean>(false);

  let sessionEpoch = 0;
  let randomDeck: RandomDeckProgress | null = null;
  const roundCappedState = shallowRef<boolean>(false);
  const emptyPoolExhaustedState = shallowRef<boolean>(false);
  let consecutiveEmptyPages = 0;
  let masteredWordsToSkip: ReadonlySet<string> = new Set();
  let skippedMasteredCount = 0;
  let startedFromFreshDeck = false;
  let reviewUnavailable: QuizUnavailable[] = [];
  let pendingReviewBatchSeed: string | null = null;
  let inFlightPromise: Promise<void> | null = null;
  let prefetchPausedAfterError = false;
  let foregroundWaiters: Array<() => void> = [];
  let lastRoundSize: QuizRoundSize | null = null;
  let lastDatasetVersion: number | undefined = undefined;
  const settledSessionIds = new Set<string>();

  function notifyForegroundWaiters(): void {
    if (foregroundWaiters.length === 0) {
      return;
    }
    const waiters = foregroundWaiters;
    foregroundWaiters = [];
    for (const resolve of waiters) {
      resolve();
    }
  }

  function resetInFlightControl(): number {
    sessionEpoch += 1;
    runner.cancel();
    inFlightPromise = null;
    isPrefetchingState.value = false;
    prefetchPausedAfterError = false;
    notifyForegroundWaiters();
    return sessionEpoch;
  }

  function isSessionFullyAnswered(candidate: QuizSessionData): boolean {
    if (candidate.questions.length === 0 || candidate.answers.length < candidate.questions.length) {
      return false;
    }
    if (candidate.source === 'random') {
      return (
        candidate.questions.length >= candidate.roundSize ||
        candidate.deck === null ||
        candidate.deck.nextOffset === null
      );
    }
    if (candidate.source === 'review') {
      return candidate.pendingReviewWords.length === 0;
    }
    return true;
  }

  function isSessionAlreadySettled(candidate: QuizSessionData): boolean {
    return (
      settledSessionIds.has(candidate.sessionId) ||
      storage.history.value.recentSessions.some((item) => item.sessionId === candidate.sessionId)
    );
  }

  function isUnfinishedResumableSession(
    candidate: QuizSessionData | null,
  ): candidate is QuizSessionData {
    if (!candidate) {
      return false;
    }
    // Keep sessions whose history write failed for reload recovery, but never offer an
    // already-settled fully answered round (e.g. in blocked-storage memory mode) as unfinished.
    return !(isSessionFullyAnswered(candidate) && isSessionAlreadySettled(candidate));
  }

  function deckCursorFingerprint(deck: QuizSessionDeck | null): string {
    if (deck === null) {
      return 'none';
    }
    const cursor = deck.nextOffset === null ? 'exhausted' : `offset:${deck.nextOffset}`;
    return `${deck.seed}|${deck.revision}|${cursor}`;
  }

  function hasPersistedSessionChanged(
    current: QuizSessionData,
    persisted: QuizSessionData | null,
  ): boolean {
    if (persisted === null) {
      return true;
    }
    if (persisted.sessionId !== current.sessionId) {
      return true;
    }
    return (
      persisted.answers.length !== current.answers.length ||
      persisted.currentIndex !== current.currentIndex ||
      persisted.questions.length !== current.questions.length ||
      persisted.pendingReviewWords.length !== current.pendingReviewWords.length ||
      deckCursorFingerprint(persisted.deck) !== deckCursorFingerprint(current.deck)
    );
  }

  function isSameOrEarlierDeck(
    current: QuizSessionDeck | null,
    stored: QuizSessionDeck | null,
  ): boolean {
    if (stored === null) {
      return true;
    }
    if (current === null) {
      return false;
    }
    if (stored.seed !== current.seed || stored.revision !== current.revision) {
      return false;
    }
    if (current.nextOffset === null) {
      return true;
    }
    if (stored.nextOffset === null) {
      return false;
    }
    return stored.nextOffset <= current.nextOffset;
  }

  /**
   * True when `stored` is the exact same state or an earlier snapshot of `current`
   * (no extra answers, questions, or diverged choices/deck from another tab).
   */
  function isSameOrEarlierStoredSession(
    current: QuizSessionData,
    stored: QuizSessionData,
  ): boolean {
    if (stored.sessionId !== current.sessionId || stored.source !== current.source) {
      return false;
    }
    if (
      stored.answers.length > current.answers.length ||
      stored.currentIndex > current.currentIndex ||
      stored.questions.length > current.questions.length ||
      stored.pendingReviewWords.length < current.pendingReviewWords.length
    ) {
      return false;
    }
    if (!isSameOrEarlierDeck(current.deck, stored.deck)) {
      return false;
    }
    for (let i = 0; i < stored.questions.length; i += 1) {
      if (stored.questions[i]!.prompt.word !== current.questions[i]!.prompt.word) {
        return false;
      }
    }
    for (let i = 0; i < stored.answers.length; i += 1) {
      if (stored.answers[i]!.selectedOptionId !== current.answers[i]!.selectedOptionId) {
        return false;
      }
    }
    return true;
  }

  function guardPersistedSessionUnchanged(
    current: QuizSessionData,
    allowUnpersistedInitial = false,
  ): boolean {
    if (storage.storageMode.value !== 'persistent') {
      return true;
    }
    const fresh = storage.reloadSession();
    if (fresh.status !== 'ok' && fresh.status !== 'future-version') {
      return true;
    }
    if (allowUnpersistedInitial && fresh.session === null) {
      return true;
    }
    if (hasPersistedSessionChanged(current, fresh.session)) {
      stopForExternalSessionChange();
      return false;
    }
    return true;
  }

  function snapshotMasteredWords(): ReadonlySet<string> {
    if (!storage.prefs.value.avoidMastered) {
      return new Set();
    }
    const mastered = new Set<string>();
    for (const entry of Object.values(storage.wrongBook.value.entries)) {
      if (entry.status === 'mastered') {
        mastered.add(entry.word);
      }
    }
    return mastered;
  }

  function stopForExternalSessionChange(): void {
    resetInFlightControl();
    activeSession.value = null;
    randomDeck = null;
    roundCappedState.value = false;
    emptyPoolExhaustedState.value = false;
    consecutiveEmptyPages = 0;
    masteredWordsToSkip = new Set();
    skippedMasteredCount = 0;
    reviewUnavailable = [];
    pendingReviewBatchSeed = null;
    errorState.value = null;
    noticeState.value = {code: 'session-changed-externally'};
    phaseState.value = 'idle';
  }

  function handleStorageEvent(event: StorageEvent): void {
    if (!storage.syncFromStorageEvent(event)) {
      return;
    }

    if (
      phaseState.value !== 'loading' &&
      phaseState.value !== 'answering' &&
      phaseState.value !== 'revealed' &&
      phaseState.value !== 'error'
    ) {
      return;
    }
    if (event.key === null || event.key === QUIZ_STORAGE_KEYS.session) {
      const current = activeSession.value;
      if (current && hasPersistedSessionChanged(current, storage.session.value)) {
        stopForExternalSessionChange();
      }
    }
  }

  let storageListenerAttached = false;
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', handleStorageEvent);
    storageListenerAttached = true;
  }

  function canFetchMore(current: QuizSessionData | null = activeSession.value): boolean {
    if (!current || roundCappedState.value) {
      return false;
    }
    if (current.source === 'random') {
      if (current.questions.length >= current.roundSize) {
        return false;
      }
      return randomDeck !== null && randomDeck.nextOffset !== null;
    }
    if (current.source === 'review') {
      return current.pendingReviewWords.length > 0;
    }
    return false;
  }

  function needsForegroundQuestion(): boolean {
    const current = activeSession.value;
    return (
      phaseState.value === 'loading' &&
      current !== null &&
      current.currentIndex >= current.questions.length &&
      canFetchMore(current)
    );
  }

  function needsBackgroundPrefetch(): boolean {
    if (prefetchPausedAfterError) {
      return false;
    }
    const current = activeSession.value;
    if (!current || !canFetchMore(current)) {
      return false;
    }
    if (phaseState.value !== 'answering' && phaseState.value !== 'revealed') {
      return false;
    }
    const unansweredLoaded = current.questions.length - current.answers.length;
    return unansweredLoaded <= QUIZ_PREFETCH_THRESHOLD;
  }

  async function executePageRequest(
    req: QuizPageRequest,
  ): Promise<QuizApiResult<QuizRandomData>> {
    try {
      if (customFetchPage) {
        return await runner.run((signal) => customFetchPage(req, signal));
      }
      if (options.runner) {
        return await runner.fetchPage(req);
      }
      return await runner.run((signal) => fetchQuizPage(req, signal));
    } catch (err) {
      if (isAbortLikeError(err)) {
        return {kind: 'aborted'};
      }
      return {
        kind: 'error',
        message: rawMessage(err instanceof Error ? err.message : 'Quiz page request failed'),
      };
    }
  }

  async function executeReviewRequest(
    req: QuizReviewRequest,
  ): Promise<QuizApiResult<QuizReviewData>> {
    try {
      if (customFetchReview) {
        return await runner.run((signal) => customFetchReview(req, signal));
      }
      if (options.runner) {
        return await runner.fetchReview(req);
      }
      return await runner.run((signal) => fetchQuizReview(req, signal));
    } catch (err) {
      if (isAbortLikeError(err)) {
        return {kind: 'aborted'};
      }
      return {
        kind: 'error',
        message: rawMessage(err instanceof Error ? err.message : 'Quiz review request failed'),
      };
    }
  }

  function appendDeduplicatedQuestions(
    existing: readonly QuizSessionQuestion[],
    incoming: readonly QuizQuestion[],
    mode: QuizMode,
    maxTotal?: number,
    excludedWords?: ReadonlySet<string>,
  ): {added: QuizSessionQuestion[]; skippedExcluded: number} {
    const seen = new Set<string>(existing.map((q) => q.prompt.word));
    const added: QuizSessionQuestion[] = [];
    let skippedExcluded = 0;
    for (const q of incoming) {
      if (maxTotal !== undefined && existing.length + added.length >= maxTotal) {
        break;
      }
      if (seen.has(q.prompt.word)) {
        continue;
      }
      if (excludedWords && excludedWords.has(q.prompt.word)) {
        skippedExcluded += 1;
        continue;
      }
      seen.add(q.prompt.word);
      added.push({
        prompt: q.prompt,
        options: q.options,
        answer_id: q.answer_id,
        kind: resolveQuestionKind(mode, random),
      });
    }
    return {added, skippedExcluded};
  }

  function finishZeroQuestionRound(session: QuizSessionData): void {
    const completedAt = now().toISOString();
    const summary: QuizSessionSummary = {
      sessionId: session.sessionId,
      source: session.source,
      mode: session.mode,
      diff: session.diff,
      ...(session.source === 'random' && session.tag ? {tag: session.tag} : {}),
      total: 0,
      correct: 0,
      durationMs: 0,
      completedAt,
      wrongWords: [],
    };
    clearOwnedStoredSession(session);
    activeSession.value = null;
    randomDeck = null;
    pendingReviewBatchSeed = null;
    roundCappedState.value = true;
    lastSummaryState.value = summary;
    lastWrongQuestionsState.value = [];
    lastRoundSize = session.roundSize;
    lastDatasetVersion = session.datasetVersion;
    phaseState.value = 'summary';
  }

  function settleCompletedSession(session: QuizSessionData): void {
    const completedAt = now().toISOString();
    const durationMs = Math.max(
      0,
      Math.round(Date.parse(completedAt) - Date.parse(session.startedAt)),
    );
    const total = session.questions.length;
    if (total === 0) {
      finishZeroQuestionRound(session);
      return;
    }

    const outcomes: CompletedQuestionOutcome[] = [];
    const wrongQuestions: QuizSessionQuestion[] = [];
    const seenWrong = new Set<string>();
    const wrongWords: string[] = [];
    let correctCount = 0;

    for (let i = 0; i < total; i += 1) {
      const q = session.questions[i]!;
      const ans = session.answers[i];
      const correct = ans?.correct ?? false;
      outcomes.push({diff: q.prompt.diff, kind: q.kind, correct});
      if (correct) {
        correctCount += 1;
      } else {
        wrongQuestions.push(q);
        if (!seenWrong.has(q.prompt.word)) {
          seenWrong.add(q.prompt.word);
          wrongWords.push(q.prompt.word);
        }
      }
    }

    let shouldClearSession = true;
    if (session.source === 'random' || session.source === 'review') {
      const settlement = storage.completeSession({
        sessionId: session.sessionId,
        source: session.source,
        mode: session.mode,
        diff: session.diff,
        ...(session.source === 'random' && session.tag ? {tag: session.tag} : {}),
        durationMs,
        completedAt,
        outcomes,
        wrongWords,
      });
      shouldClearSession = settlement.persisted;
    }

    const summary: QuizSessionSummary = {
      sessionId: session.sessionId,
      source: session.source,
      mode: session.mode,
      diff: session.diff,
      ...(session.source === 'random' && session.tag ? {tag: session.tag} : {}),
      total,
      correct: correctCount,
      durationMs,
      completedAt,
      wrongWords,
    };

    settledSessionIds.add(session.sessionId);
    if (shouldClearSession) {
      clearOwnedStoredSession(session);
    }
    activeSession.value = null;
    randomDeck = null;
    pendingReviewBatchSeed = null;
    roundCappedState.value = true;
    lastSummaryState.value = summary;
    lastWrongQuestionsState.value = wrongQuestions;
    lastRoundSize = session.roundSize;
    lastDatasetVersion = session.datasetVersion;
    phaseState.value = 'summary';
  }

  function handleRandomCapped(updatedSession: QuizSessionData): void {
    if (updatedSession.questions.length === 0) {
      finishZeroQuestionRound(updatedSession);
      return;
    }
    if (phaseState.value === 'loading') {
      if (updatedSession.currentIndex < updatedSession.questions.length) {
        phaseState.value = updatedSession.revealed ? 'revealed' : 'answering';
      } else {
        settleCompletedSession(updatedSession);
      }
    }
  }

  async function fetchOneRandomPage(epoch: number): Promise<'continue' | 'stop'> {
    const current = activeSession.value;
    if (!current || !randomDeck || randomDeck.nextOffset === null) {
      roundCappedState.value = true;
      return 'stop';
    }
    const gap = current.roundSize - current.questions.length;
    if (gap <= 0) {
      roundCappedState.value = true;
      return 'stop';
    }

    const req: QuizPageRequest = {
      seed: randomDeck.seed,
      diff: current.diff,
      offset: randomDeck.nextOffset,
      count: Math.min(QUIZ_MAX_COUNT, gap),
      ...(randomDeck.revision !== undefined ? {revision: randomDeck.revision} : {}),
      ...(current.tag !== undefined ? {tag: current.tag} : {}),
    };

    const result = await executePageRequest(req);
    if (epoch !== sessionEpoch) {
      return 'stop';
    }

    if (result.kind === 'aborted') {
      if (phaseState.value === 'loading') {
        errorState.value = {
          code: 'network',
          message: keyedMessage('quiz.error.network'),
        };
        phaseState.value = 'error';
      } else {
        prefetchPausedAfterError = true;
      }
      return 'stop';
    }

    if (result.kind === 'revision-changed') {
      const sessionNow = activeSession.value;
      if (!sessionNow) {
        return 'stop';
      }
      if (!guardPersistedSessionUnchanged(sessionNow, sessionNow.questions.length === 0)) {
        return 'stop';
      }
      storage.saveDeckCursor(sessionNow.diff, null, sessionNow.tag ?? null);
      // Zero answers recorded yet: discard any buffered questions and start a fresh deck
      // from offset=0 without revision (only requests that sent revision get 409, so this cannot loop).
      if (sessionNow.answers.length === 0 && req.revision !== undefined) {
        noticeState.value = {code: 'revision-changed'};
        randomDeck = {seed: generateSeed(), nextOffset: 0};
        consecutiveEmptyPages = 0;
        skippedMasteredCount = 0;
        const restartedSession: QuizSessionData = {
          ...sessionNow,
          deck: null,
          questions: [],
          answers: [],
          currentIndex: 0,
          revealed: false,
          updatedAt: now().toISOString(),
        };
        activeSession.value = restartedSession;
        clearOwnedStoredSession(sessionNow);
        if (phaseState.value !== 'loading') {
          phaseState.value = 'loading';
          isPrefetchingState.value = false;
        }
        return 'continue';
      }
      noticeState.value =
        sessionNow.answers.length > 0
          ? {code: 'revision-changed-mid-round'}
          : {code: 'revision-changed'};
      roundCappedState.value = true;
      if (randomDeck) {
        randomDeck = {...randomDeck, nextOffset: null};
      }
      const updatedSession: QuizSessionData = {
        ...sessionNow,
        deck: sessionNow.deck ? {...sessionNow.deck, nextOffset: null} : null,
        updatedAt: now().toISOString(),
      };
      activeSession.value = updatedSession;
      if (updatedSession.questions.length > 0) {
        storage.saveSession(updatedSession);
      }
      handleRandomCapped(updatedSession);
      return 'stop';
    }

    if (result.kind !== 'ok') {
      if (phaseState.value === 'loading') {
        errorState.value = mapApiFailureToError(result);
        phaseState.value = 'error';
      } else {
        prefetchPausedAfterError = true;
      }
      return 'stop';
    }

    prefetchPausedAfterError = false;
    const sessionNow = activeSession.value;
    if (!sessionNow) {
      return 'stop';
    }
    if (!guardPersistedSessionUnchanged(sessionNow, sessionNow.questions.length === 0)) {
      return 'stop';
    }

    // Empty tagged pool on the first page: return to setup with a specific notice rather than starting an empty round.
    if (
      sessionNow.tag !== undefined &&
      sessionNow.questions.length === 0 &&
      result.data.page.candidate_total === 0
    ) {
      storage.saveDeckCursor(sessionNow.diff, null, sessionNow.tag);
      clearOwnedStoredSession(sessionNow);
      activeSession.value = null;
      randomDeck = null;
      roundCappedState.value = false;
    emptyPoolExhaustedState.value = false;
      consecutiveEmptyPages = 0;
      masteredWordsToSkip = new Set();
      skippedMasteredCount = 0;
      noticeState.value = {code: 'empty-tag-pool', tag: sessionNow.tag};
      phaseState.value = 'idle';
      return 'stop';
    }


    const {added, skippedExcluded} = appendDeduplicatedQuestions(
      sessionNow.questions,
      result.data.questions,
      sessionNow.mode,
      sessionNow.roundSize,
      masteredWordsToSkip,
    );
    skippedMasteredCount += skippedExcluded;
    const ts = now().toISOString();
    const nextDeck: QuizSessionDeck = {
      seed: req.seed,
      revision: result.meta.revision,
      nextOffset: result.data.page.next_offset,
      candidateTotal: result.data.page.candidate_total,
    };
    randomDeck = {...nextDeck};

    const cursor: DeckCursor = {
      seed: req.seed,
      revision: result.meta.revision,
      nextOffset: result.data.page.next_offset,
      candidateTotal: result.data.page.candidate_total,
      updatedAt: ts,
    };
    storage.saveDeckCursor(sessionNow.diff, cursor, sessionNow.tag ?? null);

    const updatedSession: QuizSessionData = {
      ...sessionNow,
      deck: nextDeck,
      questions: [...sessionNow.questions, ...added],
      datasetVersion: result.meta.dataset_version,
      updatedAt: ts,
    };
    activeSession.value = updatedSession;
    if (updatedSession.questions.length > 0) {
      storage.saveSession(updatedSession);
    }

    if (added.length === 0) {
      consecutiveEmptyPages += 1;
    } else {
      consecutiveEmptyPages = 0;
    }

    // Fresh deck scan (single-page or multi-page) where candidates exist in the corpus
    // but zero playable four-option questions could be assembled (and none were locally skipped):
    // return directly to setup with insufficient-pool rather than entering an empty summary loop.
    if (
      startedFromFreshDeck &&
      updatedSession.questions.length === 0 &&
      skippedMasteredCount === 0 &&
      result.data.page.candidate_total > 0 &&
      result.data.page.next_offset === null
    ) {
      storage.saveDeckCursor(sessionNow.diff, null, sessionNow.tag ?? null);
      clearOwnedStoredSession(sessionNow);
      activeSession.value = null;
      randomDeck = null;
      roundCappedState.value = false;
    emptyPoolExhaustedState.value = false;
      consecutiveEmptyPages = 0;
      masteredWordsToSkip = new Set();
      skippedMasteredCount = 0;
      startedFromFreshDeck = false;
      noticeState.value = {
        code: 'insufficient-pool',
        ...(sessionNow.tag !== undefined ? {tag: sessionNow.tag} : {}),
        candidateTotal: result.data.page.candidate_total,
      };
      phaseState.value = 'idle';
      return 'stop';
    }

    if (result.data.page.next_offset === null) {
      roundCappedState.value = true;
      if (
        skippedMasteredCount > 0 &&
        updatedSession.questions.length < updatedSession.roundSize
      ) {
        noticeState.value = {code: 'mastered-skipped-short-round'};
      } else if (
        sessionNow.tag !== undefined &&
        result.data.page.candidate_total > 0 &&
        result.data.page.candidate_total < updatedSession.roundSize
      ) {
        noticeState.value = {
          code: 'deck-exhausted',
          tag: sessionNow.tag,
          candidateTotal: result.data.page.candidate_total,
          smallPool: true,
        };
      } else {
        emptyPoolExhaustedState.value =
          startedFromFreshDeck && result.data.page.candidate_total === 0;
        noticeState.value = {code: 'deck-exhausted'};
      }
    } else if (updatedSession.questions.length >= updatedSession.roundSize) {
      roundCappedState.value = true;
    } else if (consecutiveEmptyPages >= QUIZ_MAX_CONSECUTIVE_EMPTY_PAGES) {
      roundCappedState.value = true;
      noticeState.value =
        skippedMasteredCount > 0
          ? {code: 'mastered-skipped-short-round'}
          : {code: 'empty-pages-limit'};
    }

    if (roundCappedState.value) {
      handleRandomCapped(updatedSession);
      return 'stop';
    }

    if (phaseState.value === 'loading' && updatedSession.currentIndex < updatedSession.questions.length) {
      phaseState.value = updatedSession.revealed ? 'revealed' : 'answering';
    }
    return 'continue';
  }

  async function fetchOneReviewBatch(epoch: number): Promise<'continue' | 'stop'> {
    const current = activeSession.value;
    if (!current || current.pendingReviewWords.length === 0) {
      roundCappedState.value = true;
      return 'stop';
    }

    const batch = buildQuizReviewBatches(current.pendingReviewWords)[0];
    if (!batch || batch.length === 0) {
      roundCappedState.value = true;
      if (phaseState.value === 'loading') {
        if (current.questions.length === 0) {
          finishZeroQuestionRound(current);
        } else if (current.currentIndex >= current.questions.length) {
          settleCompletedSession(current);
        }
      }
      return 'stop';
    }

    // Reuse the failed batch's seed until this batch succeeds or the round ends.
    if (pendingReviewBatchSeed === null) {
      pendingReviewBatchSeed = generateSeed();
    }
    const req: QuizReviewRequest = {
      seed: pendingReviewBatchSeed,
      words: batch,
    };

    const result = await executeReviewRequest(req);
    if (epoch !== sessionEpoch) {
      return 'stop';
    }

    if (result.kind === 'aborted') {
      if (phaseState.value === 'loading') {
        errorState.value = {
          code: 'network',
          message: keyedMessage('quiz.error.network'),
        };
        phaseState.value = 'error';
      } else {
        prefetchPausedAfterError = true;
      }
      return 'stop';
    }

    if (result.kind !== 'ok') {
      if (phaseState.value === 'loading') {
        errorState.value = mapApiFailureToError(result);
        phaseState.value = 'error';
      } else {
        prefetchPausedAfterError = true;
      }
      return 'stop';
    }

    prefetchPausedAfterError = false;
    const sessionNow = activeSession.value;
    if (!sessionNow) {
      return 'stop';
    }
    if (!guardPersistedSessionUnchanged(sessionNow)) {
      return 'stop';
    }

    pendingReviewBatchSeed = null;
    const remainingWords = sessionNow.pendingReviewWords.slice(batch.length);
    const {added} = appendDeduplicatedQuestions(
      sessionNow.questions,
      result.data.questions,
      sessionNow.mode,
    );

    if (result.data.unavailable.length > 0) {
      reviewUnavailable = [...reviewUnavailable, ...result.data.unavailable];
      noticeState.value = {
        code: 'review-unavailable',
        items: [...reviewUnavailable],
      };
    }

    const ts = now().toISOString();
    const updatedSession: QuizSessionData = {
      ...sessionNow,
      questions: [...sessionNow.questions, ...added],
      pendingReviewWords: remainingWords,
      datasetVersion: result.meta.dataset_version,
      updatedAt: ts,
    };
    activeSession.value = updatedSession;

    if (updatedSession.questions.length > 0 || updatedSession.pendingReviewWords.length > 0) {
      storage.saveSession(updatedSession);
    }

    if (updatedSession.pendingReviewWords.length === 0) {
      roundCappedState.value = true;
      if (updatedSession.questions.length === 0) {
        finishZeroQuestionRound(updatedSession);
        return 'stop';
      }
      if (phaseState.value === 'loading') {
        if (updatedSession.currentIndex < updatedSession.questions.length) {
          phaseState.value = updatedSession.revealed ? 'revealed' : 'answering';
        } else {
          settleCompletedSession(updatedSession);
        }
      }
      return 'stop';
    }

    if (phaseState.value === 'loading' && updatedSession.currentIndex < updatedSession.questions.length) {
      phaseState.value = updatedSession.revealed ? 'revealed' : 'answering';
    }
    return 'continue';
  }

  function kickPump(epoch: number): void {
    if (inFlightPromise !== null || epoch !== sessionEpoch) {
      return;
    }
    if (!needsForegroundQuestion() && !needsBackgroundPrefetch()) {
      return;
    }

    const runLoop = async (): Promise<void> => {
      try {
        while (
          epoch === sessionEpoch &&
          (needsForegroundQuestion() || needsBackgroundPrefetch())
        ) {
          isPrefetchingState.value = phaseState.value !== 'loading';
          const current = activeSession.value;
          if (!current) {
            return;
          }
          const outcome =
            current.source === 'random'
              ? await fetchOneRandomPage(epoch)
              : current.source === 'review'
                ? await fetchOneReviewBatch(epoch)
                : 'stop';
          if (epoch !== sessionEpoch) {
            return;
          }
          if (phaseState.value !== 'loading') {
            notifyForegroundWaiters();
          }
          if (outcome === 'stop') {
            return;
          }
        }
      } finally {
        if (epoch === sessionEpoch) {
          inFlightPromise = null;
          isPrefetchingState.value = false;
          notifyForegroundWaiters();
        }
      }
    };

    inFlightPromise = runLoop();
  }

  function waitForForegroundLoad(epoch: number): Promise<void> {
    kickPump(epoch);
    if (epoch !== sessionEpoch || phaseState.value !== 'loading' || inFlightPromise === null) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      foregroundWaiters.push(resolve);
    });
  }

  // --- Public Actions ---

  /**
   * Re-checks persisted session state before starting any round so a tab that did
   * not display another tab's unfinished round refuses to clobber it and instead
   * lands on setup showing the resume card and discard wording.
   */
  function blockIfUnshownUnfinishedSession(): boolean {
    const shownOrOwned: QuizSessionData | null =
      phaseState.value === 'idle'
        ? resumableSession.value
        : phaseState.value === 'summary'
          ? null
          : activeSession.value;

    if (storage.storageMode.value === 'persistent') {
      storage.reloadSession();
    }
    const stored = storage.session.value;
    if (!isUnfinishedResumableSession(stored)) {
      return false;
    }
    if (shownOrOwned === null || hasPersistedSessionChanged(shownOrOwned, stored)) {
      resetInFlightControl();
      activeSession.value = null;
      randomDeck = null;
      roundCappedState.value = false;
      emptyPoolExhaustedState.value = false;
      consecutiveEmptyPages = 0;
      masteredWordsToSkip = new Set();
      skippedMasteredCount = 0;
      reviewUnavailable = [];
      pendingReviewBatchSeed = null;
      errorState.value = null;
      noticeState.value = null;
      phaseState.value = 'idle';
      return true;
    }
    return false;
  }

  async function startRandomRound(): Promise<void> {
    const shownResumable = phaseState.value === 'idle' ? resumableSession.value : null;
    if (blockIfUnshownUnfinishedSession()) {
      return;
    }
    if (shownResumable !== null) {
      const discardOutcome = clearOwnedStoredSession(shownResumable);
      if (discardOutcome === 'changed') {
        noticeState.value = {code: 'session-changed-externally'};
        return;
      }
    }
    const epoch = resetInFlightControl();
    const {diff, mode, roundSize, tag} = storage.prefs.value;
    const existingCursor = storage.getDeckCursor(diff, tag);
    const ts = now().toISOString();

    noticeState.value = null;
    errorState.value = null;
    reviewUnavailable = [];
    pendingReviewBatchSeed = null;
    consecutiveEmptyPages = 0;
    masteredWordsToSkip = snapshotMasteredWords();
    skippedMasteredCount = 0;
    startedFromFreshDeck =
      existingCursor === null ||
      existingCursor.nextOffset === null ||
      existingCursor.nextOffset === 0;
    roundCappedState.value = false;
    emptyPoolExhaustedState.value = false;
    if (shownResumable === null) {
      storage.clearSession();
    }

    let initialDeck: QuizSessionDeck | null = null;
    if (existingCursor !== null && existingCursor.nextOffset !== null) {
      randomDeck = {
        seed: existingCursor.seed,
        revision: existingCursor.revision,
        nextOffset: existingCursor.nextOffset,
        candidateTotal: existingCursor.candidateTotal,
      };
      initialDeck = {
        seed: existingCursor.seed,
        revision: existingCursor.revision,
        nextOffset: existingCursor.nextOffset,
        candidateTotal: existingCursor.candidateTotal,
      };
    } else {
      randomDeck = {
        seed: generateSeed(),
        nextOffset: 0,
      };
    }

    activeSession.value = {
      sessionId: generateSessionId(),
      source: 'random',
      mode,
      diff,
      ...(tag !== null ? {tag} : {}),
      roundSize,
      deck: initialDeck,
      questions: [],
      answers: [],
      currentIndex: 0,
      revealed: false,
      pendingReviewWords: [],
      startedAt: ts,
      updatedAt: ts,
    };

    phaseState.value = 'loading';
    await waitForForegroundLoad(epoch);
  }

  async function startReviewRound(words: readonly string[]): Promise<void> {
    if (blockIfUnshownUnfinishedSession()) {
      return;
    }
    const epoch = resetInFlightControl();
    const {mode, roundSize} = storage.prefs.value;
    const selectedWords = sanitizeReviewWords(words).slice(0, roundSize);
    const ts = now().toISOString();

    noticeState.value = null;
    errorState.value = null;
    reviewUnavailable = [];
    pendingReviewBatchSeed = null;
    consecutiveEmptyPages = 0;
    masteredWordsToSkip = new Set();
    skippedMasteredCount = 0;
    randomDeck = null;

    const initialSession: QuizSessionData = {
      sessionId: generateSessionId(),
      source: 'review',
      mode,
      diff: 0,
      roundSize,
      deck: null,
      questions: [],
      answers: [],
      currentIndex: 0,
      revealed: false,
      pendingReviewWords: selectedWords,
      startedAt: ts,
      updatedAt: ts,
    };

    if (selectedWords.length === 0) {
      roundCappedState.value = true;
      finishZeroQuestionRound(initialSession);
      return;
    }

    roundCappedState.value = false;
    emptyPoolExhaustedState.value = false;
    activeSession.value = initialSession;
    storage.saveSession(initialSession);
    phaseState.value = 'loading';
    await waitForForegroundLoad(epoch);
  }

  function startRetryRound(): boolean {
    if (phaseState.value !== 'summary') {
      return false;
    }
    const wrongQuestions = lastWrongQuestionsState.value;
    if (wrongQuestions.length === 0) {
      return false;
    }
    if (blockIfUnshownUnfinishedSession()) {
      return false;
    }

    resetInFlightControl();
    const ts = now().toISOString();
    const summary = lastSummaryState.value;
    const prefs = storage.prefs.value;
    const roundSize = lastRoundSize ?? prefs.roundSize;

    noticeState.value = null;
    errorState.value = null;
    reviewUnavailable = [];
    pendingReviewBatchSeed = null;
    consecutiveEmptyPages = 0;
    masteredWordsToSkip = new Set();
    skippedMasteredCount = 0;
    randomDeck = null;
    roundCappedState.value = true;

    const retryQuestions: QuizSessionQuestion[] = wrongQuestions.map((q) => ({
      prompt: q.prompt,
      options: shuffleOptions(q.options, random),
      answer_id: q.answer_id,
      kind: q.kind,
    }));

    const retrySession: QuizSessionData = {
      sessionId: generateSessionId(),
      source: 'retry',
      mode: summary?.mode ?? prefs.mode,
      diff: summary?.diff ?? prefs.diff,
      roundSize,
      deck: null,
      questions: retryQuestions,
      answers: [],
      currentIndex: 0,
      revealed: false,
      pendingReviewWords: [],
      startedAt: ts,
      updatedAt: ts,
      ...(lastDatasetVersion !== undefined ? {datasetVersion: lastDatasetVersion} : {}),
    };

    activeSession.value = retrySession;
    storage.saveSession(retrySession);
    phaseState.value = 'answering';
    return true;
  }

  function answer(optionId: number): boolean {
    if (phaseState.value !== 'answering') {
      return false;
    }
    const current = activeSession.value;
    if (!current) {
      return false;
    }
    const question = current.questions[current.currentIndex];
    if (!question) {
      return false;
    }
    if (!question.options.some((opt) => opt.id === optionId)) {
      return false;
    }

    // Cross-tab guard: before recording an answer, verify the persisted session still matches.
    if (!guardPersistedSessionUnchanged(current)) {
      return false;
    }

    const ts = now().toISOString();
    const correct = optionId === question.answer_id;
    const record: QuizSessionAnswer = {
      selectedOptionId: optionId,
      correct,
      answeredAt: ts,
    };

    const updatedSession: QuizSessionData = {
      ...current,
      answers: [...current.answers, record],
      revealed: true,
      updatedAt: ts,
    };
    activeSession.value = updatedSession;
    storage.saveSession(updatedSession);

    if (updatedSession.source === 'random') {
      if (!correct) {
        storage.recordWrong(buildWrongWordSnapshot(question, updatedSession.datasetVersion ?? 0));
      }
    } else if (updatedSession.source === 'review') {
      if (correct) {
        storage.recordCorrect(question.prompt.word);
      } else {
        storage.recordWrong(buildWrongWordSnapshot(question, updatedSession.datasetVersion ?? 0));
      }
    }

    phaseState.value = 'revealed';
    kickPump(sessionEpoch);
    return true;
  }

  async function next(): Promise<void> {
    if (phaseState.value !== 'revealed') {
      return;
    }
    const current = activeSession.value;
    if (!current) {
      return;
    }
    if (!guardPersistedSessionUnchanged(current)) {
      return;
    }

    const nextIndex = current.currentIndex + 1;
    if (nextIndex < current.questions.length) {
      const updatedSession: QuizSessionData = {
        ...current,
        currentIndex: nextIndex,
        revealed: false,
        updatedAt: now().toISOString(),
      };
      activeSession.value = updatedSession;
      storage.saveSession(updatedSession);
      phaseState.value = 'answering';
      kickPump(sessionEpoch);
      return;
    }

    if (!canFetchMore(current)) {
      settleCompletedSession(current);
      return;
    }

    const updatedSession: QuizSessionData = {
      ...current,
      currentIndex: nextIndex,
      revealed: false,
      updatedAt: now().toISOString(),
    };
    activeSession.value = updatedSession;
    storage.saveSession(updatedSession);
    prefetchPausedAfterError = false;
    phaseState.value = 'loading';
    isPrefetchingState.value = false;
    await waitForForegroundLoad(sessionEpoch);
  }

  async function retry(): Promise<void> {
    if (phaseState.value !== 'error' || !activeSession.value) {
      return;
    }
    const current = activeSession.value;
    if (
      !guardPersistedSessionUnchanged(
        current,
        current.source === 'random' && current.questions.length === 0,
      )
    ) {
      return;
    }
    errorState.value = null;
    prefetchPausedAfterError = false;
    phaseState.value = 'loading';
    await waitForForegroundLoad(sessionEpoch);
  }

  type ClearOwnedSessionOutcome = 'cleared' | 'cleared-in-memory' | 'not-present' | 'changed';

  function clearOwnedStoredSession(expected: QuizSessionData): ClearOwnedSessionOutcome {
    if (storage.storageMode.value === 'persistent') {
      const fresh = storage.reloadSession();
      if (fresh.status === 'unavailable') {
        // `reloadSession()` entered memory mode (showing the storage notice); continue in memory.
        storage.clearSession();
        return 'cleared-in-memory';
      }
      if (fresh.status === 'future-version') {
        if (fresh.session !== null && hasPersistedSessionChanged(expected, fresh.session)) {
          return 'changed';
        }
        // `reloadSession()` entered readonly mode (showing the readonly notice); clear memory only.
        storage.clearSession();
        return 'cleared-in-memory';
      }
      if (fresh.session === null) {
        return 'not-present';
      }
      if (hasPersistedSessionChanged(expected, fresh.session)) {
        return 'changed';
      }
      if (storage.clearSession({removeFromBackend: true}) === 'ok') {
        return 'cleared';
      }
      // Removal failed or raced with a newer schema version: `clearSession` already entered
      // memory/readonly mode (showing the storage notice) without modifying localStorage;
      // clear only this tab's memory copy so buttons never silently stall.
      storage.clearSession();
      return 'cleared-in-memory';
    }

    if (storage.storageMode.value === 'readonly') {
      // The reader already sees the readonly notice; keep stored data untouched and
      // clear only this tab's in-memory session when it still matches `expected`.
      if (storage.session.value === null) {
        return 'not-present';
      }
      if (!isSameOrEarlierStoredSession(expected, storage.session.value)) {
        return 'changed';
      }
      storage.clearSession();
      return 'cleared-in-memory';
    }

    // Memory mode: inspect backing storage without clobbering in-memory state so
    // explicit discard/abandon/retry completion still removes an older copy of this round.
    const peek = storage.peekStoredSession();
    if (peek.status === 'none') {
      if (
        storage.session.value !== null &&
        isSameOrEarlierStoredSession(expected, storage.session.value)
      ) {
        storage.clearSession();
        return 'cleared';
      }
      return 'not-present';
    }
    if (peek.status === 'unavailable') {
      if (
        storage.session.value !== null &&
        isSameOrEarlierStoredSession(expected, storage.session.value)
      ) {
        storage.clearSession();
        return storage.storageReason.value === 'unavailable' ? 'cleared' : 'cleared-in-memory';
      }
      return 'not-present';
    }
    if (peek.status === 'future-version') {
      // Switch to readonly notice without deleting the newer-version envelope, then clear memory.
      storage.clearSession({removeFromBackend: true});
      storage.clearSession();
      return 'cleared-in-memory';
    }

    if (peek.session === null) {
      if (
        storage.session.value !== null &&
        isSameOrEarlierStoredSession(expected, storage.session.value)
      ) {
        storage.clearSession();
        return 'cleared';
      }
      return 'not-present';
    }

    if (isSameOrEarlierStoredSession(expected, peek.session)) {
      if (storage.clearSession({removeFromBackend: true}) === 'ok') {
        return 'cleared';
      }
      // Removal failed while in memory mode: storage notice is already shown, so clear memory
      // without touching localStorage so the reader's action can proceed.
      storage.clearSession();
      return 'cleared-in-memory';
    }

    // Backing storage holds a newer or diverged state of the same round from another tab.
    // Never delete backing storage; clear only this tab's stale in-memory copy so buttons
    // cannot wedge in memory mode, and report `changed` so callers surface the notice.
    if (peek.session.sessionId === expected.sessionId) {
      if (
        storage.session.value !== null &&
        isSameOrEarlierStoredSession(expected, storage.session.value)
      ) {
        storage.clearSession();
      }
      return 'changed';
    }

    // Backing storage holds a different round (e.g. an earlier unsettled recovery copy
    // or another tab's round). Leave backing storage untouched and clear only the
    // memory-only copy of `expected`.
    if (
      storage.session.value !== null &&
      isSameOrEarlierStoredSession(expected, storage.session.value)
    ) {
      storage.clearSession();
      return 'cleared';
    }
    return 'changed';
  }

  function abandon(): boolean {
    const ownedSession = activeSession.value;
    resetInFlightControl();
    activeSession.value = null;
    randomDeck = null;
    roundCappedState.value = false;
    emptyPoolExhaustedState.value = false;
    consecutiveEmptyPages = 0;
    masteredWordsToSkip = new Set();
    skippedMasteredCount = 0;
    reviewUnavailable = [];
    pendingReviewBatchSeed = null;
    noticeState.value = null;
    errorState.value = null;
    let clearedOrNone = true;
    if (ownedSession !== null) {
      const outcome = clearOwnedStoredSession(ownedSession);
      if (outcome === 'changed') {
        noticeState.value = {code: 'session-changed-externally'};
        clearedOrNone = false;
      }
    } else if (storage.storageMode.value === 'persistent') {
      // Leaving a summary does not own a stored round; refresh so setup reflects any external round.
      storage.reloadSession();
    }
    phaseState.value = 'idle';
    return clearedOrNone;
  }

  function discardResumable(expected?: QuizSessionData | null): boolean {
    const target = expected !== undefined ? expected : resumableSession.value;
    if (!target) {
      return false;
    }
    const outcome = clearOwnedStoredSession(target);
    if (outcome === 'changed' || outcome === 'not-present') {
      noticeState.value = {code: 'session-changed-externally'};
      return false;
    }
    noticeState.value = null;
    return true;
  }

  function reset(): void {
    resetInFlightControl();
    activeSession.value = null;
    randomDeck = null;
    roundCappedState.value = false;
    emptyPoolExhaustedState.value = false;
    consecutiveEmptyPages = 0;
    masteredWordsToSkip = new Set();
    skippedMasteredCount = 0;
    reviewUnavailable = [];
    pendingReviewBatchSeed = null;
    noticeState.value = null;
    errorState.value = null;
    lastSummaryState.value = null;
    lastWrongQuestionsState.value = [];
    lastRoundSize = null;
    lastDatasetVersion = undefined;
    settledSessionIds.clear();
    phaseState.value = 'idle';
  }

  async function resume(): Promise<void> {
    const shown = storage.session.value;
    if (storage.storageMode.value === 'persistent') {
      const fresh = storage.reloadSession();
      if (fresh.status === 'ok' || fresh.status === 'future-version') {
        const currentStored = fresh.session;
        if (currentStored === null) {
          if (shown !== null) {
            noticeState.value = {code: 'session-changed-externally'};
          }
          return;
        }
        if (shown !== null && hasPersistedSessionChanged(shown, currentStored)) {
          // Another tab replaced or advanced the stored round since this resume card rendered.
          noticeState.value = {code: 'session-changed-externally'};
          return;
        }
      }
      // When `fresh.status === 'unavailable'`, `reloadSession()` already entered memory
      // mode (showing the storage notice) and kept `storage.session.value`; continue
      // resuming in memory instead of silently doing nothing.
    }
    const stored = storage.session.value;
    if (!stored) {
      return;
    }

    const epoch = resetInFlightControl();
    const restored = cloneSession(stored);

    noticeState.value = null;
    errorState.value = null;
    reviewUnavailable = [];
    pendingReviewBatchSeed = null;
    consecutiveEmptyPages = 0;
    skippedMasteredCount = 0;

    if (restored.source === 'random') {
      masteredWordsToSkip = snapshotMasteredWords();
      if (restored.deck !== null) {
        randomDeck = {...restored.deck};
      } else {
        randomDeck = null;
      }
      roundCappedState.value =
        restored.questions.length >= restored.roundSize ||
        randomDeck === null ||
        randomDeck.nextOffset === null;
    } else if (restored.source === 'review') {
      masteredWordsToSkip = new Set();
      randomDeck = null;
      roundCappedState.value = restored.pendingReviewWords.length === 0;
    } else {
      masteredWordsToSkip = new Set();
      randomDeck = null;
      roundCappedState.value = true;
    }

    activeSession.value = restored;

    if (
      restored.questions.length > 0 &&
      restored.answers.length >= restored.questions.length &&
      !canFetchMore(restored)
    ) {
      settleCompletedSession(restored);
      return;
    }

    if (restored.currentIndex < restored.questions.length) {
      phaseState.value = restored.revealed ? 'revealed' : 'answering';
      kickPump(epoch);
      return;
    }

    if (canFetchMore(restored)) {
      phaseState.value = 'loading';
      await waitForForegroundLoad(epoch);
      return;
    }

    settleCompletedSession(restored);
  }

  function dispose(): void {
    resetInFlightControl();
    if (storageListenerAttached && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('storage', handleStorageEvent);
      storageListenerAttached = false;
    }
  }

  if (getCurrentScope()) {
    onScopeDispose(dispose);
  }

  // --- Computed Read-Only Projections ---

  const resumableSession = computed<QuizSessionData | null>(() => {
    if (activeSession.value !== null) {
      return null;
    }
    const stored = storage.session.value;
    return isUnfinishedResumableSession(stored) ? stored : null;
  });

  const hasResumableSession = computed<boolean>(() => resumableSession.value !== null);

  const currentQuestion = computed<QuizSessionQuestion | null>(() => {
    const current = activeSession.value;
    if (!current || (phaseState.value !== 'answering' && phaseState.value !== 'revealed')) {
      return null;
    }
    return current.questions[current.currentIndex] ?? null;
  });

  const currentDirection = computed<QuestionKind | null>(
    () => currentQuestion.value?.kind ?? null,
  );

  const currentAnswer = computed<QuizSessionAnswer | null>(() => {
    const current = activeSession.value;
    if (!current || phaseState.value !== 'revealed') {
      return null;
    }
    return current.answers[current.currentIndex] ?? null;
  });

  const progress = computed<QuizSessionProgress>(() => {
    const current = activeSession.value;
    if (current) {
      const answered = current.answers.length;
      const loaded = current.questions.length;
      let correct = 0;
      for (const ans of current.answers) {
        if (ans.correct) {
          correct += 1;
        }
      }
      let total: number;
      if (current.source === 'random') {
        total = canFetchMore(current) ? current.roundSize : loaded;
      } else if (current.source === 'review') {
        total = loaded + current.pendingReviewWords.length;
      } else {
        total = loaded;
      }
      return {
        index: current.currentIndex,
        answered,
        loaded,
        total,
        correct,
      };
    }
    const summary = lastSummaryState.value;
    if (phaseState.value === 'summary' && summary) {
      return {
        index: summary.total,
        answered: summary.total,
        loaded: summary.total,
        total: summary.total,
        correct: summary.correct,
      };
    }
    return {
      index: 0,
      answered: 0,
      loaded: 0,
      total: 0,
      correct: 0,
    };
  });

  return {
    phase: computed(() => phaseState.value),
    session: computed(() => activeSession.value),
    resumableSession,
    hasResumableSession,
    currentQuestion,
    currentDirection,
    currentAnswer,
    progress,
    notice: computed(() => noticeState.value),
    error: computed(() => errorState.value),
    lastSummary: computed(() => lastSummaryState.value),
    lastWrongQuestions: computed(() => lastWrongQuestionsState.value),
    canRetryWrong: computed(
      () => phaseState.value === 'summary' && lastWrongQuestionsState.value.length > 0,
    ),
    isPrefetching: computed(() => isPrefetchingState.value),
    isEmptyPoolExhausted: computed(() => emptyPoolExhaustedState.value),
    startRandomRound,
    startReviewRound,
    startRetryRound,
    answer,
    next,
    retry,
    abandon,
    discardResumable,
    reset,
    resume,
    dispose,
  };
}

let sharedQuizSessionScope: EffectScope | null = null;
let sharedQuizSession: QuizSessionController | null = null;

/**
 * Returns the shared app-wide quiz session engine, lazily created inside a
 * detached `effectScope(true)` so it survives `QuizView` unmounts across view
 * switches. Use `createQuizSession()` for isolated test instances.
 */
export function useQuizSession(): QuizSessionController {
  if (!sharedQuizSession) {
    sharedQuizSessionScope = effectScope(true);
    sharedQuizSession = sharedQuizSessionScope.run(() => createQuizSession())!;
  }
  return sharedQuizSession;
}

/** Disposes and clears the shared quiz session singleton (for test isolation). */
export function resetSharedQuizSession(): void {
  sharedQuizSession?.dispose();
  sharedQuizSessionScope?.stop();
  sharedQuizSession = null;
  sharedQuizSessionScope = null;
}
