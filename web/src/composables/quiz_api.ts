/**
 * @fileoverview Stateless client for `GET /api/v1/quiz` (random deck paging and
 * wrong-word review batches), with strict runtime contract validation, bounded
 * exponential backoff for HTTP 503, and a sequence-guarded request runner for
 * discarding superseded responses.
 */

import {computed, getCurrentScope, onScopeDispose, shallowRef, type ComputedRef} from 'vue';
import {
  QUIZ_UNAVAILABLE_REASONS,
  type QuizDiff,
  type QuizEnvelope,
  type QuizExamTag,
  type QuizMeta,
  type QuizPage,
  type QuizRandomData,
  type QuizReviewData,
  type QuizUnavailable,
  type QuizUnavailableReason,
} from '../quiz_types';
import {
  buildQuizReviewBatches,
  isQuizOption,
  isQuizPrompt,
  isQuizQuestion,
  isValidQuizHeadword,
  isValidQuizRevision,
  normalizeQuizExamTag,
  QUIZ_MAX_OFFSET,
  QUIZ_MAX_REVIEW_WORDS,
  QUIZ_MAX_WORD_CODE_POINTS,
  QUIZ_MIN_REVIEW_WORDS,
  QUIZ_SEED_RE,
  sanitizeReviewWords,
} from './quiz_validation';
import {keyedMessage, rawMessage, type UiMessage} from './ui_message';

export {
  buildQuizReviewBatches,
  isQuizOption,
  isQuizPrompt,
  isQuizQuestion,
  isValidQuizHeadword,
  isValidQuizRevision,
  QUIZ_MAX_OFFSET,
  QUIZ_MAX_REVIEW_WORDS,
  QUIZ_MAX_WORD_CODE_POINTS,
  QUIZ_MIN_REVIEW_WORDS,
  QUIZ_SEED_RE,
  sanitizeReviewWords,
};

const QUIZ_API_PATH = '/api/v1/quiz';
const JSON_HEADERS = {Accept: 'application/json'} as const;

export const QUIZ_MIN_COUNT = 1;
export const QUIZ_MAX_COUNT = 10;

/** Default retry schedule (ms) when the server returns HTTP 503 Dataset Not Ready. */
export const DEFAULT_NOT_READY_BACKOFF_MS: readonly number[] = [500, 1000, 2000] as const;

const VALID_UNAVAILABLE_REASONS: ReadonlySet<string> = new Set<string>(QUIZ_UNAVAILABLE_REASONS);

// --- Request & Result Types ---

/** Query parameters for random-mode `GET /api/v1/quiz`. */
export interface QuizPageRequest {
  seed: string;
  diff: QuizDiff;
  offset: number;
  count: number;
  revision?: string;
  /** Optional single exam word-list filter (random mode only). */
  tag?: QuizExamTag;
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
  if (!isValidQuizRevision(revision)) {
    throw new Error('Quiz revision must be q1.<uint64> with no leading zeros');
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
  let canonicalTag: QuizExamTag | null = null;
  if (params.tag !== undefined) {
    canonicalTag = normalizeQuizExamTag(params.tag);
    if (!canonicalTag) {
      throw new Error('Quiz tag must be a supported exam word-list code');
    }
  }

  const query = new URLSearchParams();
  query.set('seed', params.seed);
  query.set('diff', String(params.diff));
  query.set('offset', String(params.offset));
  query.set('count', String(params.count));
  if (params.revision !== undefined) {
    query.set('revision', params.revision);
  }
  if (canonicalTag !== null) {
    query.set('tag', canonicalTag);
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
    if (typeof word !== 'string' || word.length === 0) {
      throw new Error('Quiz review word must be a non-empty headword');
    }
    if (!isValidQuizHeadword(word)) {
      throw new Error(
        `Quiz review word must be 1–${QUIZ_MAX_WORD_CODE_POINTS} well-formed Unicode code points`,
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

function isQuizUnavailableReason(value: unknown): value is QuizUnavailableReason {
  return typeof value === 'string' && VALID_UNAVAILABLE_REASONS.has(value);
}

/** Validates `meta` in a `/api/v1/quiz` envelope, including `revision` range. */
export function isQuizMeta(raw: unknown): raw is QuizMeta {
  if (!isObjectRecord(raw)) {
    return false;
  }
  if (
    !isNonNegativeInt(raw.dataset_version) ||
    !isNonEmptyString(raw.server_date) ||
    !isNonEmptyString(raw.server_timezone) ||
    !isValidQuizRevision(raw.revision)
  ) {
    return false;
  }
  if (raw.utc_offset !== undefined && typeof raw.utc_offset !== 'string') {
    return false;
  }
  if (raw.count !== undefined && !isPositiveInt(raw.count)) {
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

/** Validates `QuizPage` shape only; request-relative cursor checks run in `fetchQuizPage`. */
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

// Tolerant reader: validate strictly what we consume and ignore extra/unknown fields so additive server changes stay compatible.

/** Validates a full random-mode `/api/v1/quiz` JSON envelope. */
export function isQuizRandomEnvelope(raw: unknown): raw is QuizEnvelope<QuizRandomData> {
  if (!isObjectRecord(raw) || !isQuizMeta(raw.meta) || !isQuizRandomData(raw.data)) {
    return false;
  }
  if (raw.meta.count !== undefined && raw.meta.count !== raw.data.questions.length) {
    return false;
  }
  return true;
}

/** Validates a full review-mode `/api/v1/quiz` JSON envelope. */
export function isQuizReviewEnvelope(raw: unknown): raw is QuizEnvelope<QuizReviewData> {
  if (!isObjectRecord(raw) || !isQuizMeta(raw.meta) || !isQuizReviewData(raw.data)) {
    return false;
  }
  if (raw.meta.count !== undefined && raw.meta.count !== raw.data.questions.length) {
    return false;
  }
  return true;
}

function matchesQuizPageRequest(req: QuizPageRequest, data: QuizRandomData): boolean {
  const {page, questions} = data;
  if (page.offset !== req.offset) {
    return false;
  }
  const scanned = questions.length + page.skipped;
  if (scanned > req.count) {
    return false;
  }
  if (req.offset >= page.candidate_total) {
    return scanned === 0 && page.next_offset === null;
  }
  if (scanned < 1 || req.offset + scanned > page.candidate_total) {
    return false;
  }
  const expectedNextOffset =
    req.offset + scanned === page.candidate_total ? null : req.offset + scanned;
  return page.next_offset === expectedNextOffset;
}

function matchesQuizReviewRequest(req: QuizReviewRequest, data: QuizReviewData): boolean {
  const indexByWord = new Map<string, number>();
  for (let i = 0; i < req.words.length; i += 1) {
    indexByWord.set(req.words[i]!, i);
  }
  const seen = new Set<string>();
  let lastQuestionIndex = -1;
  for (const question of data.questions) {
    const word = question.prompt.word;
    const reqIndex = indexByWord.get(word);
    if (reqIndex === undefined || seen.has(word) || reqIndex <= lastQuestionIndex) {
      return false;
    }
    seen.add(word);
    lastQuestionIndex = reqIndex;
  }
  for (const item of data.unavailable) {
    const word = item.word;
    if (!indexByWord.has(word) || seen.has(word)) {
      return false;
    }
    seen.add(word);
  }
  return seen.size === req.words.length;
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

function buildInvalidRequestResult<T>(err: unknown): QuizApiResult<T> {
  return {
    kind: 'error',
    message: rawMessage(err instanceof Error ? err.message : 'Invalid quiz request'),
  };
}

async function executeQuizRequest<T extends QuizRandomData | QuizReviewData>(
  url: string,
  validateEnvelope: (raw: unknown) => raw is QuizEnvelope<T>,
  matchesRequest: (data: T) => boolean,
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

    if (!validateEnvelope(parsed) || !matchesRequest(parsed.data)) {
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
  let url: string;
  try {
    url = buildQuizPageUrl(params);
  } catch (err) {
    return buildInvalidRequestResult(err);
  }
  return executeQuizRequest(
    url,
    isQuizRandomEnvelope,
    (data) => matchesQuizPageRequest(params, data),
    signal,
    options,
  );
}

/** Fetches a review-mode quiz batch (`GET /api/v1/quiz?seed=...&word=...`). */
export async function fetchQuizReview(
  params: QuizReviewRequest,
  signal?: AbortSignal,
  options?: QuizRequestOptions,
): Promise<QuizApiResult<QuizReviewData>> {
  let url: string;
  try {
    url = buildQuizReviewUrl(params);
  } catch (err) {
    return buildInvalidRequestResult(err);
  }
  return executeQuizRequest(
    url,
    isQuizReviewEnvelope,
    (data) => matchesQuizReviewRequest(params, data),
    signal,
    options,
  );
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
    let url: string;
    try {
      url = buildQuizPageUrl(params);
    } catch (err) {
      return Promise.resolve(buildInvalidRequestResult(err));
    }
    return run((signal) =>
      executeQuizRequest(
        url,
        isQuizRandomEnvelope,
        (data) => matchesQuizPageRequest(params, data),
        signal,
        options,
      ),
    );
  }

  function fetchReview(
    params: QuizReviewRequest,
    options?: QuizRequestOptions,
  ): Promise<QuizApiResult<QuizReviewData>> {
    let url: string;
    try {
      url = buildQuizReviewUrl(params);
    } catch (err) {
      return Promise.resolve(buildInvalidRequestResult(err));
    }
    return run((signal) =>
      executeQuizRequest(
        url,
        isQuizReviewEnvelope,
        (data) => matchesQuizReviewRequest(params, data),
        signal,
        options,
      ),
    );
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
