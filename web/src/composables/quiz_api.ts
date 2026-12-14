/**
 * @fileoverview Stateless client for `GET /api/v1/quiz` (random deck paging and
 * wrong-word review batches), with strict runtime contract validation, bounded
 * exponential backoff for HTTP 503, and a sequence-guarded request runner for
 * discarding superseded responses.
 */

import {computed, getCurrentScope, onScopeDispose, shallowRef, type ComputedRef} from 'vue';
import {
  QUIZ_CEFR_LEVELS,
  QUIZ_UNAVAILABLE_REASONS,
  type QuizCefrLevel,
  type QuizDiff,
  type QuizEnvelope,
  type QuizMeta,
  type QuizOption,
  type QuizPage,
  type QuizPrompt,
  type QuizQuestion,
  type QuizRandomData,
  type QuizReviewData,
  type QuizUnavailable,
  type QuizUnavailableReason,
  type QuizWordDiff,
} from '../quiz_types';
import type {CefrSource, IpaTranscription, WordSense} from '../types';
import {keyedMessage, rawMessage, type UiMessage} from './ui_message';

const QUIZ_API_PATH = '/api/v1/quiz';
const JSON_HEADERS = {Accept: 'application/json'} as const;

export const QUIZ_SEED_RE = /^[0-9a-f]{32}$/;
export const QUIZ_REVISION_RE = /^q1\.[0-9]{1,20}$/;

export const QUIZ_MIN_COUNT = 1;
export const QUIZ_MAX_COUNT = 10;
export const QUIZ_MAX_OFFSET = 2_147_483_647;
export const QUIZ_MIN_REVIEW_WORDS = 1;
export const QUIZ_MAX_REVIEW_WORDS = 5;
export const QUIZ_MAX_WORD_CODE_POINTS = 128;

/** Default retry schedule (ms) when the server returns HTTP 503 Dataset Not Ready. */
export const DEFAULT_NOT_READY_BACKOFF_MS: readonly number[] = [500, 1000, 2000] as const;

const VALID_CEFR_LEVELS: ReadonlySet<string> = new Set<string>(QUIZ_CEFR_LEVELS);
const VALID_CEFR_SOURCES: ReadonlySet<string> = new Set<string>([
  'cefrj',
  'octanove',
  'curated',
  'inferred',
]);
const VALID_UNAVAILABLE_REASONS: ReadonlySet<string> = new Set<string>(QUIZ_UNAVAILABLE_REASONS);

// --- Request & Result Types ---

/** Query parameters for random-mode `GET /api/v1/quiz`. */
export interface QuizPageRequest {
  seed: string;
  diff: QuizDiff;
  offset: number;
  count: number;
  revision?: string;
}

/** Query parameters for review-mode `GET /api/v1/quiz`. */
export interface QuizReviewRequest {
  seed: string;
  words: readonly string[];
  revision?: string;
}

/** Injectable hooks for retry scheduling and fetch overriding in tests. */
export interface QuizRequestOptions {
  /** Backoff delays in milliseconds between HTTP 503 retries (default `[500, 1000, 2000]`). */
  retryDelaysMs?: readonly number[];
  /** Custom abortable delay implementation for deterministic tests. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Custom `fetch` implementation (defaults to `globalThis.fetch`). */
  fetchImpl?: typeof fetch;
}

/** Discriminated union describing every outcome of a quiz API call. */
export type QuizApiResult<T> =
  | {kind: 'ok'; data: T; meta: QuizMeta}
  | {kind: 'revision-changed'; detail?: string}
  | {kind: 'not-ready'; detail?: string}
  | {kind: 'rate-limited'; retryAfter: string | null; retryAfterSeconds: number | null; detail?: string}
  | {kind: 'error'; message: UiMessage; status?: number}
  | {kind: 'aborted'};

// --- Seed Generation & URL Construction ---

/** Generates a 128-bit random quiz seed formatted as 32 lowercase hexadecimal digits. */
export function generateQuizSeed(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

function assertValidSeed(seed: string): void {
  if (typeof seed !== 'string' || !QUIZ_SEED_RE.test(seed)) {
    throw new Error('Quiz seed must be 32 lowercase hexadecimal characters');
  }
}

function assertValidRevision(revision: string): void {
  if (typeof revision !== 'string' || !QUIZ_REVISION_RE.test(revision)) {
    throw new Error('Quiz revision must match ^q1\\.[0-9]{1,20}$');
  }
}

/**
 * Validates random-mode parameters and builds the `/api/v1/quiz?...` request URL.
 * Rejects out-of-contract parameters before issuing a network call.
 */
export function buildQuizPageUrl(params: QuizPageRequest): string {
  assertValidSeed(params.seed);
  if (!Number.isInteger(params.diff) || params.diff < 0 || params.diff > 5) {
    throw new Error('Quiz diff must be an integer between 0 and 5');
  }
  if (!Number.isInteger(params.offset) || params.offset < 0 || params.offset > QUIZ_MAX_OFFSET) {
    throw new Error(`Quiz offset must be an integer between 0 and ${QUIZ_MAX_OFFSET}`);
  }
  if (
    !Number.isInteger(params.count) ||
    params.count < QUIZ_MIN_COUNT ||
    params.count > QUIZ_MAX_COUNT
  ) {
    throw new Error(`Quiz count must be an integer between ${QUIZ_MIN_COUNT} and ${QUIZ_MAX_COUNT}`);
  }
  if (params.offset > 0 && params.revision === undefined) {
    throw new Error('Quiz revision is required when offset > 0');
  }
  if (params.revision !== undefined) {
    assertValidRevision(params.revision);
  }

  const query = new URLSearchParams();
  query.set('seed', params.seed);
  query.set('diff', String(params.diff));
  query.set('offset', String(params.offset));
  query.set('count', String(params.count));
  if (params.revision !== undefined) {
    query.set('revision', params.revision);
  }
  return `${QUIZ_API_PATH}?${query.toString()}`;
}

/**
 * Validates review-mode parameters and builds the `/api/v1/quiz?...` request URL
 * with repeated verbatim `word=` query parameters (and never diff/offset/count).
 */
export function buildQuizReviewUrl(params: QuizReviewRequest): string {
  assertValidSeed(params.seed);
  if (
    !Array.isArray(params.words) ||
    params.words.length < QUIZ_MIN_REVIEW_WORDS ||
    params.words.length > QUIZ_MAX_REVIEW_WORDS
  ) {
    throw new Error(
      `Quiz review words must contain between ${QUIZ_MIN_REVIEW_WORDS} and ${QUIZ_MAX_REVIEW_WORDS} headwords`,
    );
  }
  const seen = new Set<string>();
  for (const word of params.words) {
    if (typeof word !== 'string' || word.trim().length === 0) {
      throw new Error('Quiz review word must be a non-empty headword');
    }
    const codePoints = Array.from(word).length;
    if (codePoints > QUIZ_MAX_WORD_CODE_POINTS) {
      throw new Error(
        `Quiz review word exceeds ${QUIZ_MAX_WORD_CODE_POINTS} Unicode code points`,
      );
    }
    if (seen.has(word)) {
      throw new Error(`Duplicate quiz review word: "${word}"`);
    }
    seen.add(word);
  }
  if (params.revision !== undefined) {
    assertValidRevision(params.revision);
  }

  const query = new URLSearchParams();
  query.set('seed', params.seed);
  for (const word of params.words) {
    query.append('word', word);
  }
  if (params.revision !== undefined) {
    query.set('revision', params.revision);
  }
  return `${QUIZ_API_PATH}?${query.toString()}`;
}

// --- Runtime Contract Validators ---

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isQuizWordDiff(value: unknown): value is QuizWordDiff {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5;
}

function isQuizCefrLevel(value: unknown): value is QuizCefrLevel {
  return typeof value === 'string' && VALID_CEFR_LEVELS.has(value);
}

function isCefrSource(value: unknown): value is CefrSource {
  return typeof value === 'string' && VALID_CEFR_SOURCES.has(value);
}

function isQuizUnavailableReason(value: unknown): value is QuizUnavailableReason {
  return typeof value === 'string' && VALID_UNAVAILABLE_REASONS.has(value);
}

function isIpaTranscription(value: unknown): value is IpaTranscription {
  if (!isObjectRecord(value)) {
    return false;
  }
  if (value.uk !== undefined && typeof value.uk !== 'string') {
    return false;
  }
  if (value.us !== undefined && typeof value.us !== 'string') {
    return false;
  }
  return true;
}

function isWordSense(value: unknown): value is WordSense {
  if (!isObjectRecord(value) || !isNonEmptyString(value.pos)) {
    return false;
  }
  if (value.zh !== undefined && typeof value.zh !== 'string') {
    return false;
  }
  if (value.en !== undefined && typeof value.en !== 'string') {
    return false;
  }
  if (value.source !== undefined && typeof value.source !== 'string') {
    return false;
  }
  return true;
}

/** Validates `meta` in a `/api/v1/quiz` envelope, including `revision` format. */
export function isQuizMeta(raw: unknown): raw is QuizMeta {
  if (!isObjectRecord(raw)) {
    return false;
  }
  if (
    !isNonNegativeInt(raw.dataset_version) ||
    !isNonEmptyString(raw.server_date) ||
    !isNonEmptyString(raw.server_timezone) ||
    typeof raw.revision !== 'string' ||
    !QUIZ_REVISION_RE.test(raw.revision)
  ) {
    return false;
  }
  if (raw.utc_offset !== undefined && typeof raw.utc_offset !== 'string') {
    return false;
  }
  if (raw.count !== undefined && !isNonNegativeInt(raw.count)) {
    return false;
  }
  if (raw.license_notice !== undefined && typeof raw.license_notice !== 'string') {
    return false;
  }
  if (raw.next_rollover_in_sec !== undefined && !isPositiveInt(raw.next_rollover_in_sec)) {
    return false;
  }
  if (raw.fallback_from_date !== undefined && typeof raw.fallback_from_date !== 'string') {
    return false;
  }
  return true;
}

/** Validates `QuizPrompt`. */
export function isQuizPrompt(raw: unknown): raw is QuizPrompt {
  if (!isObjectRecord(raw)) {
    return false;
  }
  if (
    !isPositiveInt(raw.id) ||
    !isNonEmptyString(raw.word) ||
    !isNonEmptyString(raw.pos) ||
    !isQuizWordDiff(raw.diff)
  ) {
    return false;
  }
  if (raw.cefr !== undefined && !isQuizCefrLevel(raw.cefr)) {
    return false;
  }
  if (raw.cefr_source !== undefined && !isCefrSource(raw.cefr_source)) {
    return false;
  }
  if (raw.ipa !== undefined && !isIpaTranscription(raw.ipa)) {
    return false;
  }
  return true;
}

/** Validates `QuizOption`, including `label === senses[label_sense_index].zh`. */
export function isQuizOption(raw: unknown): raw is QuizOption {
  if (!isObjectRecord(raw)) {
    return false;
  }
  if (
    !isPositiveInt(raw.id) ||
    !isNonEmptyString(raw.word) ||
    !isNonEmptyString(raw.label) ||
    !isNonEmptyString(raw.label_pos) ||
    !isNonNegativeInt(raw.label_sense_index) ||
    !isQuizWordDiff(raw.diff) ||
    !Array.isArray(raw.senses) ||
    raw.senses.length === 0
  ) {
    return false;
  }
  if (raw.cefr !== undefined && !isQuizCefrLevel(raw.cefr)) {
    return false;
  }
  if (raw.cefr_source !== undefined && !isCefrSource(raw.cefr_source)) {
    return false;
  }
  if (raw.ipa !== undefined && !isIpaTranscription(raw.ipa)) {
    return false;
  }
  if (raw.label_sense_index >= raw.senses.length) {
    return false;
  }
  for (const sense of raw.senses) {
    if (!isWordSense(sense)) {
      return false;
    }
  }
  const labeledSense = raw.senses[raw.label_sense_index] as WordSense;
  if (labeledSense.zh !== raw.label || labeledSense.pos !== raw.label_pos) {
    return false;
  }
  return true;
}

/**
 * Validates `QuizQuestion`: exactly 4 options with distinct IDs,
 * `answer_id === prompt.id` matching exactly one option, and
 * `prompt.pos === correctOption.label_pos`.
 */
export function isQuizQuestion(raw: unknown): raw is QuizQuestion {
  if (!isObjectRecord(raw)) {
    return false;
  }
  if (!isQuizPrompt(raw.prompt) || !isPositiveInt(raw.answer_id)) {
    return false;
  }
  if (raw.answer_id !== raw.prompt.id) {
    return false;
  }
  if (!Array.isArray(raw.options) || raw.options.length !== 4) {
    return false;
  }
  const seenIds = new Set<number>();
  let correctOption: QuizOption | null = null;
  for (const candidate of raw.options) {
    if (!isQuizOption(candidate)) {
      return false;
    }
    if (seenIds.has(candidate.id)) {
      return false;
    }
    seenIds.add(candidate.id);
    if (candidate.id === raw.answer_id) {
      correctOption = candidate;
    }
  }
  if (correctOption === null) {
    return false;
  }
  if (raw.prompt.pos !== correctOption.label_pos) {
    return false;
  }
  return true;
}

/** Validates `QuizPage`. */
export function isQuizPage(raw: unknown): raw is QuizPage {
  if (!isObjectRecord(raw)) {
    return false;
  }
  if (
    !isNonNegativeInt(raw.offset) ||
    raw.offset > QUIZ_MAX_OFFSET ||
    !isNonNegativeInt(raw.candidate_total) ||
    !isNonNegativeInt(raw.skipped)
  ) {
    return false;
  }
  if (
    raw.next_offset !== null &&
    (!isNonNegativeInt(raw.next_offset) || raw.next_offset > QUIZ_MAX_OFFSET)
  ) {
    return false;
  }
  return true;
}

/** Validates `QuizUnavailable`. */
export function isQuizUnavailable(raw: unknown): raw is QuizUnavailable {
  if (!isObjectRecord(raw)) {
    return false;
  }
  return isNonEmptyString(raw.word) && isQuizUnavailableReason(raw.reason);
}

/** Validates random-mode `data`: requires `page` and forbids `unavailable`. */
export function isQuizRandomData(raw: unknown): raw is QuizRandomData {
  if (!isObjectRecord(raw)) {
    return false;
  }
  if (hasOwn(raw, 'unavailable') || !isQuizPage(raw.page) || !Array.isArray(raw.questions)) {
    return false;
  }
  for (const question of raw.questions) {
    if (!isQuizQuestion(question)) {
      return false;
    }
  }
  return true;
}

/** Validates review-mode `data`: requires `unavailable` and forbids `page`. */
export function isQuizReviewData(raw: unknown): raw is QuizReviewData {
  if (!isObjectRecord(raw)) {
    return false;
  }
  if (
    hasOwn(raw, 'page') ||
    !Array.isArray(raw.unavailable) ||
    !Array.isArray(raw.questions)
  ) {
    return false;
  }
  for (const item of raw.unavailable) {
    if (!isQuizUnavailable(item)) {
      return false;
    }
  }
  for (const question of raw.questions) {
    if (!isQuizQuestion(question)) {
      return false;
    }
  }
  return true;
}

/** Validates a full random-mode `/api/v1/quiz` JSON envelope. */
export function isQuizRandomEnvelope(raw: unknown): raw is QuizEnvelope<QuizRandomData> {
  return isObjectRecord(raw) && isQuizMeta(raw.meta) && isQuizRandomData(raw.data);
}

/** Validates a full review-mode `/api/v1/quiz` JSON envelope. */
export function isQuizReviewEnvelope(raw: unknown): raw is QuizEnvelope<QuizReviewData> {
  return isObjectRecord(raw) && isQuizMeta(raw.meta) && isQuizReviewData(raw.data);
}

// --- Abort, Retry-After & Fetch Execution Helpers ---

function createAbortError(): Error {
  if (typeof DOMException === 'function') {
    return new DOMException('The operation was aborted.', 'AbortError');
  }
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as {name?: unknown}).name === 'AbortError'
  );
}

/** Abortable delay used for HTTP 503 exponential backoff. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      globalThis.clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, {once: true});
  });
}

function parseRetryAfterHeader(raw: string | null): {
  retryAfter: string | null;
  retryAfterSeconds: number | null;
} {
  if (raw === null) {
    return {retryAfter: null, retryAfterSeconds: null};
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return {retryAfter: null, retryAfterSeconds: null};
  }
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return {
      retryAfter: trimmed,
      retryAfterSeconds: Number.isSafeInteger(seconds) ? seconds : null,
    };
  }
  const parsedMs = Date.parse(trimmed);
  if (Number.isFinite(parsedMs)) {
    return {
      retryAfter: trimmed,
      retryAfterSeconds: Math.max(0, Math.ceil((parsedMs - Date.now()) / 1000)),
    };
  }
  return {retryAfter: trimmed, retryAfterSeconds: null};
}

async function readProblemDetail(resp: Response): Promise<string | undefined> {
  try {
    const body = (await resp.json()) as {detail?: unknown} | null;
    if (isObjectRecord(body) && typeof body.detail === 'string') {
      const trimmed = body.detail.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  } catch {
    // Non-JSON error bodies fall back to localized status messages.
  }
  return undefined;
}

async function executeQuizRequest<T extends QuizRandomData | QuizReviewData>(
  url: string,
  validateEnvelope: (raw: unknown) => raw is QuizEnvelope<T>,
  signal?: AbortSignal,
  options: QuizRequestOptions = {},
): Promise<QuizApiResult<T>> {
  const retryDelays = options.retryDelaysMs ?? DEFAULT_NOT_READY_BACKOFF_MS;
  const sleep = options.sleep ?? abortableSleep;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
    if (signal?.aborted) {
      return {kind: 'aborted'};
    }

    let resp: Response;
    try {
      resp = await fetchFn(url, {
        headers: JSON_HEADERS,
        signal,
      });
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) {
        return {kind: 'aborted'};
      }
      return {
        kind: 'error',
        message: keyedMessage('quiz.error.network'),
      };
    }

    if (signal?.aborted) {
      return {kind: 'aborted'};
    }

    if (resp.status === 409) {
      const detail = await readProblemDetail(resp);
      if (signal?.aborted) {
        return {kind: 'aborted'};
      }
      return {
        kind: 'revision-changed',
        ...(detail ? {detail} : {}),
      };
    }

    if (resp.status === 503) {
      const detail = await readProblemDetail(resp);
      if (signal?.aborted) {
        return {kind: 'aborted'};
      }
      if (attempt < retryDelays.length) {
        try {
          await sleep(retryDelays[attempt]!, signal);
        } catch (err) {
          if (signal?.aborted || isAbortError(err)) {
            return {kind: 'aborted'};
          }
          return {
            kind: 'not-ready',
            ...(detail ? {detail} : {}),
          };
        }
        if (signal?.aborted) {
          return {kind: 'aborted'};
        }
        continue;
      }
      return {
        kind: 'not-ready',
        ...(detail ? {detail} : {}),
      };
    }

    if (resp.status === 429) {
      const {retryAfter, retryAfterSeconds} = parseRetryAfterHeader(
        resp.headers.get('Retry-After'),
      );
      const detail = await readProblemDetail(resp);
      if (signal?.aborted) {
        return {kind: 'aborted'};
      }
      return {
        kind: 'rate-limited',
        retryAfter,
        retryAfterSeconds,
        ...(detail ? {detail} : {}),
      };
    }

    if (!resp.ok) {
      const detail = await readProblemDetail(resp);
      if (signal?.aborted) {
        return {kind: 'aborted'};
      }
      return {
        kind: 'error',
        status: resp.status,
        message: detail
          ? rawMessage(detail)
          : keyedMessage('quiz.error.httpStatus', {status: resp.status}),
      };
    }

    let parsed: unknown;
    try {
      parsed = await resp.json();
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) {
        return {kind: 'aborted'};
      }
      return {
        kind: 'error',
        status: resp.status,
        message: keyedMessage('quiz.error.invalidResponse'),
      };
    }

    if (signal?.aborted) {
      return {kind: 'aborted'};
    }

    if (!validateEnvelope(parsed)) {
      return {
        kind: 'error',
        status: resp.status,
        message: keyedMessage('quiz.error.invalidResponse'),
      };
    }

    return {
      kind: 'ok',
      data: parsed.data,
      meta: parsed.meta,
    };
  }

  return {kind: 'not-ready'};
}

/** Fetches one random-mode quiz page (`GET /api/v1/quiz?seed=...&diff=...&offset=...&count=...`). */
export async function fetchQuizPage(
  params: QuizPageRequest,
  signal?: AbortSignal,
  options?: QuizRequestOptions,
): Promise<QuizApiResult<QuizRandomData>> {
  const url = buildQuizPageUrl(params);
  return executeQuizRequest(url, isQuizRandomEnvelope, signal, options);
}

/** Fetches a review-mode quiz batch (`GET /api/v1/quiz?seed=...&word=...`). */
export async function fetchQuizReview(
  params: QuizReviewRequest,
  signal?: AbortSignal,
  options?: QuizRequestOptions,
): Promise<QuizApiResult<QuizReviewData>> {
  const url = buildQuizReviewUrl(params);
  return executeQuizRequest(url, isQuizReviewEnvelope, signal, options);
}

// --- Sequence-Guarded Request Runner ---

export interface QuizRequestRunner {
  readonly inFlight: ComputedRef<boolean>;
  /** Executes a quiz task, aborting any previous request and discarding stale responses. */
  run: <T>(
    task: (signal: AbortSignal) => Promise<QuizApiResult<T>>,
  ) => Promise<QuizApiResult<T>>;
  /** Runs `fetchQuizPage` under this runner's sequence & abort guard. */
  fetchPage: (
    params: QuizPageRequest,
    options?: QuizRequestOptions,
  ) => Promise<QuizApiResult<QuizRandomData>>;
  /** Runs `fetchQuizReview` under this runner's sequence & abort guard. */
  fetchReview: (
    params: QuizReviewRequest,
    options?: QuizRequestOptions,
  ) => Promise<QuizApiResult<QuizReviewData>>;
  /** Aborts any active request and invalidates its sequence token. */
  cancel: () => void;
}

/**
 * Lightweight request runner using a monotonic sequence counter plus
 * `AbortController` to abort superseded quiz calls and discard stale results.
 */
export function createQuizRequestRunner(): QuizRequestRunner {
  const inFlightState = shallowRef<boolean>(false);
  let seq = 0;
  let activeAbort: AbortController | null = null;

  function cancel(): void {
    seq += 1;
    activeAbort?.abort();
    activeAbort = null;
    inFlightState.value = false;
  }

  async function run<T>(
    task: (signal: AbortSignal) => Promise<QuizApiResult<T>>,
  ): Promise<QuizApiResult<T>> {
    const reqSeq = ++seq;
    activeAbort?.abort();
    const controller = new AbortController();
    activeAbort = controller;
    inFlightState.value = true;
    try {
      const result = await task(controller.signal);
      if (reqSeq !== seq) {
        return {kind: 'aborted'};
      }
      return result;
    } finally {
      if (reqSeq === seq) {
        activeAbort = null;
        inFlightState.value = false;
      }
    }
  }

  function fetchPage(
    params: QuizPageRequest,
    options?: QuizRequestOptions,
  ): Promise<QuizApiResult<QuizRandomData>> {
    const url = buildQuizPageUrl(params);
    return run((signal) => executeQuizRequest(url, isQuizRandomEnvelope, signal, options));
  }

  function fetchReview(
    params: QuizReviewRequest,
    options?: QuizRequestOptions,
  ): Promise<QuizApiResult<QuizReviewData>> {
    const url = buildQuizReviewUrl(params);
    return run((signal) => executeQuizRequest(url, isQuizReviewEnvelope, signal, options));
  }

  if (getCurrentScope()) {
    onScopeDispose(cancel);
  }

  return {
    inFlight: computed(() => inFlightState.value),
    run,
    fetchPage,
    fetchReview,
    cancel,
  };
}
