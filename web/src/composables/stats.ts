/**
 * @fileoverview Reactive data composable for `GET /api/v1/stats`.
 * Maintains a module-level TTL cache keyed by `StatsRange`, guards concurrent
 * range switches with a sequence counter + AbortController, and never polls.
 */

import {
  computed,
  getCurrentScope,
  onScopeDispose,
  ref,
  type ComputedRef,
  type Ref,
} from 'vue';
import {
  DEFAULT_STATS_RANGE,
  STATS_RANGES,
  type ApiEnvelope,
  type ResponseMeta,
  type StatsPayload,
  type StatsRange,
} from '../types';
import type {MessageKey} from './i18n';
import {
  keyedMessage,
  rawMessage,
  renderUiMessage,
  type UiMessage,
} from './ui_message';

const DEFAULT_TTL_SECONDS = 300;
const EXPIRY_GRACE_MS = 30_000;
const MIN_CACHE_TTL_MS = 30_000;
const JSON_HEADERS = {Accept: 'application/json'} as const;
const VALID_RANGE_SET: ReadonlySet<string> = new Set<string>(STATS_RANGES);

/** Localized display label keys for every supported `StatsRange`. */
export const STATS_RANGE_LABEL_KEYS: Readonly<Record<StatsRange, MessageKey>> = {
  '24h': 'stats.range.24h',
  '3d': 'stats.range.3d',
  '7d': 'stats.range.7d',
  '14d': 'stats.range.14d',
  '30d': 'stats.range.30d',
  '90d': 'stats.range.90d',
  '180d': 'stats.range.180d',
  '1y': 'stats.range.1y',
  today: 'stats.range.today',
  week: 'stats.range.week',
  month: 'stats.range.month',
  year: 'stats.range.year',
};

interface StatsCacheEntry {
  data: StatsPayload;
  meta: ResponseMeta | null;
  expiresAt: number;
}

const rangeCache = new Map<StatsRange, StatsCacheEntry>();

/** Options controlling initial behavior of `useStats`. */
export interface UseStatsOptions {
  /** Whether to immediately load the initial range (default `true`). */
  immediate?: boolean;
}

/** Reactive state and actions exposed by `useStats`. */
export interface StatsController {
  data: Ref<StatsPayload | null>;
  meta: Ref<ResponseMeta | null>;
  /** True while a foreground load/switch is in flight; previous `data` remains visible. */
  loading: Ref<boolean>;
  /** True while a background revalidation of expired cached data is in flight. */
  revalidating: Ref<boolean>;
  /** True only while the very first load is in flight and no `data` exists yet. */
  initialLoading: ComputedRef<boolean>;
  /** Locale-independent error descriptor (`UiMessage`). */
  error: Ref<UiMessage | null>;
  /** Localized error text derived from `error`. */
  errorMessage: ComputedRef<string>;
  /** Active selector range (reverts to `loadedRange` if a switch fails). */
  range: Ref<StatsRange>;
  /** Range of the currently displayed `data`, or `null` before first load. */
  loadedRange: Ref<StatsRange | null>;
  /** Range whose fetch most recently failed, so alerts and `retry()` target it. */
  failedRange: Ref<StatsRange | null>;
  setRange: (nextRange: string) => Promise<void>;
  retry: () => Promise<void>;
  revalidateIfExpired: () => Promise<void>;
}

/** Type guard verifying whether `value` is a supported `StatsRange`. */
export function isStatsRange(value: unknown): value is StatsRange {
  return typeof value === 'string' && VALID_RANGE_SET.has(value);
}

/** Returns `value` when it is a valid `StatsRange`, else `DEFAULT_STATS_RANGE`. */
export function normalizeStatsRange(value: unknown): StatsRange {
  return isStatsRange(value) ? value : DEFAULT_STATS_RANGE;
}

/** Clears the module-level stats response cache (primarily for tests). */
export function clearStatsCache(): void {
  rangeCache.clear();
}

function isEntryFresh(entry: StatsCacheEntry): boolean {
  return Date.now() < entry.expiresAt;
}

function resolveTtlMs(payload: StatsPayload): number {
  const raw = payload.usage.refresh_interval_seconds;
  const seconds =
    typeof raw === 'number' && Number.isFinite(raw) && raw > 0
      ? raw
      : DEFAULT_TTL_SECONDS;
  return seconds * 1000;
}

function resolveServerNowMs(
  resp: Response,
  generatedAtMs: number,
  nowMs: number,
): number {
  const dateHeader = resp.headers?.get?.('Date');
  if (!dateHeader) {
    return nowMs;
  }
  const dateMs = Date.parse(dateHeader);
  if (Number.isNaN(dateMs)) {
    return nowMs;
  }
  const ageHeader = resp.headers?.get?.('Age');
  const parsedAge =
    ageHeader !== null && ageHeader !== undefined && ageHeader.trim() !== ''
      ? Number(ageHeader)
      : 0;
  const ageMs = Number.isFinite(parsedAge) && parsedAge > 0 ? parsedAge * 1000 : 0;
  const serverNowMs = dateMs + ageMs;
  // Ignore stale or bogus Date headers that predate the snapshot itself.
  if (serverNowMs < generatedAtMs - EXPIRY_GRACE_MS) {
    return nowMs;
  }
  return serverNowMs;
}

function computeExpiresAt(
  payload: StatsPayload,
  resp: Response,
  nowMs: number,
): number {
  const intervalMs = resolveTtlMs(payload);
  const maxRemainingMs = intervalMs + EXPIRY_GRACE_MS;
  const generatedAtMs = Date.parse(payload.usage.generated_at);
  if (Number.isNaN(generatedAtMs)) {
    return nowMs + intervalMs;
  }
  const serverNowMs = resolveServerNowMs(resp, generatedAtMs, nowMs);
  const rawRemainingMs = generatedAtMs + intervalMs + EXPIRY_GRACE_MS - serverNowMs;
  const clampedRemainingMs = Math.max(
    MIN_CACHE_TTL_MS,
    Math.min(maxRemainingMs, rawRemainingMs),
  );
  return nowMs + clampedRemainingMs;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStatsPayload(raw: unknown): raw is StatsPayload {
  if (!isObjectRecord(raw)) {
    return false;
  }
  return isObjectRecord(raw.corpus) && isObjectRecord(raw.usage);
}

interface FetchRangeOptions {
  /** Bypass browser HTTP max-age cache so origin validates ETag / returns fresh snapshot. */
  revalidate?: boolean;
  /** Keep displayed cached data without dimming UI or showing intrusive error banners. */
  background?: boolean;
}

/**
 * Creates a reactive controller for `/api/v1/stats?range=<r>`.
 * Reuses fresh module-level cached entries per range without issuing requests,
 * and revalidates expired entries in the background on revisit or tab focus.
 */
export function useStats(
  initialRange?: string,
  options: UseStatsOptions = {},
): StatsController {
  const range = ref<StatsRange>(normalizeStatsRange(initialRange));
  const loadedRange = ref<StatsRange | null>(null);
  const failedRange = ref<StatsRange | null>(null);
  const data = ref<StatsPayload | null>(null);
  const meta = ref<ResponseMeta | null>(null);
  const loading = ref<boolean>(false);
  const revalidating = ref<boolean>(false);
  const error = ref<UiMessage | null>(null);

  const initialLoading = computed<boolean>(
    () => loading.value && data.value === null,
  );
  const errorMessage = computed<string>(() => renderUiMessage(error.value));

  let requestSeq = 0;
  let activeAbort: AbortController | null = null;
  let activeRange: StatsRange | null = null;
  let activePromise: Promise<void> | null = null;

  function abortActiveRequest(): void {
    requestSeq += 1;
    activeAbort?.abort();
    activeAbort = null;
    activeRange = null;
    activePromise = null;
    loading.value = false;
    revalidating.value = false;
  }

  function applyFailure(targetRange: StatsRange, msg: UiMessage, isBackground: boolean): void {
    if (isBackground) {
      return;
    }
    error.value = msg;
    failedRange.value = targetRange;
    if (data.value !== null && loadedRange.value !== null) {
      range.value = loadedRange.value;
    }
  }

  function fetchRange(
    targetRange: StatsRange,
    fetchOptions: FetchRangeOptions = {},
  ): Promise<void> {
    if (activeAbort !== null && activeRange === targetRange && activePromise !== null) {
      return activePromise;
    }

    const reqSeq = ++requestSeq;
    activeAbort?.abort();
    const controller = new AbortController();
    activeAbort = controller;
    activeRange = targetRange;

    const isBackground = Boolean(fetchOptions.background && data.value !== null);
    loading.value = !isBackground;
    revalidating.value = isBackground;
    if (!isBackground) {
      error.value = null;
      failedRange.value = null;
    }

    const promise = (async () => {
      try {
        const fetchInit: RequestInit = {
          headers: JSON_HEADERS,
          signal: controller.signal,
          ...(fetchOptions.revalidate ? {cache: 'no-cache'} : {}),
        };
        const resp = await fetch(
          `/api/v1/stats.json?range=${encodeURIComponent(targetRange)}`,
          fetchInit,
        );
        if (reqSeq !== requestSeq) {
          return;
        }

        if (!resp.ok) {
          const body = (await resp.json().catch(() => null)) as {detail?: unknown} | null;
          if (reqSeq !== requestSeq) {
            return;
          }
          const detail =
            typeof body?.detail === 'string' && body.detail.trim().length > 0
              ? body.detail.trim()
              : '';
          applyFailure(
            targetRange,
            detail
              ? rawMessage(detail)
              : keyedMessage('stats.error.loadFailed', {status: resp.status}),
            isBackground,
          );
          return;
        }

        const envelope = (await resp.json().catch(() => null)) as
          | Partial<ApiEnvelope<unknown>>
          | null;
        if (reqSeq !== requestSeq) {
          return;
        }

        if (!isStatsPayload(envelope?.data)) {
          applyFailure(
            targetRange,
            keyedMessage('stats.error.badResponse'),
            isBackground,
          );
          return;
        }

        const payload = envelope.data;
        const responseMeta = isObjectRecord(envelope.meta)
          ? (envelope.meta as unknown as ResponseMeta)
          : null;
        const resolvedRange = payload.usage.summary?.range ?? targetRange;

        rangeCache.set(targetRange, {
          data: payload,
          meta: responseMeta,
          expiresAt: computeExpiresAt(payload, resp, Date.now()),
        });

        data.value = payload;
        meta.value = responseMeta;
        loadedRange.value = resolvedRange;
        if (!isBackground) {
          range.value = targetRange;
          error.value = null;
          failedRange.value = null;
        } else if (failedRange.value === targetRange) {
          error.value = null;
          failedRange.value = null;
        }
      } catch {
        if (reqSeq === requestSeq) {
          applyFailure(
            targetRange,
            keyedMessage('stats.error.network'),
            isBackground,
          );
        }
      } finally {
        if (reqSeq === requestSeq) {
          loading.value = false;
          revalidating.value = false;
          activeAbort = null;
          activeRange = null;
          activePromise = null;
        }
      }
    })();

    activePromise = promise;
    return promise;
  }

  async function setRange(nextRange: string): Promise<void> {
    if (!isStatsRange(nextRange)) {
      return;
    }
    if (activeAbort !== null && activeRange === nextRange && activePromise !== null) {
      range.value = nextRange;
      await activePromise;
      return;
    }
    range.value = nextRange;
    const cached = rangeCache.get(nextRange);
    if (cached !== undefined) {
      if (isEntryFresh(cached)) {
        abortActiveRequest();
        data.value = cached.data;
        meta.value = cached.meta;
        loadedRange.value = cached.data.usage.summary?.range ?? nextRange;
        error.value = null;
        failedRange.value = null;
        return;
      }
      data.value = cached.data;
      meta.value = cached.meta;
      loadedRange.value = cached.data.usage.summary?.range ?? nextRange;
      error.value = null;
      failedRange.value = null;
      await fetchRange(nextRange, {revalidate: true, background: true});
      return;
    }
    await fetchRange(nextRange);
  }

  async function retry(): Promise<void> {
    const target = failedRange.value ?? range.value;
    range.value = target;
    await fetchRange(target, {revalidate: true});
  }

  async function revalidateIfExpired(): Promise<void> {
    if (activeAbort !== null || data.value === null) {
      return;
    }
    const target = loadedRange.value ?? range.value;
    const cached = rangeCache.get(target);
    if (cached !== undefined && !isEntryFresh(cached)) {
      await fetchRange(target, {revalidate: true, background: true});
    }
  }

  function onVisibilityChange(): void {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      void revalidateIfExpired();
    }
  }

  if (options.immediate !== false) {
    const cached = rangeCache.get(range.value);
    if (cached !== undefined) {
      data.value = cached.data;
      meta.value = cached.meta;
      loadedRange.value = cached.data.usage.summary?.range ?? range.value;
      if (!isEntryFresh(cached)) {
        void fetchRange(range.value, {revalidate: true, background: true});
      }
    } else {
      void fetchRange(range.value);
    }
  }

  if (getCurrentScope()) {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    onScopeDispose(() => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      abortActiveRequest();
    });
  }

  return {
    data,
    meta,
    loading,
    revalidating,
    initialLoading,
    error,
    errorMessage,
    range,
    loadedRange,
    failedRange,
    setRange,
    retry,
    revalidateIfExpired,
  };
}
