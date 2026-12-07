/**
 * @fileoverview Component tests for `StatsView.vue`: bilingual full render,
 * KPI comparison visibility, cached range switching & loading dim, error states,
 * disabled/null/degraded/no-editions edge states, and cross-view event emission.
 */

import {flushPromises, mount} from '@vue/test-utils';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {initLocalePreference, LOCALE_STORAGE_KEY, setLocale} from '../composables/i18n';
import {clearStatsCache} from '../composables/stats';
import type {ApiEnvelope, StatsPayload, StatsRange} from '../types';
import StatsView from './StatsView.vue';

vi.mock('vue-chartjs', async () => {
  const {defineComponent, h} = await import('vue');
  const stub = (name: string) =>
    defineComponent({
      name,
      props: {
        data: {type: Object, required: true},
        options: {type: Object, required: true},
      },
      setup() {
        return () => h('canvas', {class: `stub-${name.toLowerCase()}`});
      },
    });
  return {
    Line: stub('LineChartStub'),
    Bar: stub('BarChartStub'),
  };
});

interface FixtureOverrides {
  range?: StatsRange;
  totalRequests?: number;
  previousTotal?: number | null;
  enabled?: boolean;
  nullSummary?: boolean;
  persistence?: 'file' | 'memory' | 'degraded';
  since?: string | null;
  nullEditions?: boolean;
  refreshInterval?: number;
}

function makeStatsEnvelope(overrides: FixtureOverrides = {}): ApiEnvelope<StatsPayload> {
  const range = overrides.range ?? '7d';
  const enabled = overrides.enabled ?? true;
  const summary =
    !enabled || overrides.nullSummary
      ? null
      : {
          range,
          timezone: 'Asia/Shanghai',
          granularity: (range === '24h' || range === '3d' || range === 'today' ? 'hour' : 'day') as 'hour' | 'day',
          start: '2026-11-30T00:00:00+08:00',
          end: '2026-12-06T10:00:00+08:00',
          total_requests: overrides.totalRequests ?? 12840,
          previous_total_requests:
            overrides.previousTotal !== undefined ? overrides.previousTotal : 11020,
          series: [
            {t: '2026-11-30', count: null},
            {t: '2026-12-01', count: 0},
            {t: '2026-12-02', count: 1840},
          ],
          hour_of_day: [
            0, 3, 1, 0, 0, 0, 2, 9, 30, 41, 38, 35,
            33, 40, 37, 36, 30, 28, 25, 31, 34, 29, 18, 7,
          ],
          by_endpoint: [
            {name: 'random_words', count: 6200},
            {name: 'daily', count: 4100},
          ],
          by_format: [
            {name: 'json', count: 10200},
            {name: 'markdown', count: 1400},
          ],
          hot_filters: {
            cefr: [{name: 'B1', count: 150}],
            tags: [{name: 'cet4', count: 90}],
          },
          hot_words: [
            {name: 'serendipity', count: 57, cefr: 'C1'},
            {name: 'ephemeral', count: 31, cefr: 'C2'},
          ],
        };

  return {
    data: {
      corpus: {
        dataset_version: 42,
        updated_at: '2026-12-04T09:00:00Z',
        word_count: 770609,
        example_count: 27616,
        quote_count: 1200,
        daily_pool_word_count: 8056,
        cefr_levels: [
          {name: 'C1', count: 120},
          {name: 'A1', count: 250},
          {name: 'B1', count: 320},
        ],
        pos_list: [
          {name: 'n', count: 650},
          {name: 'v', count: 420},
        ],
        tags: [
          {name: 'cet4', count: 220},
          {name: 'ielts', count: 180},
        ],
        quote_categories: [{name: 'learning', count: 120}],
        ngsl_tiers: [
          {name: 'NGSL', count: 300},
          {name: 'unlisted', count: 700},
        ],
        collins_stars: [
          {name: '0', count: 850},
          {name: '3', count: 150},
        ],
        word_length_buckets: [
          {name: '1-4', count: 230},
          {name: '5-8', count: 510},
          {name: '9-12', count: 200},
          {name: '13+', count: 60},
        ],
      },
      editions: overrides.nullEditions
        ? null
        : {
            total: 186,
            first_date: '2026-06-04',
            latest_date: '2026-12-06',
            recent: [
              {date: '2026-12-06', word: 'serendipity', cefr: 'C1'},
              {date: '2026-12-05', word: 'pragmatic', cefr: 'B1'},
            ],
          },
      usage: {
        enabled,
        generated_at: '2026-12-06T10:00:00+08:00',
        refresh_interval_seconds: overrides.refreshInterval ?? 600,
        persistence: overrides.persistence ?? 'file',
        since: overrides.since !== undefined ? overrides.since : '2026-11-20T15:00:00+08:00',
        today_requests: 432,
        summary,
      },
    },
    meta: {
      dataset_version: 42,
      server_date: '2026-12-06',
      server_timezone: 'Asia/Shanghai',
    },
  };
}

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'content-type': 'application/json'},
  });
}

describe('StatsView.vue', () => {
  beforeEach(() => {
    clearStatsCache();
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    Object.defineProperty(navigator, 'languages', {configurable: true, value: ['zh-CN']});
    Object.defineProperty(navigator, 'language', {configurable: true, value: 'zh-CN'});
    initLocalePreference();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearStatsCache();
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    initLocalePreference();
  });

  it('renders all 5 sections in zh-CN and en with freshness line, KPIs, readable labels, and methodology', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResp(makeStatsEnvelope())),
    );

    const wrapper = mount(StatsView);
    expect(wrapper.find('.stats-skeleton').exists()).toBe(true);
    await flushPromises();

    // 01-05 TOC items
    expect(wrapper.findAll('.toc-link')).toHaveLength(5);
    expect(wrapper.find('.stats-freshness').text()).toContain('Asia/Shanghai');
    expect(wrapper.find('.stats-freshness').text()).toContain('10 分钟');

    // 4 KPI tiles + positive delta
    const kpis = wrapper.findAll('.stats-kpi-card');
    expect(kpis).toHaveLength(4);
    expect(kpis[0]!.text()).toContain('12,840');
    expect(kpis[0]!.find('.stats-kpi-delta.is-up').text()).toContain('+16.5%');
    expect(kpis[1]!.text()).toContain('432');
    expect(kpis[2]!.text()).toContain('770,609');
    expect(kpis[2]!.text()).toContain('8,056');
    expect(kpis[3]!.text()).toContain('186');
    expect(kpis[3]!.text()).toContain('27,616');

    // 02 Traffic human-readable endpoint & format labels + range badge
    const traffic = wrapper.find('#stats-traffic');
    expect(traffic.find('.stats-range-badge').text()).toBe('近 7 天');
    expect(traffic.text()).toContain('随机抽词');
    expect(traffic.text()).toContain('JSON');
    expect(traffic.findComponent({name: 'LineChartStub'}).exists()).toBe(true);
    expect(traffic.findComponent({name: 'BarChartStub'}).exists()).toBe(true);

    // 03 Popular, 04 Corpus, 05 Almanac & Methodology
    expect(wrapper.find('#stats-popular').text()).toContain('serendipity');
    expect(wrapper.find('#stats-corpus').text()).toContain('v42');
    expect(wrapper.find('#stats-almanac').text()).toContain('2026-06-04');
    expect(wrapper.find('#stats-almanac').text()).toContain('显示为 0');
    expect(wrapper.find('a.stats-api-link').attributes('href')).toBe('/api/v1/stats');
    expect(wrapper.find('a.stats-api-link').attributes('target')).toBe('_blank');

    // Switch to English and verify localization updates live
    setLocale('en');
    await flushPromises();
    expect(wrapper.find('.stats-freshness').text()).toContain('refreshes every ~10 min');
    expect(wrapper.find('#stats-traffic .stats-range-badge').text()).toBe('Last 7 days');
    expect(wrapper.find('#stats-traffic').text()).toContain('Random words');
    expect(wrapper.find('#stats-almanac').text()).toContain('appear as 0');

    wrapper.unmount();
  });

  it('hides the vs-previous-period comparison when previous_total_requests is null or 0', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResp(makeStatsEnvelope({previousTotal: null, range: '1y'}))),
    );
    const wNull = mount(StatsView, {props: {initialRange: '1y'}});
    await flushPromises();
    expect(wNull.find('.stats-kpi-delta').exists()).toBe(false);
    wNull.unmount();

    clearStatsCache();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResp(makeStatsEnvelope({previousTotal: 0, range: '30d'}))),
    );
    const wZero = mount(StatsView, {props: {initialRange: '30d'}});
    await flushPromises();
    expect(wZero.find('.stats-kpi-delta').exists()).toBe(false);
    wZero.unmount();
  });

  it('emits range-change, keeps old data dimmed while loading, and reuses cached ranges without fetching', async () => {
    let resolve30d: ((resp: Response) => void) | null = null;
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const r = new URL(String(input), 'http://localhost').searchParams.get('range') as StatsRange;
      if (r === '30d') {
        return new Promise<Response>((resolve) => {
          resolve30d = resolve;
        });
      }
      return Promise.resolve(jsonResp(makeStatsEnvelope({range: '7d', totalRequests: 700})));
    });
    vi.stubGlobal('fetch', fetchMock);

    const wrapper = mount(StatsView);
    await flushPromises();
    expect(wrapper.find('.stats-kpi-value').text()).toBe('700');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Switch to 30d: emits range-change, dims existing content, sets aria-busy, disables select.
    const select = wrapper.find('select.stats-range-control');
    await select.setValue('30d');
    expect(wrapper.emitted('range-change')).toEqual([['30d']]);
    expect(wrapper.find('.stats-main').classes()).toContain('is-updating');
    expect(wrapper.find('.stats-main').attributes('aria-busy')).toBe('true');
    expect(select.attributes('disabled')).toBeDefined();
    // Old 7d data stays visible until 30d resolves.
    expect(wrapper.find('.stats-kpi-value').text()).toBe('700');

    resolve30d!(jsonResp(makeStatsEnvelope({range: '30d', totalRequests: 3000})));
    await flushPromises();
    expect(wrapper.find('.stats-main').classes()).not.toContain('is-updating');
    expect(wrapper.find('.stats-kpi-value').text()).toBe('3,000');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Switching back to cached 7d emits range-change and makes zero extra network calls.
    await select.setValue('7d');
    await flushPromises();
    expect(wrapper.emitted('range-change')).toEqual([['30d'], ['7d']]);
    expect(wrapper.find('.stats-kpi-value').text()).toBe('700');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    wrapper.unmount();
  });

  it('handles initial load error with retry and failed range switch while keeping old data', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResp({detail: 'No dataset snapshot loaded'}, 503))
      .mockResolvedValueOnce(jsonResp(makeStatsEnvelope({range: '7d', totalRequests: 1200})))
      .mockRejectedValueOnce(new TypeError('network down'))
      .mockResolvedValueOnce(jsonResp(makeStatsEnvelope({range: '30d', totalRequests: 4500})));
    vi.stubGlobal('fetch', fetchMock);

    // 1. Initial failure -> empty-state card + retry.
    const wrapper = mount(StatsView);
    await flushPromises();
    expect(wrapper.find('.empty-state-card[role="alert"]').text()).toContain('No dataset snapshot loaded');

    await wrapper.find('.empty-state-card button').trigger('click');
    await flushPromises();
    expect(wrapper.find('.empty-state-card[role="alert"]').exists()).toBe(false);
    expect(wrapper.find('.stats-kpi-value').text()).toBe('1,200');

    // 2. Range switch failure -> alert banner shown while old 7d data remains visible.
    await wrapper.find('select.stats-range-control').setValue('30d');
    await flushPromises();
    const banner = wrapper.find('.alert-banner[role="alert"]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toContain('无法连接至后端 API 服务');
    expect(wrapper.find('.stats-kpi-value').text()).toBe('1,200');

    // Retry recovers 30d and clears banner.
    await banner.find('button').trigger('click');
    await flushPromises();
    expect(wrapper.find('.alert-banner').exists()).toBe(false);
    expect(wrapper.find('.stats-kpi-value').text()).toBe('4,500');

    wrapper.unmount();
  });

  it('renders disabled, null-summary, degraded-persistence, and null-editions states gracefully', async () => {
    // usage.enabled === false -> 02 and 03 show disabled card; 01 corpus, 04, 05 still render.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResp(makeStatsEnvelope({enabled: false, persistence: 'degraded'}))),
    );
    const disabled = mount(StatsView);
    await flushPromises();
    expect(disabled.find('.stats-degraded-notice').text()).toContain('统计数据暂时仅保存在内存中');
    expect(disabled.find('#stats-traffic .stats-unavailable-card').text()).toContain('调用统计未启用');
    expect(disabled.find('#stats-popular .stats-unavailable-card').text()).toContain('调用统计未启用');
    expect(disabled.find('#stats-corpus').text()).toContain('v42');
    expect(disabled.find('#stats-almanac').text()).toContain('serendipity');
    disabled.unmount();

    // summary === null while enabled === true -> collecting empty card.
    clearStatsCache();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResp(makeStatsEnvelope({enabled: true, nullSummary: true, since: null}))),
    );
    const collecting = mount(StatsView);
    await flushPromises();
    expect(collecting.find('#stats-traffic .stats-unavailable-card').text()).toContain('统计采集中');
    expect(collecting.find('#stats-popular .stats-unavailable-card').text()).toContain('统计采集中');
    expect(collecting.find('.stats-methodology-since').exists()).toBe(false);
    collecting.unmount();

    // editions === null -> hides strip and shows short note.
    clearStatsCache();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResp(makeStatsEnvelope({nullEditions: true}))),
    );
    const noEditions = mount(StatsView);
    await flushPromises();
    expect(noEditions.find('.stats-edition-strip').exists()).toBe(false);
    expect(noEditions.find('#stats-almanac').text()).toContain('每日刊期档案暂未加载');
    noEditions.unmount();
  });

  it('emits lookup-word, open-edition, and explore-filter on item clicks', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResp(makeStatsEnvelope())),
    );
    const wrapper = mount(StatsView);
    await flushPromises();

    // Click hot word -> lookup-word
    const hotWordBtn = wrapper
      .find('#stats-popular')
      .findAll('button.ranked-row-btn')
      .find((b) => b.text().includes('serendipity'));
    expect(hotWordBtn).toBeDefined();
    await hotWordBtn!.trigger('click');
    expect(wrapper.emitted('lookup-word')).toEqual([['serendipity']]);

    // Click recent edition -> open-edition
    const editionBtn = wrapper
      .findAll('button.stats-edition-card')
      .find((b) => b.text().includes('2026-12-05'));
    expect(editionBtn).toBeDefined();
    await editionBtn!.trigger('click');
    expect(wrapper.emitted('open-edition')).toEqual([['2026-12-05']]);

    // Click CEFR segment in corpus -> explore-filter({cefr})
    const cefrSegment = wrapper
      .find('#stats-corpus')
      .findAll('button.segbar-segment')
      .find((b) => b.attributes('data-tone') === 'cefr-b1');
    expect(cefrSegment).toBeDefined();
    await cefrSegment!.trigger('click');

    // Click tag row in corpus -> explore-filter({tag})
    const tagBtn = wrapper
      .find('#stats-corpus')
      .findAll('button.ranked-row-btn')
      .find((b) => b.text().includes('CET4'));
    expect(tagBtn).toBeDefined();
    await tagBtn!.trigger('click');

    expect(wrapper.emitted('explore-filter')).toEqual([[{cefr: 'B1'}], [{tag: 'cet4'}]]);
    wrapper.unmount();
  });
});
