/**
 * @fileoverview Unit tests for `RangeSelect.vue`: optgroup grouping, exact option
 * order, default `7d`, accessible labeling, and `v-model` emission.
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

  it('renders rolling and calendar optgroups with all 12 options in exact order and defaults to 7d', () => {
    const wrapper = mount(RangeSelect);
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

  it('updates labels in English and emits update:modelValue on change', async () => {
    setLocale('en');
    const wrapper = mount(RangeSelect, {
      props: {modelValue: '30d'},
    });

    const groups = wrapper.findAll('optgroup');
    expect(groups[0]!.attributes('label')).toBe('Rolling');
    expect(groups[1]!.attributes('label')).toBe('Calendar');

    const select = wrapper.find('select');
    expect((select.element as HTMLSelectElement).value).toBe('30d');
    expect(select.attributes('aria-label')).toBe('Select statistics time range');

    await select.setValue('year');
    expect(wrapper.emitted('update:modelValue')).toEqual([['year']]);

    wrapper.unmount();
  });
});
