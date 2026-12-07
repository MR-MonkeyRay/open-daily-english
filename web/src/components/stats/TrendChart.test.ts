/**
 * @fileoverview Unit tests for `TrendChart.vue`: null gaps, dashed average line,
 * gradient fill, granularity labels, 365-point tick thinning, a11y summary, and `<details>` table.
 */

import {mount} from '@vue/test-utils';
import type {ChartData, ChartOptions, ScriptableContext} from 'chart.js';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {initLocalePreference, LOCALE_STORAGE_KEY, setLocale} from '../../composables/i18n';
import type {StatsSeriesPoint} from '../../types';
import TrendChart from './TrendChart.vue';

vi.mock('vue-chartjs', async () => {
  const {defineComponent, h} = await import('vue');
  return {
    Line: defineComponent({
      name: 'LineChartStub',
      props: {
        data: {type: Object, required: true},
        options: {type: Object, required: true},
      },
      setup() {
        return () => h('canvas', {class: 'stub-line-chart'});
      },
    }),
  };
});

function mountTrend(props: {
  series: StatsSeriesPoint[];
  granularity: 'hour' | 'day';
  timezone?: string;
}) {
  return mount(TrendChart, {props});
}

describe('TrendChart.vue', () => {
  beforeEach(() => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    Object.defineProperty(navigator, 'languages', {configurable: true, value: ['zh-CN']});
    Object.defineProperty(navigator, 'language', {configurable: true, value: 'zh-CN'});
    initLocalePreference();
  });

  afterEach(() => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    initLocalePreference();
  });

  it('passes null gaps with spanGaps:false, computes dashed average over non-null points, and renders a11y summary & table', () => {
    const series: StatsSeriesPoint[] = [
      {t: '2026-11-30', count: null},
      {t: '2026-12-01', count: 0},
      {t: '2026-12-02', count: 120},
      {t: '2026-12-03', count: 240},
    ];

    const wrapper = mountTrend({series, granularity: 'day', timezone: 'Asia/Shanghai'});

    const stub = wrapper.findComponent({name: 'LineChartStub'});
    const data = stub.props('data') as ChartData<'line', Array<number | null>, string>;
    const options = stub.props('options') as ChartOptions<'line'>;

    // Day axis labels use MM-DD.
    expect(data.labels).toEqual(['11-30', '12-01', '12-02', '12-03']);

    // Dataset 0 preserves null gaps with spanGaps: false and gradient area fill.
    const primary = data.datasets[0]!;
    expect(primary.data).toEqual([null, 0, 120, 240]);
    expect(primary.spanGaps).toBe(false);
    expect(primary.fill).toBe('origin');

    // Gradient callback creates a linear gradient when chartArea is ready.
    const addColorStop = vi.fn();
    const createLinearGradient = vi.fn(() => ({addColorStop}));
    const bgFn = primary.backgroundColor as (ctx: ScriptableContext<'line'>) => unknown;
    bgFn({
      chart: {
        chartArea: {top: 10, bottom: 200},
        ctx: {createLinearGradient},
      },
    } as unknown as ScriptableContext<'line'>);
    expect(createLinearGradient).toHaveBeenCalledWith(0, 10, 0, 200);
    expect(addColorStop).toHaveBeenCalledTimes(2);

    // Dataset 1 draws a dashed average over the 3 non-null points: (0 + 120 + 240) / 3 = 120.
    const avgDataset = data.datasets[1]!;
    expect(avgDataset.borderDash).toEqual([5, 4]);
    expect(avgDataset.data).toEqual([120, 120, 120, 120]);

    // Accessible img wrapper summarizes total (360), average (120), peak (240 on 2026-12-03).
    const imgWrap = wrapper.find('[role="img"]');
    expect(imgWrap.attributes('aria-label')).toContain('360');
    expect(imgWrap.attributes('aria-label')).toContain('120');
    expect(imgWrap.attributes('aria-label')).toContain('240');
    expect(imgWrap.attributes('aria-label')).toContain('2026-12-03');

    // <details> fallback table reuses .doc-table and labels null points as 未采集.
    const table = wrapper.find('details table.doc-table');
    expect(table.exists()).toBe(true);
    const rows = table.findAll('tbody tr');
    expect(rows).toHaveLength(4);
    expect(rows[0]!.text()).toContain('2026-11-30');
    expect(rows[0]!.text()).toContain('未采集');
    expect(rows[3]!.text()).toContain('2026-12-03');
    expect(rows[3]!.text()).toContain('240');

    // Options x ticks callback returns all 4 labels for short series.
    const tickCb = options.scales?.x?.ticks?.callback as (v: number) => string | null;
    expect([0, 1, 2, 3].map((i) => tickCb(i))).toEqual(['11-30', '12-01', '12-02', '12-03']);

    wrapper.unmount();
  });

  it('switches x-axis labels to HH:00 for hour granularity and updates aria summary in English', () => {
    setLocale('en');
    const series: StatsSeriesPoint[] = [
      {t: '2026-12-06T08:00:00+08:00', count: 15},
      {t: '2026-12-06T09:00:00+08:00', count: 45},
    ];

    const wrapper = mountTrend({series, granularity: 'hour', timezone: 'Asia/Shanghai'});
    const data = wrapper
      .findComponent({name: 'LineChartStub'})
      .props('data') as ChartData<'line', Array<number | null>, string>;
    expect(data.labels).toEqual(['08:00', '09:00']);

    const imgWrap = wrapper.find('[role="img"]');
    expect(imgWrap.attributes('aria-label')).toContain('60 total requests');
    expect(imgWrap.attributes('aria-label')).toContain('peak 45 at 12-06 09:00');

    const rows = wrapper.findAll('details tbody tr');
    expect(rows[1]!.text()).toContain('12-06 09:00');
    wrapper.unmount();
  });

  it('thins x-axis ticks and hides dense point markers when rendering 365 daily points (1y)', () => {
    const start = Date.UTC(2025, 11, 7);
    const series: StatsSeriesPoint[] = Array.from({length: 365}, (_, idx) => {
      const dt = new Date(start + idx * 86_400_000);
      const iso = dt.toISOString().slice(0, 10);
      return {t: iso, count: 100 + (idx % 20)};
    });

    const wrapper = mountTrend({series, granularity: 'day', timezone: 'Asia/Shanghai'});
    const stub = wrapper.findComponent({name: 'LineChartStub'});
    const data = stub.props('data') as ChartData<'line', Array<number | null>, string>;
    const options = stub.props('options') as ChartOptions<'line'>;

    expect(data.labels).toHaveLength(365);
    expect(data.datasets[0]!.pointRadius).toBe(0);

    const tickCb = options.scales?.x?.ticks?.callback as (v: number) => string | null;
    const shownTicks = Array.from({length: 365}, (_, i) => tickCb(i)).filter(
      (label): label is string => label !== null,
    );
    expect(shownTicks.length).toBeGreaterThanOrEqual(8);
    expect(shownTicks.length).toBeLessThanOrEqual(14);
    // Labels are MM-DD formatted.
    expect(shownTicks[0]).toMatch(/^\d{2}-\d{2}$/);
    wrapper.unmount();
  });

  it('handles all-null series without rendering a dashed average dataset', () => {
    const wrapper = mountTrend({
      series: [
        {t: '2026-12-01', count: null},
        {t: '2026-12-02', count: null},
      ],
      granularity: 'day',
    });

    const data = wrapper
      .findComponent({name: 'LineChartStub'})
      .props('data') as ChartData<'line', Array<number | null>, string>;
    expect(data.datasets).toHaveLength(1);
    expect(wrapper.find('[role="img"]').attributes('aria-label')).toContain('暂无已采集数据');
    wrapper.unmount();
  });
});
