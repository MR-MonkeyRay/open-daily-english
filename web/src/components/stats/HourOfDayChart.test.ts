/**
 * @fileoverview Unit tests for `HourOfDayChart.vue`: 24-hour bars, peak highlighting,
 * localized aria summary, and `<details>` data table fallback.
 */

import {mount} from '@vue/test-utils';
import type {Chart, ChartData, ChartOptions, Plugin, TooltipItem} from 'chart.js';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {initLocalePreference, LOCALE_STORAGE_KEY, setLocale} from '../../composables/i18n';
import HourOfDayChart from './HourOfDayChart.vue';

vi.mock('vue-chartjs', async () => {
  const {defineComponent, h} = await import('vue');
  return {
    Bar: defineComponent({
      name: 'BarChartStub',
      props: {
        data: {type: Object, required: true},
        options: {type: Object, required: true},
        plugins: {type: Array, default: () => []},
      },
      setup() {
        return () => h('canvas', {class: 'stub-bar-chart'});
      },
    }),
  };
});

function mountHourChart(hours: number[], inProgressHour?: number | null) {
  return mount(HourOfDayChart, {props: {hours, inProgressHour}});
}

describe('HourOfDayChart.vue', () => {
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

  it('renders 24 hourly bars, highlights the peak hour, and populates a11y summary & table', () => {
    const hours = [
      0, 3, 1, 0, 0, 0, 2, 9, 30, 41, 38, 35,
      33, 40, 37, 36, 30, 28, 25, 31, 34, 29, 18, 7,
    ];
    const wrapper = mountHourChart(hours);

    const data = wrapper
      .findComponent({name: 'BarChartStub'})
      .props('data') as ChartData<'bar', number[], string>;
    expect(data.labels).toHaveLength(24);
    expect(data.labels![0]).toBe('00:00');
    expect(data.labels![9]).toBe('09:00');
    expect(data.labels![23]).toBe('23:00');

    const dataset = data.datasets[0]!;
    expect(dataset.data).toEqual(hours);

    // Peak hour (index 9, value 41) has a distinct solid bar color.
    const colors = dataset.backgroundColor as string[];
    expect(colors).toHaveLength(24);
    expect(colors[9]).not.toBe(colors[0]);
    expect(colors[0]).toBe(colors[23]);

    // Aria summary reports total (507), peak hour (09:00), and peak count (41).
    const imgWrap = wrapper.find('[role="img"]');
    expect(imgWrap.attributes('aria-label')).toContain('507');
    expect(imgWrap.attributes('aria-label')).toContain('09:00');
    expect(imgWrap.attributes('aria-label')).toContain('41');

    // <details> table lists all 24 hours and tags the peak row.
    const rows = wrapper.findAll('details table.doc-table tbody tr');
    expect(rows).toHaveLength(24);
    expect(rows[9]!.text()).toContain('09:00');
    expect(rows[9]!.text()).toContain('峰值');
    expect(rows[9]!.text()).toContain('41');
    expect(rows[0]!.find('.stats-peak-tag').exists()).toBe(false);

    wrapper.unmount();
  });

  it('renders empty aria summary and omits peak highlighting when all hours are zero', () => {
    setLocale('en');
    const wrapper = mountHourChart(Array.from({length: 24}, () => 0));

    const data = wrapper
      .findComponent({name: 'BarChartStub'})
      .props('data') as ChartData<'bar', number[], string>;
    const colors = data.datasets[0]!.backgroundColor as string[];
    expect(new Set(colors).size).toBe(1);

    expect(wrapper.find('[role="img"]').attributes('aria-label')).toContain('no request data');
    expect(wrapper.find('.stats-peak-tag').exists()).toBe(false);
    wrapper.unmount();
  });

  it('marks the current in-progress hour in tooltip, table, and canvas outline, and uses secondary ink for dark ticks', () => {
    document.documentElement.setAttribute('data-theme', 'dark');
    try {
      const hours = Array.from({length: 24}, (_, h) => (h <= 10 ? h * 5 : 0));
      const wrapper = mountHourChart(hours, 10);
      const stub = wrapper.findComponent({name: 'BarChartStub'});
      const options = stub.props('options') as ChartOptions<'bar'>;
      const plugins = stub.props('plugins') as Array<Plugin<'bar'>>;

      // Dark axis ticks use inkSecondary (#adb8b3).
      expect(options.scales?.x?.ticks?.color).toBe('#adb8b3');
      expect(options.scales?.y?.ticks?.color).toBe('#adb8b3');

      // Tooltip title marks hour 10 as in progress.
      const titleCb = options.plugins?.tooltip?.callbacks?.title as (
        items: Array<TooltipItem<'bar'>>,
      ) => string;
      expect(titleCb([{dataIndex: 10} as TooltipItem<'bar'>])).toBe('10:00（进行中）');
      expect(titleCb([{dataIndex: 9} as TooltipItem<'bar'>])).toBe('09:00');

      // Data table tags hour 10 as in progress.
      const rows = wrapper.findAll('details tbody tr');
      expect(rows[10]!.find('.stats-progress-tag').text()).toBe('进行中');
      expect(rows[9]!.find('.stats-progress-tag').exists()).toBe(false);

      // Canvas plugin draws dashed outline around the in-progress bar.
      const barPlugin = plugins.find((p) => p.id === 'inProgressHourBar');
      expect(barPlugin).toBeDefined();
      const setLineDash = vi.fn();
      const strokeRect = vi.fn();
      barPlugin!.afterDatasetsDraw!(
        {
          ctx: {
            save: vi.fn(),
            restore: vi.fn(),
            setLineDash,
            strokeRect,
            strokeStyle: '',
            lineWidth: 0,
          },
          getDatasetMeta: () => ({
            data: Array.from({length: 24}, (_, i) =>
              i === 10 ? {x: 100, y: 40, base: 180, width: 16} : {},
            ),
          }),
        } as unknown as Chart<'bar'>,
        {},
        {},
        false,
      );
      expect(setLineDash).toHaveBeenCalledWith([3, 3]);
      expect(strokeRect).toHaveBeenCalledTimes(1);

      wrapper.unmount();
    } finally {
      document.documentElement.removeAttribute('data-theme');
    }
  });
});
