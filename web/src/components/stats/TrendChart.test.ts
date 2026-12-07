/**
 * @fileoverview Unit tests for `TrendChart.vue`: null gaps, dashed average line,
 * 3-stop gradient fill, top telemetry strip, in-place table toggle, crosshair,
 * 365-point tick thinning, and a11y summary.
 */

import {mount} from '@vue/test-utils';
import type {
  Chart,
  ChartData,
  ChartOptions,
  Plugin,
  ScriptableContext,
  ScriptableLineSegmentContext,
  TooltipItem,
} from 'chart.js';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {initLocalePreference, LOCALE_STORAGE_KEY, setLocale} from '../../composables/i18n';
import type {StatsSeriesPoint} from '../../types';
import TrendChart from './TrendChart.vue';

vi.mock('vue-chartjs', async () => {
  const {defineComponent, h} = await import('vue');
  const stub = (name: string) =>
    defineComponent({
      name,
      props: {
        data: {type: Object, required: true},
        options: {type: Object, required: true},
        plugins: {type: Array, default: () => []},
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

  it('passes null gaps with spanGaps:false, renders 3-stop gradient & inline telemetry strip, and switches in-place to data table', async () => {
    const series: StatsSeriesPoint[] = [
      {t: '2026-11-30', count: null},
      {t: '2026-12-01', count: 0},
      {t: '2026-12-02', count: 120},
      {t: '2026-12-03', count: 240},
    ];

    const wrapper = mountTrend({series, granularity: 'day', timezone: 'Asia/Shanghai'});

    // Inline top telemetry strip displays Total (360), Average (120), Peak (240 + 2026-12-03)
    const kpiStrip = wrapper.find('.stats-chart-kpis');
    expect(kpiStrip.exists()).toBe(true);
    expect(kpiStrip.text()).toContain('360');
    expect(kpiStrip.text()).toContain('120');
    expect(kpiStrip.text()).toContain('240');
    expect(kpiStrip.text()).toContain('2026-12-03');

    const stub = wrapper.findComponent({name: 'LineChartStub'});
    const data = stub.props('data') as ChartData<'line', Array<number | null>, string>;
    const options = stub.props('options') as ChartOptions<'line'>;

    expect(data.labels).toEqual(['11-30', '12-01', '12-02', '12-03']);

    const primary = data.datasets[0]!;
    expect(primary.data).toEqual([null, 0, 120, 240]);
    expect(primary.spanGaps).toBe(false);
    expect(primary.fill).toBe('origin');

    // 3-stop vertical gradient eliminates muddy valley fog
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
    expect(addColorStop).toHaveBeenCalledTimes(3);

    const avgDataset = data.datasets[1]!;
    expect(avgDataset.borderDash).toEqual([5, 4]);
    expect(avgDataset.data).toEqual([null, 120, 120, 120]);

    const segmentOpts = primary.segment as {
      borderDash?: (ctx: ScriptableLineSegmentContext) => number[] | undefined;
    };
    const segmentDash = segmentOpts.borderDash!;
    expect(segmentDash({p1DataIndex: 2} as ScriptableLineSegmentContext)).toBeUndefined();
    expect(segmentDash({p1DataIndex: 3} as ScriptableLineSegmentContext)).toEqual([4, 4]);

    const tooltipTitle = options.plugins?.tooltip?.callbacks?.title as (
      items: Array<TooltipItem<'line'>>,
    ) => string;
    expect(tooltipTitle([{dataIndex: 2} as TooltipItem<'line'>])).toBe('2026-12-02');
    expect(tooltipTitle([{dataIndex: 3} as TooltipItem<'line'>])).toBe('2026-12-03（进行中）');
    const tooltipFilter = options.plugins?.tooltip?.filter as (
      item: TooltipItem<'line'>,
    ) => boolean;
    expect(tooltipFilter({datasetIndex: 1, parsed: {y: null}} as unknown as TooltipItem<'line'>)).toBe(false);
    expect(tooltipFilter({datasetIndex: 0, parsed: {y: null}} as unknown as TooltipItem<'line'>)).toBe(true);

    const imgWrap = wrapper.find('[role="img"]');
    expect(imgWrap.attributes('aria-label')).toContain('360');
    expect(imgWrap.attributes('aria-label')).toContain('120');
    expect(imgWrap.attributes('aria-label')).toContain('240');
    expect(imgWrap.attributes('aria-label')).toContain('2026-12-03');

    const tickCb = options.scales?.x?.ticks?.callback as (v: number) => string | null;
    expect([0, 1, 2, 3].map((i) => tickCb(i))).toEqual(['11-30', '12-01', '12-02', '12-03']);

    // Header toggle switches in-place to accessible data table (zero bottom <details> bloat)
    const toggleBtn = wrapper.find('button.stats-table-toggle');
    expect(toggleBtn.attributes('aria-pressed')).toBe('false');
    await toggleBtn.trigger('click');
    expect(toggleBtn.attributes('aria-pressed')).toBe('true');

    const table = wrapper.find('table.doc-table');
    expect(table.exists()).toBe(true);
    const rows = table.findAll('tbody tr');
    expect(rows).toHaveLength(4);
    expect(rows[0]!.text()).toContain('2026-11-30');
    expect(rows[0]!.text()).toContain('未采集');
    expect(rows[3]!.text()).toContain('2026-12-03');
    expect(rows[3]!.text()).toContain('峰值');
    expect(rows[3]!.text()).toContain('进行中');
    expect(rows[3]!.text()).toContain('240');

    wrapper.unmount();
  });

  it('switches x-axis labels to HH:00 for hour granularity and updates aria summary in English', async () => {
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

    await wrapper.find('button.stats-table-toggle').trigger('click');
    const rows = wrapper.findAll('tbody tr');
    expect(rows[1]!.text()).toContain('12-06 09:00');
    wrapper.unmount();
  });

  it('thins x-axis ticks, hides intermediate dense markers, draws crosshair, and highlights the in-progress last point on 365 daily points (1y)', () => {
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
    const plugins = stub.props('plugins') as Array<Plugin<'line'>>;

    expect(data.labels).toHaveLength(365);
    const primary = data.datasets[0]!;
    const radii = primary.pointRadius as number[];
    const hoverRadii = primary.pointHoverRadius as number[];
    const bgColors = primary.pointBackgroundColor as string[];
    const borderWidths = primary.pointBorderWidth as number[];

    expect(radii).toHaveLength(365);
    expect(radii.slice(0, 364).every((r) => r === 0)).toBe(true);
    expect(radii[364]).toBe(5);
    expect(hoverRadii[364]).toBe(6);
    expect(borderWidths[364]).toBe(2.25);
    expect(borderWidths[0]).toBe(1.75);
    expect(bgColors[364]).not.toBe(bgColors[0]);

    // Vertical crosshair plugin draws dashed guide line on active tooltip element
    const crosshairPlugin = plugins.find((p) => p.id === 'verticalCrosshair');
    expect(crosshairPlugin).toBeDefined();
    const moveTo = vi.fn();
    const lineTo = vi.fn();
    crosshairPlugin!.afterDatasetsDraw!(
      {
        ctx: {
          save: vi.fn(),
          restore: vi.fn(),
          setLineDash: vi.fn(),
          beginPath: vi.fn(),
          moveTo,
          lineTo,
          stroke: vi.fn(),
          strokeStyle: '',
          lineWidth: 0,
        },
        chartArea: {left: 40, right: 400, top: 10, bottom: 200},
        tooltip: {getActiveElements: () => [{element: {x: 180}}]},
      } as unknown as Chart<'line'>,
      {},
      {},
      false,
    );
    expect(moveTo).toHaveBeenCalledWith(180, 10);
    expect(lineTo).toHaveBeenCalledWith(180, 200);

    // Halo plugin strokes a subtle outer ring around the last point.
    const haloPlugin = plugins.find((p) => p.id === 'inProgressPointHalo');
    expect(haloPlugin).toBeDefined();
    const arc = vi.fn();
    const stroke = vi.fn();
    const fakePoints = Array.from({length: 365}, (_, i) => ({x: 40 + i, y: 120}));
    haloPlugin!.afterDatasetsDraw!(
      {
        ctx: {
          save: vi.fn(),
          restore: vi.fn(),
          beginPath: vi.fn(),
          arc,
          stroke,
          strokeStyle: '',
          lineWidth: 0,
        },
        getDatasetMeta: () => ({data: fakePoints}),
      } as unknown as Chart<'line'>,
      {},
      {},
      false,
    );
    expect(arc).toHaveBeenCalledWith(404, 120, 7.75, 0, Math.PI * 2);
    expect(stroke).toHaveBeenCalledTimes(1);

    const tickCb = options.scales?.x?.ticks?.callback as (v: number) => string | null;
    const shownTicks = Array.from({length: 365}, (_, i) => tickCb(i)).filter(
      (label): label is string => label !== null,
    );
    expect(shownTicks.length).toBeGreaterThanOrEqual(8);
    expect(shownTicks.length).toBeLessThanOrEqual(14);
    expect(shownTicks[0]).toMatch(/^\d{2}-\d{2}$/);
    wrapper.unmount();
  });

  it('distinguishes isolated non-null dots from the in-progress last marker and omits halo when last point is null', () => {
    const start = Date.UTC(2026, 8, 8);
    const series: StatsSeriesPoint[] = Array.from({length: 90}, (_, idx) => {
      const iso = new Date(start + idx * 86_400_000).toISOString().slice(0, 10);
      const count = idx === 40 ? 420 : idx === 89 ? 180 : null;
      return {t: iso, count};
    });

    const wrapper = mountTrend({series, granularity: 'day', timezone: 'Asia/Shanghai'});
    const primary = (
      wrapper.findComponent({name: 'LineChartStub'}).props('data') as ChartData<
        'line',
        Array<number | null>,
        string
      >
    ).datasets[0]!;
    const radii = primary.pointRadius as number[];
    const borderWidths = primary.pointBorderWidth as number[];
    const bgColors = primary.pointBackgroundColor as string[];

    expect(radii[40]).toBe(4);
    expect(borderWidths[40]).toBe(1.75);
    expect(radii[89]).toBe(5);
    expect(borderWidths[89]).toBe(2.25);
    expect(bgColors[89]).not.toBe(bgColors[40]);
    wrapper.unmount();

    const trailingNull = mountTrend({
      series: [
        {t: '2026-12-01', count: 10},
        {t: '2026-12-02', count: null},
      ],
      granularity: 'day',
    });
    const nullStub = trailingNull.findComponent({name: 'LineChartStub'});
    const nullData = nullStub.props('data') as ChartData<'line', Array<number | null>, string>;
    const nullPlugins = nullStub.props('plugins') as Array<Plugin<'line'>>;
    expect((nullData.datasets[0]!.pointRadius as number[])[1]).toBe(0);

    const haloPlugin = nullPlugins.find((p) => p.id === 'inProgressPointHalo');
    const stroke = vi.fn();
    haloPlugin!.afterDatasetsDraw!(
      {
        ctx: {save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), arc: vi.fn(), stroke},
        getDatasetMeta: () => ({data: [{x: 40, y: 100}, {x: 80, y: 100}]}),
      } as unknown as Chart<'line'>,
      {},
      {},
      false,
    );
    expect(stroke).not.toHaveBeenCalled();
    trailingNull.unmount();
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

  it('draws visible markers for isolated non-null points on dense ranges and shades leading not-collected band', async () => {
    setLocale('en');
    const start = Date.UTC(2026, 8, 8);
    const series: StatsSeriesPoint[] = Array.from({length: 90}, (_, idx) => {
      const iso = new Date(start + idx * 86_400_000).toISOString().slice(0, 10);
      return {t: iso, count: idx === 89 ? 42 : null};
    });

    const wrapper = mountTrend({series, granularity: 'day', timezone: 'Asia/Shanghai'});
    const stub = wrapper.findComponent({name: 'LineChartStub'});
    const data = stub.props('data') as ChartData<'line', Array<number | null>, string>;
    const plugins = stub.props('plugins') as Array<Plugin<'line'>>;

    const radii = data.datasets[0]!.pointRadius as number[];
    expect(radii[89]).toBeGreaterThan(0);
    expect(radii.slice(0, 89).every((r) => r === 0)).toBe(true);

    const avgData = data.datasets[1]!.data;
    expect(avgData.slice(0, 89).every((v) => v === null)).toBe(true);
    expect(avgData[89]).toBe(42);

    const bandPlugin = plugins.find((p) => p.id === 'notCollectedBand');
    expect(bandPlugin).toBeDefined();
    const fillRect = vi.fn();
    const fillText = vi.fn();
    bandPlugin!.beforeDatasetsDraw!(
      {
        ctx: {
          save: vi.fn(),
          restore: vi.fn(),
          fillRect,
          fillText,
          beginPath: vi.fn(),
          moveTo: vi.fn(),
          lineTo: vi.fn(),
          stroke: vi.fn(),
          setLineDash: vi.fn(),
          measureText: vi.fn(() => ({width: 72})),
          fillStyle: '',
          strokeStyle: '',
          lineWidth: 0,
          font: '',
          textAlign: '',
          textBaseline: '',
        },
        chartArea: {left: 40, right: 400, top: 10, bottom: 200},
        scales: {
          x: {getPixelForValue: (idx: number) => 40 + (idx / 89) * 360},
        },
      } as unknown as Chart<'line'>,
      {cancelable: true},
      {},
    );
    expect(fillRect).toHaveBeenCalledTimes(1);
    expect(fillText).toHaveBeenCalledWith('Not collected', expect.any(Number), 18);

    await wrapper.find('button.stats-table-toggle').trigger('click');
    const rows = wrapper.findAll('tbody tr');
    expect(rows[0]!.text()).toContain('Not collected');
    expect(rows[89]!.text()).toContain('in progress');

    wrapper.unmount();
  });

  it('uses secondary ink for axis ticks in dark mode and disambiguates DST fall-back hour labels', () => {
    document.documentElement.setAttribute('data-theme', 'dark');
    try {
      const series: StatsSeriesPoint[] = [
        {t: '2026-11-01T00:00:00-07:00', count: 10},
        {t: '2026-11-01T01:00:00-07:00', count: 20},
        {t: '2026-11-01T01:00:00-08:00', count: 30},
        {t: '2026-11-01T02:00:00-08:00', count: 40},
      ];
      const wrapper = mountTrend({
        series,
        granularity: 'hour',
        timezone: 'America/Los_Angeles',
      });
      const stub = wrapper.findComponent({name: 'LineChartStub'});
      const data = stub.props('data') as ChartData<'line', Array<number | null>, string>;
      const options = stub.props('options') as ChartOptions<'line'>;

      expect(data.labels).toEqual([
        '00:00',
        '01:00 (UTC\u22127)',
        '01:00 (UTC\u22128)',
        '02:00',
      ]);
      expect(options.scales?.x?.ticks?.color).toBe('#adb8b3');
      expect(options.scales?.y?.ticks?.color).toBe('#adb8b3');

      wrapper.unmount();
    } finally {
      document.documentElement.removeAttribute('data-theme');
    }
  });

  it('toggles moving average overlay and switches cleanly between area line and bar column modes', async () => {
    const series: StatsSeriesPoint[] = [
      {t: '2026-12-01', count: 100},
      {t: '2026-12-02', count: 140},
      {t: '2026-12-03', count: 120},
      {t: '2026-12-04', count: 200},
      {t: '2026-12-05', count: 180},
    ];
    const wrapper = mountTrend({series, granularity: 'day', timezone: 'Asia/Shanghai'});
    const maBtn = wrapper.find('button.stats-ma-toggle');
    expect(maBtn.exists()).toBe(true);
    await maBtn.trigger('click');
    const dataWithMa = wrapper.findComponent({name: 'LineChartStub'}).props('data') as ChartData<'line'>;
    expect(dataWithMa.datasets).toHaveLength(3);

    const barModeBtn = wrapper.findAll('.stats-mode-btn')[1]!;
    await barModeBtn.trigger('click');
    expect(wrapper.findComponent({name: 'BarChartStub'}).exists()).toBe(true);
    wrapper.unmount();
  });
});
