/**
 * @fileoverview Unit tests for `HourOfDayChart.vue`: 24-hour bars, peak highlighting,
 * localized aria summary, and `<details>` data table fallback.
 */

import {mount} from '@vue/test-utils';
import type {ChartData} from 'chart.js';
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
      },
      setup() {
        return () => h('canvas', {class: 'stub-bar-chart'});
      },
    }),
  };
});

function mountHourChart(hours: number[]) {
  return mount(HourOfDayChart, {props: {hours}});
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
});
