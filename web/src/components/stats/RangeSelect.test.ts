/**
 * @fileoverview Unit tests for `RangeSelect.vue`: hybrid 1-click quick preset
 * pills (`today`, `24h`, `7d`, `30d`), custom-range pill highlight, optgroup
 * grouping, exact 12-option order, accessible labeling, and `v-model` emission.
 */

import {mount} from '@vue/test-utils';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {initLocalePreference, LOCALE_STORAGE_KEY, setLocale} from '../../composables/i18n';
import {STATS_RANGES} from '../../types';
import RangeSelect from './RangeSelect.vue';

describe('RangeSelect.vue', () => {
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

  it('renders 4 quick preset pills plus rolling and calendar optgroups with all 12 options in exact order', async () => {
    const wrapper = mount(RangeSelect);
    const pills = wrapper.findAll('button.stats-range-pill');
    expect(pills).toHaveLength(4);
    expect(pills.map((p) => p.text())).toEqual(['今天', '24h', '7天', '30天']);
    expect(pills[2]!.attributes('aria-pressed')).toBe('true');

    await pills[3]!.trigger('click');
    expect(wrapper.emitted('update:modelValue')).toEqual([['30d']]);

    const select = wrapper.find('select');
    expect(select.exists()).toBe(true);
    expect(select.classes()).toContain('control-select');
    expect((select.element as HTMLSelectElement).value).toBe('7d');
    expect(select.attributes('aria-label')).toBe('选择统计时间段');

    const groups = wrapper.findAll('optgroup');
    expect(groups).toHaveLength(2);
    expect(groups[0]!.attributes('label')).toBe('滚动');
    expect(groups[1]!.attributes('label')).toBe('日历');

    const rollingValues = groups[0]!.findAll('option').map((o) => o.attributes('value'));
    const calendarValues = groups[1]!.findAll('option').map((o) => o.attributes('value'));
    expect(rollingValues).toEqual(['24h', '3d', '7d', '14d', '30d', '90d', '180d', '1y']);
    expect(calendarValues).toEqual(['today', 'week', 'month', 'year']);
    expect([...rollingValues, ...calendarValues]).toEqual([...STATS_RANGES]);

    wrapper.unmount();
  });

  it('highlights the more slot when a long-tail range is selected and updates labels in English', async () => {
    setLocale('en');
    const wrapper = mount(RangeSelect, {
      props: {modelValue: '90d'},
    });

    expect(wrapper.find('.stats-range-more').classes()).toContain('is-active');
    expect(wrapper.find('.stats-range-more-text').text()).toBe('Last 90 days');

    const groups = wrapper.findAll('optgroup');
    expect(groups[0]!.attributes('label')).toBe('Rolling');
    expect(groups[1]!.attributes('label')).toBe('Calendar');

    const select = wrapper.find('select');
    expect((select.element as HTMLSelectElement).value).toBe('90d');
    expect(select.attributes('aria-label')).toBe('Select statistics time range');

    await select.setValue('year');
    expect(wrapper.emitted('update:modelValue')).toEqual([['year']]);

    wrapper.unmount();
  });

  it('opens the theme-unified custom floating popover when clicking More and selects an option', async () => {
    const wrapper = mount(RangeSelect);
    expect(wrapper.find('.stats-range-popover').exists()).toBe(false);
    await wrapper.find('button.stats-range-more-btn').trigger('click');
    const pop = wrapper.find('.stats-range-popover');
    expect(pop.exists()).toBe(true);
    const opt90 = pop.findAll('button.stats-range-option').find((b) => b.text().includes('近 90 天'))!;
    await opt90.trigger('click');
    expect(wrapper.emitted('update:modelValue')).toEqual([['90d']]);
    expect(wrapper.find('.stats-range-popover').exists()).toBe(false);
    wrapper.unmount();
  });
});
