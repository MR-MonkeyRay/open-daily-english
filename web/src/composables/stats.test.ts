/**
 * @fileoverview Unit tests for `useStats` (`stats.ts`): range validation,
 * module-level per-range TTL cache, sequence/abort ordering, and RFC 9457 error mapping.
 */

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
      generated_at: '2026-12-06T10:00:00+08:00',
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
  overrides: {refreshInterval?: number; totalRequests?: number} = {},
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
    headers: {'Content-Type': 'application/json'},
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

    vi.advanceTimersByTime(299_000);
    await stats.setRange('7d');
    expect(stats.data.value?.usage.summary?.total_requests).toBe(700);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // 30d had refresh_interval_seconds=0 -> falls back to 300s TTL.
    await stats.setRange('30d');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // After 301s total, 30d expires (300s fallback) while 7d is still fresh (600s).
    vi.advanceTimersByTime(2_000);
    await stats.setRange('30d');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await stats.setRange('7d');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // After 600s total, 7d expires and re-fetches.
    vi.advanceTimersByTime(300_000);
    await stats.setRange('7d');
    expect(fetchMock).toHaveBeenCalledTimes(4);

    // Another composable instance shares the module-level cache synchronously.
    const second = useStats('7d');
    expect(second.loading.value).toBe(false);
    expect(second.data.value?.usage.summary?.total_requests).toBe(700);
    expect(fetchMock).toHaveBeenCalledTimes(4);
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
