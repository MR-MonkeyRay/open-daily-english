/**
 * @fileoverview Unit tests for `useStats` (`stats.ts`): range validation,
 * module-level per-range TTL cache, sequence/abort ordering, and RFC 9457 error mapping.
 */

import {effectScope} from 'vue';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {ApiEnvelope, StatsPayload, StatsRange} from '../types';
import {initLocalePreference, LOCALE_STORAGE_KEY, setLocale} from './i18n';
import {
  clearStatsCache,
  isStatsRange,
  normalizeStatsRange,
  useStats,
} from './stats';

function makeStatsPayload(
  range: StatsRange,
  overrides: {
    refreshInterval?: number;
    totalRequests?: number;
    generatedAt?: string;
  } = {},
): StatsPayload {
  return {
    corpus: {
      dataset_version: 42,
      updated_at: '2026-12-04T09:00:00Z',
      word_count: 770609,
      example_count: 27616,
      quote_count: 1200,
      daily_pool_word_count: 8056,
      cefr_levels: [{name: 'B1', count: 320}],
      pos_list: [{name: 'n', count: 650}],
      tags: [{name: 'cet4', count: 220}],
      quote_categories: [{name: 'learning', count: 120}],
      ngsl_tiers: [{name: 'NGSL', count: 300}, {name: 'unlisted', count: 700}],
      collins_stars: [{name: '0', count: 850}, {name: '3', count: 150}],
      word_length_buckets: [
        {name: '1-4', count: 230},
        {name: '5-8', count: 510},
        {name: '9-12', count: 200},
        {name: '13+', count: 60},
      ],
    },
    editions: {
      total: 186,
      first_date: '2026-06-04',
      latest_date: '2026-12-06',
      recent: [{date: '2026-12-06', word: 'serendipity', cefr: 'C1'}],
    },
    usage: {
      enabled: true,
      generated_at: overrides.generatedAt ?? '2026-12-06T10:00:00+08:00',
      refresh_interval_seconds: overrides.refreshInterval ?? 600,
      persistence: 'file',
      since: '2026-11-20T15:00:00+08:00',
      today_requests: 432,
      summary: {
        range,
        timezone: 'Asia/Shanghai',
        granularity: range === '24h' || range === '3d' || range === 'today' ? 'hour' : 'day',
        start: '2026-11-30T00:00:00+08:00',
        end: '2026-12-06T10:00:00+08:00',
        total_requests: overrides.totalRequests ?? 12840,
        previous_total_requests: 11020,
        previous_start: '2026-11-23T00:00:00+08:00',
        previous_end: '2026-11-29T10:00:00+08:00',
        series: [
          {t: '2026-11-30', count: null},
          {t: '2026-12-01', count: 1200},
        ],
        hour_of_day: Array.from({length: 24}, (_, i) => i * 2),
        by_endpoint: [{name: 'random_words', count: 620}],
        by_format: [{name: 'json', count: 1020}],
        hot_filters: {
          cefr: [{name: 'B1', count: 150}],
          tags: [{name: 'cet4', count: 90}],
        },
        hot_words: [{name: 'serendipity', count: 57, cefr: 'C1'}],
      },
    },
  };
}

function makeStatsResponse(
  range: StatsRange,
  overrides: {
    refreshInterval?: number;
    totalRequests?: number;
    generatedAt?: string;
    headers?: Record<string, string>;
  } = {},
): Response {
  const envelope: ApiEnvelope<StatsPayload> = {
    data: makeStatsPayload(range, overrides),
    meta: {
      dataset_version: 42,
      server_date: '2026-12-06',
      server_timezone: 'Asia/Shanghai',
    },
  };
  return new Response(JSON.stringify(envelope), {
    status: 200,
    headers: {'Content-Type': 'application/json', ...overrides.headers},
  });
}

describe('useStats composable', () => {
  beforeEach(() => {
    clearStatsCache();
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    Object.defineProperty(navigator, 'languages', {configurable: true, value: ['zh-CN']});
    Object.defineProperty(navigator, 'language', {configurable: true, value: 'zh-CN'});
    initLocalePreference();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-06T10:00:00+08:00'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    clearStatsCache();
  });

  it('validates range against STATS_RANGES and defaults invalid initial ranges to 7d', async () => {
    expect(isStatsRange('7d')).toBe(true);
    expect(isStatsRange('year')).toBe(true);
    expect(isStatsRange('2y')).toBe(false);
    expect(isStatsRange('')).toBe(false);
    expect(normalizeStatsRange('30d')).toBe('30d');
    expect(normalizeStatsRange('bogus')).toBe('7d');

    const fetchMock = vi.fn<(input: string | URL | Request) => Promise<Response>>(
      async () => makeStatsResponse('7d'),
    );
    vi.stubGlobal('fetch', fetchMock);

    const stats = useStats('invalid-range');
    expect(stats.range.value).toBe('7d');
    await vi.waitFor(() => expect(stats.loading.value).toBe(false));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toBe('/api/v1/stats?range=7d');

    // Invalid setRange call is ignored without network activity.
    await stats.setRange('not-a-range');
    expect(stats.range.value).toBe('7d');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('caches per range for refresh_interval_seconds and falls back to 300s when unset', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string> | undefined;
      expect(headers?.Accept).toBe('application/json');
      const r = new URL(String(input), 'http://localhost').searchParams.get('range') as StatsRange;
      if (r === '7d') {
        return makeStatsResponse('7d', {refreshInterval: 600, totalRequests: 700});
      }
      if (r === '30d') {
        return makeStatsResponse('30d', {refreshInterval: 0, totalRequests: 3000});
      }
      return makeStatsResponse(r);
    });
    vi.stubGlobal('fetch', fetchMock);

    const stats = useStats('7d');
    expect(stats.initialLoading.value).toBe(true);
    await vi.waitFor(() => expect(stats.loading.value).toBe(false));
    expect(stats.initialLoading.value).toBe(false);
    expect(stats.data.value?.usage.summary?.total_requests).toBe(700);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Switching to 30d fetches once; returning to 7d within 600s reuses cache.
    await stats.setRange('30d');
    expect(stats.data.value?.usage.summary?.total_requests).toBe(3000);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // 30d had refresh_interval_seconds=0 -> falls back to 300s + 30s grace.
    vi.advanceTimersByTime(329_000);
    await stats.setRange('7d');
    expect(stats.data.value?.usage.summary?.total_requests).toBe(700);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await stats.setRange('30d');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // After 331s total, 30d expires and revalidates with cache:'no-cache', while 7d is still fresh (630s).
    vi.advanceTimersByTime(2_000);
    await stats.setRange('30d');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[2]![1]?.cache).toBe('no-cache');

    await stats.setRange('7d');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // After 631s total, 7d expires and revalidates with cache:'no-cache'.
    vi.advanceTimersByTime(300_000);
    await stats.setRange('7d');
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls[3]![1]?.cache).toBe('no-cache');

    // Another composable instance shares the module-level cache synchronously.
    // Even if the snapshot was stale at receipt, the 30s floor keeps it fresh briefly.
    const second = useStats('7d');
    expect(second.loading.value).toBe(false);
    expect(second.data.value?.usage.summary?.total_requests).toBe(700);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('bases expiry on snapshot generated_at + grace, enforces 30s floor for stale-at-receipt, and corrects clock skew from Date/Age headers', async () => {
    // 1. Stale-at-receipt snapshot (generated 12 min before now, 600s interval): floor is 30s, not 600s.
    let callNum = 0;
    const fetchMock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => {
      void _input;
      void _init;
      callNum += 1;
      return makeStatsResponse('7d', {
        refreshInterval: 600,
        generatedAt: callNum === 1 ? '2026-12-06T09:48:00+08:00' : '2026-12-06T10:00:30+08:00',
        totalRequests: callNum === 1 ? 100 : 200,
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const stats = useStats('7d');
    await vi.waitFor(() => expect(stats.data.value?.usage.summary?.total_requests).toBe(100));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Within 30s floor: no revalidation.
    vi.advanceTimersByTime(29_000);
    await stats.revalidateIfExpired();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Past 30s floor: revalidates with cache:'no-cache'.
    vi.advanceTimersByTime(2_000);
    await stats.revalidateIfExpired();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]![1]?.cache).toBe('no-cache');
    expect(stats.data.value?.usage.summary?.total_requests).toBe(200);

    // 2. Client clock 1 hour fast vs server Date header: uses Date to measure true remaining lifetime.
    clearStatsCache();
    vi.setSystemTime(new Date('2026-12-06T11:04:00+08:00')); // client 1h fast
    const skewFetch = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => {
      void _input;
      void _init;
      return makeStatsResponse('30d', {
        refreshInterval: 600,
        generatedAt: '2026-12-06T10:00:00+08:00',
        headers: {
          Date: new Date('2026-12-06T10:04:00+08:00').toUTCString(),
        },
        totalRequests: 500,
      });
    });
    vi.stubGlobal('fetch', skewFetch);

    const skewed = useStats('30d');
    await vi.waitFor(() => expect(skewed.data.value?.usage.summary?.total_requests).toBe(500));
    // Remaining = (10:00 + 630s) - 10:04 = 390s.
    vi.advanceTimersByTime(389_000);
    await skewed.revalidateIfExpired();
    expect(skewFetch).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2_000);
    await skewed.revalidateIfExpired();
    expect(skewFetch).toHaveBeenCalledTimes(2);
    expect(skewFetch.mock.calls[1]![1]?.cache).toBe('no-cache');

    // 3. Date + Age header reflects proxy cache age accurately.
    clearStatsCache();
    vi.setSystemTime(new Date('2026-12-06T10:05:00+08:00'));
    const ageFetch = vi.fn(async () =>
      makeStatsResponse('today', {
        refreshInterval: 600,
        generatedAt: '2026-12-06T10:00:00+08:00',
        headers: {
          Date: new Date('2026-12-06T10:01:00+08:00').toUTCString(),
          Age: '240', // serverNow = 10:05:00 -> remaining = 330s
        },
        totalRequests: 42,
      }),
    );
    vi.stubGlobal('fetch', ageFetch);

    const aged = useStats('today');
    await vi.waitFor(() => expect(aged.data.value?.usage.summary?.total_requests).toBe(42));
    vi.advanceTimersByTime(329_000);
    await aged.revalidateIfExpired();
    expect(ageFetch).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2_000);
    await aged.revalidateIfExpired();
    expect(ageFetch).toHaveBeenCalledTimes(2);
  });

  it('revalidates on visibilitychange when expired, deduplicates concurrent requests, and aborts on range switch', async () => {
    const visibilitySpy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const pending: Array<{
      range: StatsRange;
      resolve: (r: Response) => void;
      signal?: AbortSignal | null;
      cache?: RequestCache;
    }> = [];
    let sevenDayCalls = 0;

    const fetchMock = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const r = new URL(String(input), 'http://localhost').searchParams.get('range') as StatsRange;
      if (r === '7d') {
        sevenDayCalls += 1;
        if (sevenDayCalls === 1) {
          return Promise.resolve(
            makeStatsResponse('7d', {
              refreshInterval: 600,
              generatedAt: '2026-12-06T10:00:00+08:00',
              totalRequests: 700,
            }),
          );
        }
      }
      return new Promise<Response>((resolve) => {
        pending.push({
          range: r,
          resolve,
          signal: init?.signal,
          cache: init?.cache,
        });
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const scope = effectScope();
    const stats = scope.run(() => useStats('7d'))!;
    try {
      await vi.waitFor(() => expect(stats.data.value?.usage.summary?.total_requests).toBe(700));
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Fresh: visibilitychange does nothing.
      document.dispatchEvent(new Event('visibilitychange'));
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Advance past expiry (630s): hidden does nothing; visible starts one background revalidation.
      vi.advanceTimersByTime(635_000);
      visibilitySpy.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(fetchMock).toHaveBeenCalledTimes(1);

      visibilitySpy.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(pending[0]?.cache).toBe('no-cache');
      // Old data remains visible and foreground loading is false during background revalidation.
      expect(stats.data.value?.usage.summary?.total_requests).toBe(700);
      expect(stats.loading.value).toBe(false);
      expect(stats.revalidating.value).toBe(true);

      // Repeated visibilitychange while revalidation is in flight must not duplicate requests.
      document.dispatchEvent(new Event('visibilitychange'));
      await stats.revalidateIfExpired();
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Switching to 30d while 7d revalidation is in flight aborts 7d and discards its late reply.
      const p30 = stats.setRange('30d');
      expect(pending[0]?.signal?.aborted).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(3);

      pending[1]!.resolve(makeStatsResponse('30d', {totalRequests: 3000}));
      await p30;
      expect(stats.data.value?.usage.summary?.range).toBe('30d');
      expect(stats.data.value?.usage.summary?.total_requests).toBe(3000);

      pending[0]!.resolve(makeStatsResponse('7d', {totalRequests: 999}));
      await Promise.resolve();
      expect(stats.data.value?.usage.summary?.range).toBe('30d');
      expect(stats.data.value?.usage.summary?.total_requests).toBe(3000);

      // Re-mounting after expiry shows cached data immediately and revalidates in background.
      vi.advanceTimersByTime(635_000);
      const revisitScope = effectScope();
      const revisit = revisitScope.run(() => useStats('30d'))!;
      expect(revisit.initialLoading.value).toBe(false);
      expect(revisit.data.value?.usage.summary?.total_requests).toBe(3000);
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(pending[2]?.cache).toBe('no-cache');
      pending[2]!.resolve(
        makeStatsResponse('30d', {
          generatedAt: new Date(Date.now()).toISOString(),
          totalRequests: 3500,
        }),
      );
      await vi.waitFor(() => expect(revisit.data.value?.usage.summary?.total_requests).toBe(3500));
      revisitScope.stop();

      // Stopping the scope removes the visibilitychange listener.
      scope.stop();
      vi.advanceTimersByTime(635_000);
      document.dispatchEvent(new Event('visibilitychange'));
      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally {
      scope.stop();
      visibilitySpy.mockRestore();
    }
  });

  it('reverts range to loadedRange on failed switch and retries the failed range on retry()', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(makeStatsResponse('7d', {totalRequests: 700}))
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(makeStatsResponse('30d', {totalRequests: 3000}));
    vi.stubGlobal('fetch', fetchMock);

    const stats = useStats('7d');
    await vi.waitFor(() => expect(stats.loadedRange.value).toBe('7d'));

    await stats.setRange('30d');
    expect(stats.range.value).toBe('7d');
    expect(stats.loadedRange.value).toBe('7d');
    expect(stats.failedRange.value).toBe('30d');
    expect(stats.error.value).not.toBeNull();

    await stats.retry();
    expect(String(fetchMock.mock.calls[2]![0])).toBe('/api/v1/stats?range=30d');
    expect(fetchMock.mock.calls[2]![1]?.cache).toBe('no-cache');
    expect(stats.range.value).toBe('30d');
    expect(stats.loadedRange.value).toBe('30d');
    expect(stats.failedRange.value).toBeNull();
    expect(stats.error.value).toBeNull();
  });

  it('keeps previous data visible while switching and discards out-of-order / aborted responses', async () => {
    const resolvers: Record<string, {resolve: (r: Response) => void; signal?: AbortSignal}> = {};

    const fetchMock = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const r = new URL(String(input), 'http://localhost').searchParams.get('range') as StatsRange;
      if (r === '7d') {
        return Promise.resolve(makeStatsResponse('7d', {totalRequests: 777}));
      }
      return new Promise<Response>((resolve) => {
        resolvers[r] = {resolve, signal: init?.signal ?? undefined};
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const stats = useStats('7d');
    await vi.waitFor(() => expect(stats.data.value?.usage.summary?.total_requests).toBe(777));

    // Start slow 30d fetch: previous 7d data stays visible, initialLoading is false.
    const p30 = stats.setRange('30d');
    expect(stats.range.value).toBe('30d');
    expect(stats.loading.value).toBe(true);
    expect(stats.initialLoading.value).toBe(false);
    expect(stats.data.value?.usage.summary?.total_requests).toBe(777);

    // Supersede with 90d before 30d finishes: 30d's AbortController is aborted.
    const p90 = stats.setRange('90d');
    expect(resolvers['30d']?.signal?.aborted).toBe(true);
    expect(stats.range.value).toBe('90d');

    // Resolve 90d first, then resolve stale 30d afterwards.
    resolvers['90d']!.resolve(makeStatsResponse('90d', {totalRequests: 9090}));
    await p90;
    expect(stats.data.value?.usage.summary?.range).toBe('90d');
    expect(stats.data.value?.usage.summary?.total_requests).toBe(9090);
    expect(stats.loading.value).toBe(false);

    resolvers['30d']!.resolve(makeStatsResponse('30d', {totalRequests: 3030}));
    await p30;
    // Stale 30d must not overwrite 90d.
    expect(stats.data.value?.usage.summary?.range).toBe('90d');
    expect(stats.data.value?.usage.summary?.total_requests).toBe(9090);
  });

  it('updates both loading and revalidating when preempting between foreground and background requests', async () => {
    const pending: Array<{
      range: StatsRange;
      resolve: (r: Response) => void;
      reject: (err: unknown) => void;
      signal?: AbortSignal | null;
      cache?: RequestCache;
    }> = [];
    let sevenDayCalls = 0;

    const fetchMock = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const r = new URL(String(input), 'http://localhost').searchParams.get('range') as StatsRange;
      if (r === '7d') {
        sevenDayCalls += 1;
        if (sevenDayCalls === 1) {
          return Promise.resolve(
            makeStatsResponse('7d', {
              refreshInterval: 600,
              generatedAt: '2026-12-06T10:00:00+08:00',
              totalRequests: 700,
            }),
          );
        }
      }
      return new Promise<Response>((resolve, reject) => {
        pending.push({
          range: r,
          resolve,
          reject,
          signal: init?.signal,
          cache: init?.cache,
        });
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const stats = useStats('7d');
    await vi.waitFor(() => expect(stats.data.value?.usage.summary?.total_requests).toBe(700));

    // Expire 7d cache so revisiting it triggers silent background revalidation.
    vi.advanceTimersByTime(635_000);

    // Direction 1: foreground uncached fetch preempted by expired-cached background revalidation.
    const p30 = stats.setRange('30d');
    expect(stats.loading.value).toBe(true);
    expect(stats.revalidating.value).toBe(false);
    expect(pending).toHaveLength(1);
    expect(pending[0]!.range).toBe('30d');

    const p7Bg = stats.setRange('7d');
    expect(pending[0]!.signal?.aborted).toBe(true);
    expect(pending).toHaveLength(2);
    expect(pending[1]!.range).toBe('7d');
    expect(pending[1]!.cache).toBe('no-cache');
    expect(stats.loading.value).toBe(false);
    expect(stats.revalidating.value).toBe(true);

    // Aborted foreground fetch settling must not clear revalidating or restore loading.
    pending[0]!.reject(new DOMException('Aborted', 'AbortError'));
    await p30;
    expect(stats.loading.value).toBe(false);
    expect(stats.revalidating.value).toBe(true);
    expect(stats.error.value).toBeNull();

    // Direction 2: in-flight background revalidation preempted by foreground uncached fetch.
    const p90 = stats.setRange('90d');
    expect(pending[1]!.signal?.aborted).toBe(true);
    expect(pending).toHaveLength(3);
    expect(pending[2]!.range).toBe('90d');
    expect(stats.loading.value).toBe(true);
    expect(stats.revalidating.value).toBe(false);

    // Aborted background revalidation settling must not clear loading or set revalidating.
    pending[1]!.resolve(makeStatsResponse('7d', {totalRequests: 777}));
    await p7Bg;
    expect(stats.loading.value).toBe(true);
    expect(stats.revalidating.value).toBe(false);

    pending[2]!.resolve(makeStatsResponse('90d', {totalRequests: 9000}));
    await p90;
    expect(stats.loading.value).toBe(false);
    expect(stats.revalidating.value).toBe(false);
    expect(stats.loadedRange.value).toBe('90d');
    expect(stats.data.value?.usage.summary?.total_requests).toBe(9000);
  });

  it('maps RFC 9457 detail, HTTP status fallback, bad payload, and network errors to UiMessage', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({detail: 'No dataset snapshot loaded'}), {status: 503}),
      )
      .mockResolvedValueOnce(new Response('Bad Gateway', {status: 502}))
      .mockResolvedValueOnce(new Response(JSON.stringify({data: {broken: true}}), {status: 200}))
      .mockRejectedValueOnce(new TypeError('network down'))
      .mockResolvedValueOnce(makeStatsResponse('7d', {totalRequests: 123}));
    vi.stubGlobal('fetch', fetchMock);

    // 1. RFC 9457 detail preserved verbatim as rawMessage.
    const stats = useStats('7d');
    await vi.waitFor(() => expect(stats.loading.value).toBe(false));
    expect(stats.error.value).toEqual({text: 'No dataset snapshot loaded'});
    expect(stats.errorMessage.value).toBe('No dataset snapshot loaded');

    // 2. Non-JSON HTTP failure maps to keyedMessage with HTTP status and reacts to locale switch.
    await stats.retry();
    expect(stats.error.value).toEqual({key: 'stats.error.loadFailed', params: {status: 502}});
    expect(stats.errorMessage.value).toBe('统计数据加载失败 (HTTP 502)');
    setLocale('en');
    expect(stats.errorMessage.value).toBe('Failed to load statistics (HTTP 502)');

    // 3. Malformed 200 payload maps to keyed badResponse message.
    await stats.retry();
    expect(stats.error.value).toEqual({key: 'stats.error.badResponse'});
    expect(stats.errorMessage.value).toBe('Unexpected statistics response; please retry');

    // 4. Network error maps to keyed network message.
    await stats.retry();
    expect(stats.error.value).toEqual({key: 'stats.error.network'});
    expect(stats.errorMessage.value).toBe('Unable to reach the API server; statistics are unavailable');

    // 5. Retry succeeds and clears error.
    await stats.retry();
    expect(stats.error.value).toBeNull();
    expect(stats.errorMessage.value).toBe('');
    expect(stats.data.value?.usage.summary?.total_requests).toBe(123);
  });
});
