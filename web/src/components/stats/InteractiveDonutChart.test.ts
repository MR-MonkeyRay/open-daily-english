/**
 * @fileoverview Unit tests for `InteractiveDonutChart.vue` table toggle
 * accessibility pattern (stable accessible label + `aria-pressed`).
 */

import {mount} from '@vue/test-utils';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {initLocalePreference, LOCALE_STORAGE_KEY, setLocale} from '../../composables/i18n';
import InteractiveDonutChart from './InteractiveDonutChart.vue';

describe('InteractiveDonutChart.vue', () => {
  beforeEach(() => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    Object.defineProperty(navigator, 'languages', {configurable: true, value: ['en']});
    Object.defineProperty(navigator, 'language', {configurable: true, value: 'en'});
    initLocalePreference();
  });

  afterEach(() => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    initLocalePreference();
  });

  it('uses a stable accessible label with aria-pressed on the built-in table toggle', async () => {
    setLocale('en');
    const wrapper = mount(InteractiveDonutChart, {
      props: {
        items: [
          {id: 'json', label: 'JSON', count: 100},
          {id: 'text', label: 'Text', count: 25},
        ],
        ariaLabel: 'By format',
      },
    });

    const toggle = wrapper.find('button.stats-table-toggle');
    expect(toggle.exists()).toBe(true);
    expect(toggle.attributes('aria-label')).toBe('View data table');
    expect(toggle.attributes('title')).toBe('View data table');
    expect(toggle.attributes('aria-pressed')).toBe('false');

    await toggle.trigger('click');
    expect(toggle.attributes('aria-label')).toBe('View data table');
    expect(toggle.attributes('title')).toBe('View data table');
    expect(toggle.attributes('aria-pressed')).toBe('true');
    expect(wrapper.find('table.stats-data-table').exists()).toBe(true);

    await toggle.trigger('click');
    expect(toggle.attributes('aria-label')).toBe('View data table');
    expect(toggle.attributes('aria-pressed')).toBe('false');
    expect(wrapper.find('table.stats-data-table').exists()).toBe(false);

    wrapper.unmount();
  });
});
