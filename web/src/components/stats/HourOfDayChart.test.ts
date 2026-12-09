/**
 * @fileoverview Unit tests for `HourOfDayChart.vue`: default 4×6 circadian quadrant
 * heatmap matrix, live hour readout, switching to 24-hour Chart.js vertical columns
 * with peak dot + in-progress dashed outline, and in-place data table toggle.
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

function mountHourChart(
  hours: number[],
  inProgressHour?: number | null,
  initialMode: 'matrix' | 'bars' = 'matrix',
) {
  return mount(HourOfDayChart, {props: {hours, inProgressHour, initialMode}});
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

  it('renders 4×6 circadian heatmap matrix by default, updates live readout on hover, and switches to 24h bars & table', async () => {
    const hours = [
      0, 3, 1, 0, 0, 0, 2, 9, 30, 41, 38, 35,
      33, 40, 37, 36, 30, 28, 25, 31, 34, 29, 18, 7,
    ];
    const wrapper = mountHourChart(hours);

    expect(wrapper.find('.stats-chart-toolbar').text()).toContain('高峰 09:00（41）');
    const matrixStage = wrapper.find('.circadian-matrix-stage');
    expect(matrixStage.attributes('role')).toBe('group');
    expect(matrixStage.attributes('aria-label')).toContain('09:00');
    expect(wrapper.findAll('.circadian-row')).toHaveLength(4);
    expect(wrapper.findAll('.circadian-cell')).toHaveLength(24);
    expect(wrapper.findAll('.circadian-cell')[9]!.attributes('aria-label')).toContain('09:00');
    expect(wrapper.find('.circadian-readout').text()).toContain('09:00–09:59');
    expect(wrapper.find('.circadian-readout').text()).toContain('41');

    // Hovering hour 13 updates readout immediately
    await wrapper.findAll('.circadian-cell')[13]!.trigger('mouseenter');
    expect(wrapper.find('.circadian-readout').text()).toContain('13:00–13:59');
    expect(wrapper.find('.circadian-readout').text()).toContain('40');

    // Switch to 24-hour Bar columns view
    const modeBtns = wrapper.findAll('.stats-mode-btn');
    await modeBtns[1]!.trigger('click');

    const stub = wrapper.findComponent({name: 'BarChartStub'});
    expect(stub.exists()).toBe(true);
    const data = stub.props('data') as ChartData<'bar', number[], string>;
    const plugins = stub.props('plugins') as Array<Plugin<'bar'>>;
    expect(data.labels).toHaveLength(24);
    expect(data.labels![0]).toBe('00:00');
    expect(data.labels![9]).toBe('09:00');

    const dataset = data.datasets[0]!;
    const colors = dataset.backgroundColor as string[];
    expect(colors[0]).toBe('#5d8d83');
    expect(colors[9]).toBe('#1b5e54');

    const peakPlugin = plugins.find((p) => p.id === 'peakHourDot');
    expect(peakPlugin).toBeDefined();
    const arc = vi.fn();
    peakPlugin!.afterDatasetsDraw!(
      {
        ctx: {save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), arc, fill: vi.fn(), fillStyle: ''},
        getDatasetMeta: () => ({
          data: Array.from({length: 24}, (_, i) => (i === 9 ? {x: 88, y: 30} : {x: i * 10, y: 60})),
        }),
      } as unknown as Chart<'bar'>,
      {},
      {},
      false,
    );
    expect(arc).toHaveBeenCalledWith(88, 25, 2.25, 0, Math.PI * 2);

    // Toggle in-place table
    await wrapper.find('button.stats-table-toggle').trigger('click');
    const rows = wrapper.findAll('table.doc-table tbody tr');
    expect(rows).toHaveLength(24);
    expect(rows[9]!.text()).toContain('09:00');
    expect(rows[9]!.text()).toContain('峰值');
    expect(rows[9]!.text()).toContain('41');

    wrapper.unmount();
  });

  it('renders empty aria summary and omits peak highlighting when all hours are zero', async () => {
    setLocale('en');
    const wrapper = mountHourChart(Array.from({length: 24}, () => 0), null, 'bars');

    const data = wrapper
      .findComponent({name: 'BarChartStub'})
      .props('data') as ChartData<'bar', number[], string>;
    const colors = data.datasets[0]!.backgroundColor as string[];
    expect(new Set(colors).size).toBe(1);

    expect(wrapper.find('[role="img"]').attributes('aria-label')).toContain('no request data');
    await wrapper.find('button.stats-table-toggle').trigger('click');
    expect(wrapper.find('.stats-peak-tag').exists()).toBe(false);
    wrapper.unmount();
  });

  it('marks the current in-progress hour in tooltip, table, and canvas outline, and uses secondary ink for dark ticks', async () => {
    document.documentElement.setAttribute('data-theme', 'dark');
    try {
      const hours = Array.from({length: 24}, (_, h) => (h <= 10 ? h * 5 : 0));
      const wrapper = mountHourChart(hours, 10, 'bars');
      const stub = wrapper.findComponent({name: 'BarChartStub'});
      const options = stub.props('options') as ChartOptions<'bar'>;
      const plugins = stub.props('plugins') as Array<Plugin<'bar'>>;

      expect(options.scales?.x?.ticks?.color).toBe('#adb8b3');
      expect(options.scales?.y?.ticks?.color).toBe('#adb8b3');

      const titleCb = options.plugins?.tooltip?.callbacks?.title as (
        items: Array<TooltipItem<'bar'>>,
      ) => string;
      expect(titleCb([{dataIndex: 10} as TooltipItem<'bar'>])).toBe('10:00（进行中）');
      expect(titleCb([{dataIndex: 9} as TooltipItem<'bar'>])).toBe('09:00');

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

      await wrapper.find('button.stats-table-toggle').trigger('click');
      const rows = wrapper.findAll('tbody tr');
      expect(rows[10]!.find('.stats-progress-tag').text()).toBe('进行中');
      expect(rows[9]!.find('.stats-progress-tag').exists()).toBe(false);

      wrapper.unmount();
    } finally {
      document.documentElement.removeAttribute('data-theme');
    }
  });
});
