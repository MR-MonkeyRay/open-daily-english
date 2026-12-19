/**
 * @fileoverview Tests for StatsView layout, range changes that leave corpus stats
 * unchanged, top lookups, corpus charts, footer, edge states and cross-view events.
 */

import {flushPromises, mount} from '@vue/test-utils';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {nextTick} from 'vue';
import {initLocalePreference, LOCALE_STORAGE_KEY, setLocale} from '../composables/i18n';
import {clearStatsCache} from '../composables/stats';
import type {ApiEnvelope, StatsPayload, StatsRange} from '../types';
import StatsView from './StatsView.vue';
import ExamSkylineChart from './stats/ExamSkylineChart.vue';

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
  previousStart?: string | null;
  previousEnd?: string | null;
  omitPreviousBounds?: boolean;
  enabled?: boolean;
  nullSummary?: boolean;
  persistence?: 'file' | 'memory' | 'degraded';
  since?: string | null;
  nullEditions?: boolean;
  refreshInterval?: number;
  corpusUpdatedAt?: string;
  hotWords?: Array<{name: string; count: number; cefr: string | null}>;
  quoteCategories?: Array<{name: string; count: number}>;
}

function makeStatsEnvelope(overrides: FixtureOverrides = {}): ApiEnvelope<StatsPayload> {
  const range = overrides.range ?? '7d';
  const enabled = overrides.enabled ?? true;
  const previousTotal =
    overrides.previousTotal !== undefined ? overrides.previousTotal : 11020;
  const previousBounds = overrides.omitPreviousBounds
    ? {}
    : {
        previous_start:
          overrides.previousStart !== undefined
            ? overrides.previousStart
            : previousTotal === null
              ? null
              : '2026-11-23T00:00:00+08:00',
        previous_end:
          overrides.previousEnd !== undefined
            ? overrides.previousEnd
            : previousTotal === null
              ? null
              : '2026-11-29T10:38:00+08:00',
      };
  const summary =
    !enabled || overrides.nullSummary
      ? null
      : {
          range,
          timezone: 'Asia/Shanghai',
          granularity: (range === '24h' || range === '3d' || range === 'today' ? 'hour' : 'day') as 'hour' | 'day',
          start: '2026-11-30T00:00:00+08:00',
          end: '2026-12-06T10:38:00+08:00',
          total_requests: overrides.totalRequests ?? 12840,
          previous_total_requests: previousTotal,
          ...previousBounds,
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
            tags: [{name: 'cet4', count: 90}, {name: 'kaoyan', count: 40}],
          },
          hot_words: overrides.hotWords ?? [
            {name: 'serendipity', count: 57, cefr: 'C1'},
            {name: 'ephemeral', count: 31, cefr: 'C2'},
            {name: 'resilience', count: 26, cefr: 'B2'},
            {name: 'eloquent', count: 21, cefr: 'C1'},
            {name: 'lucid', count: 18, cefr: null},
          ],
        };

  return {
    data: {
      corpus: {
        dataset_version: 42,
        updated_at:
          overrides.corpusUpdatedAt !== undefined
            ? overrides.corpusUpdatedAt
            : '2026-12-04T09:00:00Z',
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
          {name: 'cet4', count: 180},
          {name: 'ielts', count: 220},
          {name: 'kaoyan', count: 200},
          {name: 'ngsl', count: 300},
        ],
        quote_categories: overrides.quoteCategories ?? [
          {name: 'idiom', count: 550},
          {name: 'proverb', count: 120},
          {name: 'quote', count: 90},
        ],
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
              {date: '2026-12-05', word: 'pragmatic', cefr: null},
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

  it('renders full-width Bento Almanac (no left docs TOC), Pulse Folio, Specimen Leaderboard, micro-charts, and Colophon in zh-CN and en', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResp(makeStatsEnvelope())),
    );

    const wrapper = mount(StatsView);
    expect(wrapper.find('.stats-skeleton').exists()).toBe(true);
    await flushPromises();

    // Header shows "数据更新于 YYYY/MM/DD HH:mm" and two section links, without a persistence badge or #stats-editions.
    expect(wrapper.find('.docs-toc').exists()).toBe(false);
    expect(wrapper.find('.stats-persistence-chip').exists()).toBe(false);
    expect(wrapper.find('#stats-editions').exists()).toBe(false);
    expect(wrapper.findAll('.stats-zone-pill')).toHaveLength(2);
    expect(wrapper.find('.stats-freshness').text()).toBe('数据更新于 2026/12/06 10:00');

    // Four KPI cards; positive change has a tooltip and accessible description for the comparison period.
    const kpis = wrapper.findAll('.stats-kpi-card');
    expect(kpis).toHaveLength(4);
    expect(kpis[0]!.text()).toContain('12,840');
    const deltaPill = kpis[0]!.find('.stats-kpi-delta.is-up');
    expect(deltaPill.text()).toContain('+16.5%');
    expect(deltaPill.attributes('title')).toBe('对比 11/23 00:00 \u2013 11/29 10:38');
    expect(deltaPill.attributes('aria-describedby')).toBe('stats-kpi-delta-desc');
    expect(wrapper.find('#stats-kpi-delta-desc').text()).toBe('对比 11/23 00:00 \u2013 11/29 10:38');
    expect(kpis[1]!.text()).toContain('432');
    expect(kpis[2]!.text()).toContain('770,609');
    expect(kpis[2]!.text()).toContain('8,056');
    expect(kpis[3]!.text()).toContain('27,616');
    expect(kpis[3]!.text()).toContain('1,200');

    // Traffic card includes charts and response formats.
    const traffic = wrapper.find('#stats-traffic');
    expect(traffic.text()).toContain('随机抽词');
    expect(traffic.text()).toContain('JSON');
    expect(traffic.findComponent({name: 'LineChartStub'}).exists()).toBe(true);
    expect(traffic.findComponent({name: 'BarChartStub'}).exists()).toBe(true);

    // Top three lookups use cards; ranks four and five use list rows. CEFR labels are readable.
    const popular = wrapper.find('#stats-popular');
    expect(popular.findAll('.specimen-podium-card')).toHaveLength(3);
    expect(popular.findAll('.specimen-register-row')).toHaveLength(2);
    expect(popular.text()).toContain('serendipity');
    expect(popular.text()).toContain('eloquent');
    expect(popular.text()).toContain('B1');

    // Corpus cards have titles, without subtitles, a footer or raw JSON.
    const corpus = wrapper.find('#stats-corpus');
    expect(corpus.find('.stats-atlas-sub').exists()).toBe(false);
    expect(corpus.findAll('.collins-row')).toHaveLength(1);
    expect(corpus.findAll('.collins-row')[0]!.findAll('.collins-star-svg.is-lit')).toHaveLength(3);
    expect(corpus.find('.stats-feature-footnote.is-unrated').text()).toContain('未评级');
    expect(corpus.findAll('.length-col')).toHaveLength(4);

    expect(wrapper.find('.bookplate').exists()).toBe(false);
    expect(wrapper.find('#stats-almanac').exists()).toBe(false);
    expect(wrapper.find('a.stats-api-link').exists()).toBe(false);


    // Switch to English and verify localization updates live
    setLocale('en');
    await flushPromises();
    expect(wrapper.find('.stats-freshness').text()).toBe('Updated 2026/12/06 10:00');
    expect(kpis[0]!.find('.stats-kpi-label').text()).toBe('Requests');
    expect(deltaPill.text()).toContain('vs prev. period');
    expect(deltaPill.attributes('title')).toBe('vs Nov 23 00:00 \u2013 Nov 29 10:38');
    expect(wrapper.find('#stats-kpi-delta-desc').text()).toBe('vs Nov 23 00:00 \u2013 Nov 29 10:38');
    expect(wrapper.find('#stats-traffic').text()).toContain('Random words');
    expect(wrapper.find('#stats-popular').text()).toContain('B1');


    wrapper.unmount();
  });

  it('toggles NGSL abbreviation explanation popover consistently across keyboard and pointer interactions with a resolving description reference', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResp(makeStatsEnvelope())),
    );
    const outsideBtn = document.createElement('button');
    outsideBtn.type = 'button';
    outsideBtn.textContent = 'Outside';
    document.body.appendChild(outsideBtn);

    const wrapper = mount(StatsView, {attachTo: document.body});
    try {
      await flushPromises();

      const helpWrap = wrapper.find('.stats-title-with-help');
      const helpBtn = wrapper.find<HTMLButtonElement>('button.stats-help-btn');
      expect(helpBtn.exists()).toBe(true);
      expect(helpBtn.attributes('aria-expanded')).toBe('false');
      expect(helpBtn.attributes('aria-describedby')).toBeUndefined();
      expect(wrapper.find('.stats-help-popover').exists()).toBe(false);

      // Keyboard focus opens the tooltip and links aria-describedby to the rendered element.
      helpBtn.element.focus();
      await nextTick();
      const pop = wrapper.find('.stats-help-popover');
      expect(pop.exists()).toBe(true);
      expect(pop.attributes('role')).toBe('tooltip');
      expect(helpBtn.attributes('aria-expanded')).toBe('true');
      const descId = helpBtn.attributes('aria-describedby');
      expect(descId).toBeTruthy();
      expect(document.getElementById(descId!)).toBe(pop.element);
      expect(pop.find('dt').exists()).toBe(false);
      expect(pop.findAll('.stats-help-item').map((el) => el.text())).toEqual([
        'NGSL：通用高频词',
        'BSL：商务高频词',
        'TSL：托业高频词',
        'NAWL：学术高频词',
      ]);

      setLocale('en');
      await flushPromises();
      expect(wrapper.findAll('.stats-help-popover .stats-help-item').map((el) => el.text())).toEqual([
        'NGSL: general high-frequency words',
        'BSL: business words',
        'TSL: TOEIC words',
        'NAWL: academic words',
      ]);

      // Moving focus outside closes the popover and drops aria-describedby.
      outsideBtn.focus();
      await nextTick();
      expect(wrapper.find('.stats-help-popover').exists()).toBe(false);
      expect(helpBtn.attributes('aria-expanded')).toBe('false');
      expect(helpBtn.attributes('aria-describedby')).toBeUndefined();

      // Blurring directly also dismisses the popover via focusout.
      helpBtn.element.focus();
      await nextTick();
      expect(wrapper.find('.stats-help-popover').exists()).toBe(true);
      helpBtn.element.blur();
      await nextTick();
      expect(wrapper.find('.stats-help-popover').exists()).toBe(false);

      // Escape dismisses while focused, and Enter/click re-opens and closes cleanly.
      helpBtn.element.focus();
      await nextTick();
      expect(wrapper.find('.stats-help-popover').exists()).toBe(true);
      await helpBtn.trigger('keydown.esc');
      await nextTick();
      expect(wrapper.find('.stats-help-popover').exists()).toBe(false);
      await helpBtn.trigger('click');
      await nextTick();
      expect(wrapper.find('.stats-help-popover').exists()).toBe(true);
      await helpBtn.trigger('click');
      await nextTick();
      expect(wrapper.find('.stats-help-popover').exists()).toBe(false);
      helpBtn.element.blur();
      await nextTick();

      // Hover opens and mouseleave closes when not pinned/focused.
      await helpWrap.trigger('mouseenter');
      await nextTick();
      expect(wrapper.find('.stats-help-popover').exists()).toBe(true);
      await helpWrap.trigger('mouseleave');
      await nextTick();
      expect(wrapper.find('.stats-help-popover').exists()).toBe(false);

      // Realistic pointer click (pointerdown -> focus -> click) keeps popover open instead of immediately toggling shut,
      // and a second pointer click dismisses it.
      await helpBtn.trigger('pointerdown');
      helpBtn.element.focus();
      await helpBtn.trigger('click');
      await nextTick();
      expect(wrapper.find('.stats-help-popover').exists()).toBe(true);
      await helpWrap.trigger('mouseleave');
      await nextTick();
      expect(wrapper.find('.stats-help-popover').exists()).toBe(true);

      await helpBtn.trigger('pointerdown');
      await helpBtn.trigger('click');
      await nextTick();
      expect(wrapper.find('.stats-help-popover').exists()).toBe(false);
      helpBtn.element.blur();
      await nextTick();

      // Touch-scroll cancellation (pointerdown -> pointercancel without click) clears stored pointer state
      // so subsequent keyboard focus + click still toggles closed cleanly.
      await helpBtn.trigger('pointerdown', {pointerType: 'touch'});
      await helpBtn.trigger('pointercancel', {pointerType: 'touch'});
      await nextTick();
      expect(wrapper.find('.stats-help-popover').exists()).toBe(false);

      helpBtn.element.focus();
      await nextTick();
      expect(wrapper.find('.stats-help-popover').exists()).toBe(true);
      await helpBtn.trigger('click');
      await nextTick();
      expect(wrapper.find('.stats-help-popover').exists()).toBe(false);
    } finally {
      wrapper.unmount();
      outsideBtn.remove();
    }
  });

  it('renders KPI delta cleanly when an older API omits previous_start and previous_end', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResp(makeStatsEnvelope({omitPreviousBounds: true}))),
    );
    const wrapper = mount(StatsView);
    await flushPromises();
    const pill = wrapper.find('.stats-kpi-delta');
    expect(pill.exists()).toBe(true);
    expect(pill.attributes('title')).toBeUndefined();
    expect(pill.attributes('aria-describedby')).toBeUndefined();
    expect(wrapper.find('#stats-kpi-delta-desc').exists()).toBe(false);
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
    expect(wNull.find('.stats-kpi-card').text()).toContain('无对比数据');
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

  it('supports 1-click quick preset pills & full select, dims ONLY dynamic Zone A during load, and reuses cached ranges', async () => {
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

    const preset30d = wrapper
      .findAll('button.stats-range-pill')
      .find((b) => b.text() === '30天')!;
    await preset30d.trigger('click');
    expect(wrapper.emitted('range-change')).toEqual([['30d']]);
    expect(wrapper.find('#stats-zone-usage').classes()).toContain('is-updating');
    expect(wrapper.find('#stats-zone-usage').attributes('aria-busy')).toBe('true');
    expect(wrapper.find('#stats-corpus').classes()).not.toContain('is-updating');
    expect(wrapper.find('button.stats-range-more-btn').attributes('disabled')).toBeUndefined();
    expect(wrapper.find('.stats-kpi-value').text()).toBe('700');
    expect(wrapper.find('.stats-kpi-range-tag').text()).toBe('近 7 天');

    resolve30d!(jsonResp(makeStatsEnvelope({range: '30d', totalRequests: 3000})));
    await flushPromises();
    expect(wrapper.find('#stats-zone-usage').classes()).not.toContain('is-updating');
    expect(wrapper.find('.stats-kpi-value').text()).toBe('3,000');
    expect(wrapper.find('.stats-kpi-range-tag').text()).toBe('近 30 天');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await wrapper.find('button.stats-range-more-btn').trigger('click');
    await wrapper.find('button.stats-range-option[data-range="7d"]').trigger('click');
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

    const wrapper = mount(StatsView);
    await flushPromises();
    expect(wrapper.find('.empty-state-card[role="alert"]').text()).toContain('No dataset snapshot loaded');

    await wrapper.find('.empty-state-card button').trigger('click');
    await flushPromises();
    expect(wrapper.find('.empty-state-card[role="alert"]').exists()).toBe(false);
    expect(wrapper.find('.stats-kpi-value').text()).toBe('1,200');

    await wrapper.find('button.stats-range-more-btn').trigger('click');
    await wrapper.find('button.stats-range-option[data-range="30d"]').trigger('click');
    await flushPromises();
    const banner = wrapper.find('.alert-banner[role="alert"]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toContain('近 30 天');
    expect(banner.text()).toContain('无法连接服务器');
    expect(wrapper.find('.stats-kpi-value').text()).toBe('1,200');
    expect(wrapper.find('.stats-kpi-range-tag').text()).toBe('近 7 天');
    expect(wrapper.find('button.stats-range-pill[data-range="7d"]').attributes('aria-pressed')).toBe('true');
    expect(wrapper.emitted('range-change')).toEqual([['30d'], ['7d']]);

    await banner.find('button').trigger('click');
    await flushPromises();
    expect(wrapper.find('.alert-banner').exists()).toBe(false);
    expect(wrapper.find('.stats-kpi-value').text()).toBe('4,500');
    expect(wrapper.find('.stats-kpi-range-tag').text()).toBe('近 30 天');
    expect(wrapper.find('button.stats-range-pill[data-range="30d"]').attributes('aria-pressed')).toBe('true');
    expect(wrapper.emitted('range-change')).toEqual([['30d'], ['7d'], ['30d']]);

    wrapper.unmount();
  });

  it('renders memory persistence notice and omits corpus updated-at fragment when empty', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResp(
          makeStatsEnvelope({
            persistence: 'memory',
            corpusUpdatedAt: '',
          }),
        ),
      ),
    );
    const wrapper = mount(StatsView);
    await flushPromises();

    expect(wrapper.find('.stats-degraded-notice').exists()).toBe(false);
    expect(wrapper.find('.stats-memory-notice').text()).toContain('统计仅存于内存，重启后清零');

    expect(wrapper.find('#stats-corpus .stats-section-sub').exists()).toBe(false);

    setLocale('en');
    await flushPromises();
    expect(wrapper.find('.stats-memory-notice').text()).toContain('Stats live in memory and reset on restart');
    expect(wrapper.find('#stats-corpus .stats-section-sub').exists()).toBe(false);

    wrapper.unmount();

    clearStatsCache();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResp(makeStatsEnvelope({persistence: 'file'}))),
    );
    const fileWrapper = mount(StatsView);
    await flushPromises();
    expect(fileWrapper.find('.stats-degraded-notice').exists()).toBe(false);
    expect(fileWrapper.find('.stats-memory-notice').exists()).toBe(false);
    fileWrapper.unmount();
  });

  it('scrolls smoothly or instantly based on prefers-reduced-motion when clicking sticky zone pills', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResp(makeStatsEnvelope())),
    );
    const wrapper = mount(StatsView, {attachTo: document.body});
    await flushPromises();

    const corpusEl = document.getElementById('stats-corpus')!;
    const scrollIntoViewSpy = vi.fn();
    Object.defineProperty(corpusEl, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoViewSpy,
    });

    const pills = wrapper.findAll('.stats-zone-pill');
    const originalMatchMedia = window.matchMedia;
    try {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: vi.fn(() => ({matches: false})),
      });
      await pills[1]!.trigger('click');
      expect(scrollIntoViewSpy).toHaveBeenCalledWith({behavior: 'smooth', block: 'start'});

      scrollIntoViewSpy.mockClear();
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: vi.fn((q: string) => ({matches: q === '(prefers-reduced-motion: reduce)'})),
      });
      await pills[1]!.trigger('click');
      expect(scrollIntoViewSpy).toHaveBeenCalledWith({behavior: 'auto', block: 'start'});
    } finally {
      Object.defineProperty(window, 'matchMedia', {configurable: true, value: originalMatchMedia});
      wrapper.unmount();
    }
  });

  it('renders disabled, null-summary, degraded-persistence, empty-hot-words CTA, and null-editions states gracefully', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResp(makeStatsEnvelope({enabled: false, persistence: 'degraded'}))),
    );
    const disabled = mount(StatsView);
    await flushPromises();
    expect(disabled.find('.stats-degraded-notice').text()).toContain('统计暂存于内存，历史可能不完整');
    expect(disabled.find('#stats-traffic .stats-unavailable-card').text()).toContain('调用统计未启用');
    expect(disabled.find('#stats-popular .stats-unavailable-card').text()).toContain('调用统计未启用');
    expect(disabled.find('#stats-corpus').text()).toContain('词库');
    disabled.unmount();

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

    clearStatsCache();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResp(makeStatsEnvelope({hotWords: [], nullEditions: true}))),
    );
    const emptyPopular = mount(StatsView);
    await flushPromises();
    const ctaBtn = emptyPopular.find('.stats-specimen-empty button');
    expect(ctaBtn.text()).toBe('去词库看看');
    setLocale('en');
    await nextTick();
    expect(ctaBtn.text()).toBe('Browse words');
    await ctaBtn.trigger('click');
    expect(emptyPopular.emitted('explore-filter')).toEqual([[{}]]);
    emptyPopular.unmount();
  });

  it('localizes Kaoyan in the domestic track and hot filters while keeping the source tag', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResp(makeStatsEnvelope())));
    const wrapper = mount(StatsView);
    await flushPromises();

    const domestic = wrapper.get('.exam-track-domestic');
    expect(domestic.findAll('.exam-col-tag').map((tag) => tag.text())).toEqual(['四级', '考研']);
    const international = wrapper.get('.exam-track-intl');
    expect(international.findAll('.exam-col-tag').map((tag) => tag.text())).toEqual(['IELTS']);
    expect(international.get('.exam-col-fill').attributes('style')).toBe('height: 100%;');

    const kaoyan = domestic.findAll('button').find((button) => button.text().includes('考研'))!;
    await kaoyan.trigger('click');
    const hotTag = wrapper.findAll('.hot-tag-capsule').find((button) => button.text().includes('考研'))!;
    expect(hotTag.attributes('title')).toContain('考研');
    await hotTag.trigger('click');
    expect(wrapper.emitted('explore-filter')).toEqual([[{tag: 'kaoyan'}], [{tag: 'kaoyan'}]]);
    wrapper.unmount();
  });

  it('distinguishes Kaoyan lists when both raw codes appear without merging their counts or filters', async () => {
    const fixture = makeStatsEnvelope();
    fixture.data.corpus.tags.push({name: 'ky', count: 190});
    fixture.data.usage.summary?.hot_filters.tags.push({name: 'ky', count: 15});
    vi.stubGlobal('fetch', vi.fn(async () => jsonResp(fixture)));
    const wrapper = mount(StatsView);
    await flushPromises();

    const exams = wrapper.get('.exam-track-domestic').findAll('button');
    expect(exams.map((button) => button.attributes('title')))
      .toEqual(['四级: 180', '考研 (kaoyan): 200', '考研 (ky): 190']);
    const hotTags = wrapper.findAll('.hot-tag-capsule').slice(1);
    expect(hotTags.map((button) => button.get('.hot-tag-name').text()))
      .toEqual(['考研 (kaoyan)', '考研 (ky)']);
    expect(hotTags.map((button) => button.get('.hot-tag-count').text())).toEqual(['40', '15']);

    setLocale('en');
    await nextTick();
    expect(exams[1]!.attributes('title')).toBe('Kaoyan (kaoyan): 200');
    for (const button of [...exams.slice(1), ...hotTags]) {
      await button.trigger('click');
    }
    expect(wrapper.emitted('explore-filter')).toEqual([
      [{tag: 'kaoyan'}], [{tag: 'ky'}], [{tag: 'kaoyan'}], [{tag: 'ky'}],
    ]);
    wrapper.unmount();
  });

  it('shows the exam empty state when the corpus only contains non-exam tags', () => {
    const wrapper = mount(ExamSkylineChart, {props: {items: [{name: 'ngsl', count: 300}]}});
    expect(wrapper.get('[role="status"]').text()).toBe('—');
    expect(wrapper.find('.exam-skyline-tracks').exists()).toBe(false);
    wrapper.unmount();
  });

  it('localizes idiom, proverb, and quote categories in both languages and falls back for unknown names', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResp(
          makeStatsEnvelope({
            quoteCategories: [
              {name: 'idiom', count: 5500},
              {name: 'proverb', count: 1200},
              {name: 'quote', count: 230},
              {name: 'folk_saying', count: 10},
            ],
          }),
        ),
      ),
    );
    const wrapper = mount(StatsView);
    await flushPromises();

    const labels = () => wrapper.get('#stats-corpus')
      .findAll('.stats-donut-chip-name').map((label) => label.text());
    expect(labels()).toEqual(['成语', '谚语', '名言', 'Folk Saying']);
    setLocale('en');
    await nextTick();
    expect(labels()).toEqual(['Idiom', 'Proverb', 'Quote', 'Folk Saying']);
    wrapper.unmount();
  });

  it('renders hot words as explore deep links, intercepts only plain primary clicks, and emits explore-filter on chart clicks', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResp(
          makeStatsEnvelope({
            hotWords: [
              {name: 'serendipity', count: 57, cefr: 'C1'},
              {name: 'C++', count: 31, cefr: null},
              {name: 'resilience', count: 26, cefr: 'B2'},
              {name: 'foo/bar.md', count: 21, cefr: 'C1'},
              {name: 'lucid', count: 18, cefr: null},
            ],
          }),
        ),
      ),
    );
    const wrapper = mount(StatsView);
    await flushPromises();

    const popular = wrapper.find('#stats-popular');
    expect(popular.findAll('button.ranked-row-btn')).toHaveLength(0);
    const hotWordLinks = popular.findAll('a.ranked-row-btn');
    expect(hotWordLinks).toHaveLength(5);

    const serendipityLink = hotWordLinks.find((a) => a.text().includes('serendipity'))!;
    const cppLink = hotWordLinks.find((a) => a.text().includes('C++'))!;
    const registerLink = hotWordLinks.find((a) => a.text().includes('foo/bar.md'))!;
    expect(serendipityLink.attributes('href')).toBe('/?view=explore&word=serendipity');
    expect(cppLink.attributes('href')).toBe('/?view=explore&word=C%2B%2B');
    expect(registerLink.attributes('href')).toBe('/?view=explore&word=foo%2Fbar.md');

    // Modified and non-primary clicks fall through to native browser navigation.
    for (const init of [
      {button: 0, ctrlKey: true},
      {button: 0, metaKey: true},
      {button: 0, shiftKey: true},
      {button: 0, altKey: true},
      {button: 1},
    ]) {
      const ev = new MouseEvent('click', {bubbles: true, cancelable: true, ...init});
      serendipityLink.element.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(false);
    }
    const alreadyPrevented = new MouseEvent('click', {bubbles: true, cancelable: true, button: 0});
    alreadyPrevented.preventDefault();
    serendipityLink.element.dispatchEvent(alreadyPrevented);
    expect(wrapper.emitted('lookup-word')).toBeUndefined();

    // Plain primary clicks prevent native navigation and emit lookup-word for podium and register links.
    const plainPodiumEv = new MouseEvent('click', {bubbles: true, cancelable: true, button: 0});
    serendipityLink.element.dispatchEvent(plainPodiumEv);
    expect(plainPodiumEv.defaultPrevented).toBe(true);

    const plainRegisterEv = new MouseEvent('click', {bubbles: true, cancelable: true, button: 0});
    registerLink.element.dispatchEvent(plainRegisterEv);
    expect(plainRegisterEv.defaultPrevented).toBe(true);
    expect(wrapper.emitted('lookup-word')).toEqual([['serendipity'], ['foo/bar.md']]);

    const cefrSegment = wrapper
      .find('#stats-corpus')
      .findAll('button.segbar-segment')
      .find((b) => b.attributes('data-tone') === 'cefr-b1');
    expect(cefrSegment).toBeDefined();
    await cefrSegment!.trigger('click');

    const tagBtn = wrapper
      .find('#stats-corpus')
      .findAll('button.exam-col-btn')
      .find((b) => b.text().includes('四级') || b.text().includes('CET'));
    expect(tagBtn).toBeDefined();
    await tagBtn!.trigger('click');

    expect(wrapper.emitted('explore-filter')).toEqual([[{cefr: 'B1'}], [{tag: 'cet4'}]]);
    wrapper.unmount();
  });

  it('renders orthogonal multi-chart suite with specimen leaderboard, CEFR radar cross-filtering, polar rose, waffle, donut, and sparkline', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResp(makeStatsEnvelope())),
    );
    const wrapper = mount(StatsView);
    await flushPromises();

    // Top lookups render cards and list rows.
    expect(wrapper.findAll('.specimen-podium-card')).toHaveLength(3);
    expect(wrapper.findAll('.specimen-register-row')).toHaveLength(2);

    // KPI charts, hourly heatmap, format and endpoint charts, and corpus charts
    expect(wrapper.find('.kpi-micro-sparkline').exists()).toBe(true);
    expect(wrapper.find('.kpi-micro-barcode').exists()).toBe(true);
    expect(wrapper.find('.kpi-micro-ring').exists()).toBe(true);
    expect(wrapper.findAll('.circadian-cell')).toHaveLength(24);
    expect(wrapper.findAll('.stats-donut-card')).toHaveLength(2);
    expect(wrapper.find('.endpoint-funnel-aside').exists()).toBe(true);
    expect(wrapper.findAll('.pos-rose-row.pos-treemap-cell')).toHaveLength(2);
    expect(wrapper.findAll('.pos-rose-petal')).toHaveLength(2);
    expect(wrapper.findAll('.ngsl-waffle-tile')).toHaveLength(100);
    expect(wrapper.find('.collins-lollipop-bead').exists()).toBe(true);
    expect(wrapper.find('.length-spectrum-track').exists()).toBe(true);

    // Accessible chart wrappers and sr-only placement
    const spectrumWrap = wrapper.find('.length-spectrum-wrap');
    expect(spectrumWrap.attributes('role')).toBe('group');
    expect(spectrumWrap.attributes('aria-label')).toContain('词长');
    const spectrumSegs = wrapper.findAll('button.length-spectrum-seg');
    expect(spectrumSegs).toHaveLength(4);
    for (const seg of spectrumSegs) {
      expect(seg.attributes('aria-label')).toBeTruthy();
      expect(seg.attributes('aria-label')).toBe(seg.attributes('title'));
    }

    const endpointCanvas = wrapper.find('.endpoint-canvas-wrap');
    expect(endpointCanvas.attributes('role')).toBe('img');
    expect(endpointCanvas.find('.sr-only').exists()).toBe(false);
    const endpointSrOnly = wrapper.find('.endpoint-domain-body > .sr-only');
    expect(endpointSrOnly.exists()).toBe(true);
    expect(endpointSrOnly.text()).toContain('随机抽词: 6,200');

    // Donut table toggles use a consistent stable label + aria-pressed pattern
    const donutToggles = [
      wrapper.find('#stats-traffic .stats-bento-cell.is-span-5 button.stats-table-toggle'),
      wrapper.find('#stats-corpus .stats-atlas-band.is-asymmetric-7-5 button.stats-table-toggle'),
    ];
    for (const toggle of donutToggles) {
      expect(toggle.exists()).toBe(true);
      expect(toggle.attributes('aria-label')).toBe('查看数据表');
      expect(toggle.attributes('aria-pressed')).toBe('false');
      await toggle.trigger('click');
      expect(toggle.attributes('aria-label')).toBe('查看数据表');
      expect(toggle.attributes('aria-pressed')).toBe('true');
      await toggle.trigger('click');
      expect(toggle.attributes('aria-label')).toBe('查看数据表');
      expect(toggle.attributes('aria-pressed')).toBe('false');
    }

    // Cross-filtering hot words via CEFR hexagonal radar pill
    const radarPill = wrapper.find('.cefr-radar-pill');
    expect(radarPill.exists()).toBe(true);
    await radarPill.trigger('click');
    expect(wrapper.find('.specimen-filter-reset').exists()).toBe(true);
    await wrapper.find('.specimen-filter-reset').trigger('click');
    expect(wrapper.find('.specimen-filter-reset').exists()).toBe(false);

    wrapper.unmount();
  });

  it('labels the quote categories table count column as quotes in both locales while keeping requests for formats', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResp(makeStatsEnvelope())),
    );
    const wrapper = mount(StatsView);
    await flushPromises();

    const formatCard = wrapper.get('#stats-traffic .stats-bento-cell.is-span-5');
    const quoteCard = wrapper.get('#stats-corpus .stats-atlas-band.is-asymmetric-7-5 .stats-atlas-card:last-child');

    await formatCard.get('button.stats-table-toggle').trigger('click');
    await quoteCard.get('button.stats-table-toggle').trigger('click');

    expect(formatCard.findAll('table.stats-data-table th').map((th) => th.text())).toEqual([
      '分类',
      '请求数',
      '占比',
    ]);
    expect(quoteCard.findAll('table.stats-data-table th').map((th) => th.text())).toEqual([
      '分类',
      '名言数',
      '占比',
    ]);

    setLocale('en');
    await nextTick();
    expect(formatCard.findAll('table.stats-data-table th').map((th) => th.text())).toEqual([
      'Category',
      'Requests',
      'Share',
    ]);
    expect(quoteCard.findAll('table.stats-data-table th').map((th) => th.text())).toEqual([
      'Category',
      'Quotes',
      'Share',
    ]);

    wrapper.unmount();
  });

  it('closes a hover-opened NGSL popover on Escape from outside focus without interfering with dialogs above or leaking listeners', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResp(makeStatsEnvelope())),
    );
    const outsideBtn = document.createElement('button');
    outsideBtn.type = 'button';
    outsideBtn.textContent = 'Outside';
    document.body.appendChild(outsideBtn);

    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const keydownAdds = () => addSpy.mock.calls.filter(([type]) => type === 'keydown');
    const keydownRemoves = () => removeSpy.mock.calls.filter(([type]) => type === 'keydown');

    const wrapper = mount(StatsView, {attachTo: document.body});
    try {
      await flushPromises();
      const helpWrap = wrapper.get('.stats-title-with-help');
      expect(keydownAdds()).toHaveLength(0);

      // Hover opens the popover while focus remains on an unrelated button; Escape closes it.
      outsideBtn.focus();
      await helpWrap.trigger('mouseenter');
      await nextTick();
      expect(wrapper.find('.stats-help-popover').exists()).toBe(true);
      expect(keydownAdds()).toHaveLength(1);

      outsideBtn.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}));
      await nextTick();
      expect(wrapper.find('.stats-help-popover').exists()).toBe(false);
      expect(keydownRemoves()).toHaveLength(1);
      expect(keydownRemoves()[0]![1]).toBe(keydownAdds()[0]![1]);

      // When the range dialog is open above the hovered popover, Escape closes only the dialog first.
      await wrapper.get('button.stats-range-more-btn').trigger('click');
      await nextTick();
      const rangeOpt = wrapper.get<HTMLButtonElement>('button.stats-range-option.is-selected');
      expect(document.activeElement).toBe(rangeOpt.element);

      await helpWrap.trigger('mouseenter');
      await nextTick();
      expect(wrapper.find('.stats-help-popover').exists()).toBe(true);

      rangeOpt.element.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}));
      await nextTick();
      expect(wrapper.find('.stats-range-popover').exists()).toBe(false);
      expect(wrapper.find('.stats-help-popover').exists()).toBe(true);

      // An aria-modal dialog above the hovered popover also keeps Escape for itself.
      const modal = document.createElement('div');
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      document.body.appendChild(modal);
      try {
        document.body.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}));
        await nextTick();
        expect(wrapper.find('.stats-help-popover').exists()).toBe(true);
      } finally {
        modal.remove();
      }

      // Unmounting while the popover is open removes the global listener cleanly.
      const addsBeforeUnmount = keydownAdds().length;
      const removesBeforeUnmount = keydownRemoves().length;
      expect(addsBeforeUnmount - removesBeforeUnmount).toBe(1);
      wrapper.unmount();
      expect(keydownRemoves()).toHaveLength(addsBeforeUnmount);
    } finally {
      wrapper.unmount();
      outsideBtn.remove();
      addSpy.mockRestore();
      removeSpy.mockRestore();
    }
  });

  it('moves focus to the next control in the top-lookups board when the CEFR filter reset button removes itself', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResp(makeStatsEnvelope())),
    );
    const wrapper = mount(StatsView, {attachTo: document.body});
    try {
      await flushPromises();
      await wrapper.get('.cefr-radar-pill').trigger('click');
      await nextTick();

      const resetBtn = wrapper.get<HTMLButtonElement>('.specimen-filter-reset');
      resetBtn.element.focus();
      expect(document.activeElement).toBe(resetBtn.element);

      await resetBtn.trigger('click');
      await nextTick();
      expect(wrapper.find('.specimen-filter-reset').exists()).toBe(false);
      expect(document.activeElement).toBe(wrapper.get('.stats-specimen-board a.ranked-row-btn').element);
    } finally {
      wrapper.unmount();
    }

    clearStatsCache();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResp(makeStatsEnvelope({hotWords: []}))),
    );
    const emptyWrapper = mount(StatsView, {attachTo: document.body});
    try {
      await flushPromises();
      await emptyWrapper.get('.cefr-radar-pill').trigger('click');
      await nextTick();

      const resetBtn = emptyWrapper.get<HTMLButtonElement>('.specimen-filter-reset');
      resetBtn.element.focus();
      await resetBtn.trigger('click');
      await nextTick();
      expect(emptyWrapper.find('.specimen-filter-reset').exists()).toBe(false);
      expect(document.activeElement).toBe(emptyWrapper.get('.stats-specimen-empty button').element);
    } finally {
      emptyWrapper.unmount();
    }
  });

  it('restores focus on initial and inline range-switch Retry (fail again, success, and moved focus)', async () => {
    clearStatsCache();
    let initialCall = 0;
    let range30Call = 0;
    let resolveRange30: ((resp: Response) => void) | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('range=30d')) {
          range30Call += 1;
          if (range30Call === 1) {
            return Promise.resolve(jsonResp({detail: 'range 30d failed'}, 500));
          }
          return new Promise<Response>((resolve) => {
            resolveRange30 = resolve;
          });
        }
        initialCall += 1;
        if (initialCall <= 2) {
          return Promise.resolve(jsonResp({detail: 'stats down'}, 500));
        }
        return Promise.resolve(jsonResp(makeStatsEnvelope()));
      }),
    );

    const wrapper = mount(StatsView, {attachTo: document.body});
    try {
      await flushPromises();
      await nextTick();

      // 1. Initial load Retry fails again -> focus lands on the new Retry button.
      const initRetry1 = wrapper.get<HTMLButtonElement>('.empty-state-card button');
      initRetry1.element.focus();
      await initRetry1.trigger('click');
      await flushPromises();
      await nextTick();
      const initRetry2 = wrapper.get<HTMLButtonElement>('.empty-state-card button');
      expect(document.activeElement).toBe(initRetry2.element);

      // 2. Initial load Retry succeeds -> focus moves to the Stats page heading.
      await initRetry2.trigger('click');
      await flushPromises();
      await nextTick();
      expect(document.activeElement).toBe(wrapper.get('.stats-page-title').element);

      // 3. Inline range-switch Retry fails again -> focus lands on inline Retry button.
      await wrapper.get('.stats-range-pill[data-range="30d"]').trigger('click');
      await flushPromises();
      await nextTick();
      const inlineRetry1 = wrapper.get<HTMLButtonElement>('.alert-banner .alert-retry');
      inlineRetry1.element.focus();
      await inlineRetry1.trigger('click');
      resolveRange30!(jsonResp({detail: 'still failing'}, 500));
      resolveRange30 = null;
      await flushPromises();
      await nextTick();
      const inlineRetry2 = wrapper.get<HTMLButtonElement>('.alert-banner .alert-retry');
      expect(document.activeElement).toBe(inlineRetry2.element);

      // 4. Moving focus away while inline Retry is in flight keeps focus where the reader moved it.
      await inlineRetry2.trigger('click');
      const pill7d = wrapper.get<HTMLButtonElement>('.stats-range-pill[data-range="7d"]').element;
      pill7d.focus();
      resolveRange30!(jsonResp({detail: 'still failing 3'}, 500));
      resolveRange30 = null;
      await flushPromises();
      await nextTick();
      expect(document.activeElement).toBe(pill7d);

      // 5. Inline Retry succeeds -> focus moves to the Stats heading (not body).
      const inlineRetry3 = wrapper.get<HTMLButtonElement>('.alert-banner .alert-retry');
      inlineRetry3.element.focus();
      await inlineRetry3.trigger('click');
      resolveRange30!(jsonResp(makeStatsEnvelope({range: '30d'})));
      resolveRange30 = null;
      await flushPromises();
      await nextTick();
      expect(wrapper.find('.alert-banner').exists()).toBe(false);
      expect(document.activeElement).toBe(wrapper.get('.stats-page-title').element);
    } finally {
      wrapper.unmount();
    }
  });

  it('disarms retryFocus when a range switch supersedes an in-flight inline Retry', async () => {
    clearStatsCache();
    let range30Calls = 0;
    let resolveRange30Retry: ((resp: Response) => void) | null = null;
    let resolveRange24h: ((resp: Response) => void) | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('range=30d')) {
          range30Calls += 1;
          if (range30Calls === 1) {
            return Promise.resolve(jsonResp({detail: 'range 30d failed'}, 500));
          }
          return new Promise<Response>((resolve) => {
            resolveRange30Retry = resolve;
          });
        }
        if (url.includes('range=24h')) {
          return new Promise<Response>((resolve) => {
            resolveRange24h = resolve;
          });
        }
        return Promise.resolve(jsonResp(makeStatsEnvelope()));
      }),
    );

    const addSpy = vi.spyOn(document, 'addEventListener');
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    const wrapper = mount(StatsView, {attachTo: document.body});
    try {
      await flushPromises();
      await nextTick();

      await wrapper.get('.stats-range-pill[data-range="30d"]').trigger('click');
      await flushPromises();
      await nextTick();

      addSpy.mockClear();
      removeSpy.mockClear();

      const inlineRetry = wrapper.get<HTMLButtonElement>('.alert-banner .alert-retry');
      inlineRetry.element.focus();
      await inlineRetry.trigger('click');
      await nextTick();
      const addedFocusin = addSpy.mock.calls.filter(([type]) => type === 'focusin').length;
      expect(addedFocusin).toBe(1);

      // Supersede retry with a 24h range switch without moving focus (focus dropped to body when alert unmounted).
      await wrapper.get('.stats-range-pill[data-range="24h"]').trigger('click');
      resolveRange30Retry!(jsonResp({detail: 'aborted'}, 500));
      resolveRange30Retry = null;
      await flushPromises();
      await nextTick();

      const removedFocusin = removeSpy.mock.calls.filter(([type]) => type === 'focusin').length;
      expect(removedFocusin).toBe(addedFocusin);
      expect(document.activeElement).not.toBe(wrapper.get('.stats-page-title').element);

      resolveRange24h!(jsonResp(makeStatsEnvelope({range: '24h'})));
      resolveRange24h = null;
      await flushPromises();
      await nextTick();
      expect(document.activeElement).not.toBe(wrapper.get('.stats-page-title').element);
    } finally {
      addSpy.mockRestore();
      removeSpy.mockRestore();
      wrapper.unmount();
    }
  });

  it('guards held Enter/Space and duplicate in-flight clicks on Stats range pills and popover options', async () => {
    clearStatsCache();
    let range30Calls = 0;
    let resolveRange30: ((resp: Response) => void) | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('range=30d')) {
          range30Calls += 1;
          return new Promise<Response>((resolve) => {
            resolveRange30 = resolve;
          });
        }
        return Promise.resolve(jsonResp(makeStatsEnvelope()));
      }),
    );

    const wrapper = mount(StatsView, {attachTo: document.body});
    try {
      await flushPromises();
      await nextTick();

      const pill30d = wrapper.get<HTMLButtonElement>('.stats-range-pill[data-range="30d"]');
      const repeatEnter = new KeyboardEvent('keydown', {
        key: 'Enter',
        repeat: true,
        cancelable: true,
      });
      pill30d.element.dispatchEvent(repeatEnter);
      expect(repeatEnter.defaultPrevented).toBe(true);

      const repeatSpace = new KeyboardEvent('keydown', {
        key: ' ',
        repeat: true,
        cancelable: true,
      });
      pill30d.element.dispatchEvent(repeatSpace);
      expect(repeatSpace.defaultPrevented).toBe(true);

      // Two clicks while 30d is loading only send one request.
      await pill30d.trigger('click');
      await pill30d.trigger('click');
      expect(range30Calls).toBe(1);

      resolveRange30!(jsonResp(makeStatsEnvelope({range: '30d'})));
      resolveRange30 = null;
      await flushPromises();
      await nextTick();

      // Popover range options also block repeated Enter/Space.
      await wrapper.get('.stats-range-more-btn').trigger('click');
      await nextTick();
      const opt90d = wrapper.get<HTMLButtonElement>('.stats-range-option[data-range="90d"]');
      const repeatOptEnter = new KeyboardEvent('keydown', {
        key: 'Enter',
        repeat: true,
        cancelable: true,
      });
      opt90d.element.dispatchEvent(repeatOptEnter);
      expect(repeatOptEnter.defaultPrevented).toBe(true);
    } finally {
      wrapper.unmount();
    }
  });
});
