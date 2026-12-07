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
import {
  keyedMessage,
  rawMessage,
  renderUiMessage,
  type UiMessage,
} from './ui_message';

const DEFAULT_TTL_SECONDS = 300;
const JSON_HEADERS = {Accept: 'application/json'} as const;
const VALID_RANGE_SET: ReadonlySet<string> = new Set<string>(STATS_RANGES);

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
  /** True while any request is in flight; previous `data` remains visible. */
  loading: Ref<boolean>;
  /** True only while the very first load is in flight and no `data` exists yet. */
  initialLoading: ComputedRef<boolean>;
  /** Locale-independent error descriptor (`UiMessage`). */
  error: Ref<UiMessage | null>;
  /** Localized error text derived from `error`. */
  errorMessage: ComputedRef<string>;
  range: Ref<StatsRange>;
  setRange: (nextRange: string) => Promise<void>;
  retry: () => Promise<void>;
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

function getFreshCacheEntry(range: StatsRange): StatsCacheEntry | null {
  const entry = rangeCache.get(range);
  if (!entry) {
    return null;
  }
  if (Date.now() < entry.expiresAt) {
    return entry;
  }
  rangeCache.delete(range);
  return null;
}

function resolveTtlMs(payload: StatsPayload): number {
  const raw = payload.usage.refresh_interval_seconds;
  const seconds =
    typeof raw === 'number' && Number.isFinite(raw) && raw > 0
      ? raw
      : DEFAULT_TTL_SECONDS;
  return seconds * 1000;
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

/**
 * Creates a reactive controller for `/api/v1/stats?range=<r>`.
 * Reuses fresh module-level cached entries per range without issuing requests.
 */
export function useStats(
  initialRange?: string,
  options: UseStatsOptions = {},
): StatsController {
  const range = ref<StatsRange>(normalizeStatsRange(initialRange));
  const data = ref<StatsPayload | null>(null);
  const meta = ref<ResponseMeta | null>(null);
  const loading = ref<boolean>(false);
  const error = ref<UiMessage | null>(null);

  const initialLoading = computed<boolean>(
    () => loading.value && data.value === null,
  );
  const errorMessage = computed<string>(() => renderUiMessage(error.value));

  let requestSeq = 0;
  let activeAbort: AbortController | null = null;

  function abortActiveRequest(): void {
    requestSeq += 1;
    activeAbort?.abort();
    activeAbort = null;
    loading.value = false;
  }

  async function fetchRange(targetRange: StatsRange): Promise<void> {
    const reqSeq = ++requestSeq;
    activeAbort?.abort();
    const controller = new AbortController();
    activeAbort = controller;
    loading.value = true;
    error.value = null;

    try {
      const resp = await fetch(
        `/api/v1/stats?range=${encodeURIComponent(targetRange)}`,
        {
          headers: JSON_HEADERS,
          signal: controller.signal,
        },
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
        error.value = detail
          ? rawMessage(detail)
          : keyedMessage('stats.error.loadFailed', {status: resp.status});
        return;
      }

      const envelope = (await resp.json().catch(() => null)) as
        | Partial<ApiEnvelope<unknown>>
        | null;
      if (reqSeq !== requestSeq) {
        return;
      }

      if (!isStatsPayload(envelope?.data)) {
        error.value = keyedMessage('stats.error.badResponse');
        return;
      }

      const payload = envelope.data;
      const responseMeta = isObjectRecord(envelope.meta)
        ? (envelope.meta as unknown as ResponseMeta)
        : null;

      rangeCache.set(targetRange, {
        data: payload,
        meta: responseMeta,
        expiresAt: Date.now() + resolveTtlMs(payload),
      });

      data.value = payload;
      meta.value = responseMeta;
      error.value = null;
    } catch {
      if (reqSeq === requestSeq) {
        error.value = keyedMessage('stats.error.network');
      }
    } finally {
      if (reqSeq === requestSeq) {
        loading.value = false;
        activeAbort = null;
      }
    }
  }

  async function setRange(nextRange: string): Promise<void> {
    if (!isStatsRange(nextRange)) {
      return;
    }
    range.value = nextRange;
    const cached = getFreshCacheEntry(nextRange);
    if (cached !== null) {
      abortActiveRequest();
      data.value = cached.data;
      meta.value = cached.meta;
      error.value = null;
      return;
    }
    await fetchRange(nextRange);
  }

  async function retry(): Promise<void> {
    await fetchRange(range.value);
  }

  if (options.immediate !== false) {
    const cached = getFreshCacheEntry(range.value);
    if (cached !== null) {
      data.value = cached.data;
      meta.value = cached.meta;
    } else {
      void fetchRange(range.value);
    }
  }

  if (getCurrentScope()) {
    onScopeDispose(abortActiveRequest);
  }

  return {
    data,
    meta,
    loading,
    initialLoading,
    error,
    errorMessage,
    range,
    setRange,
    retry,
  };
}
