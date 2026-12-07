/**
 * @fileoverview Unit tests for `StatsSkeleton.vue`: accessible busy state and
 * full-width Pulse Folio + dual-chart Bento skeleton structure.
 */

import {mount} from '@vue/test-utils';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {initLocalePreference, LOCALE_STORAGE_KEY, setLocale} from '../../composables/i18n';
import StatsSkeleton from './StatsSkeleton.vue';

describe('StatsSkeleton.vue', () => {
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

  it('renders masthead, 4-KPI ribbon, dual-chart stage, and Bento panel skeletons', () => {
    const wrapper = mount(StatsSkeleton);
    const root = wrapper.find('.stats-skeleton');
    expect(root.attributes('role')).toBe('status');
    expect(root.attributes('aria-busy')).toBe('true');
    expect(root.attributes('aria-label')).toBe('正在加载统计数据');

    expect(wrapper.findAll('.stats-skeleton-kpis .stats-skeleton-card')).toHaveLength(4);
    expect(wrapper.find('.stats-skeleton-chart').exists()).toBe(true);
    expect(wrapper.findAll('.stats-skeleton-chart-col')).toHaveLength(2);
    expect(wrapper.findAll('.stats-skeleton-panel')).toHaveLength(2);
    expect(wrapper.findAll('.skeleton-line').length).toBeGreaterThan(10);
    expect(wrapper.findAll('.skeleton-divider').length).toBeGreaterThanOrEqual(3);

    wrapper.unmount();
  });

  it('respects active locale fallback and explicit label prop', () => {
    setLocale('en');
    const defaultEn = mount(StatsSkeleton);
    expect(defaultEn.find('.stats-skeleton').attributes('aria-label')).toBe('Loading statistics');
    defaultEn.unmount();

    const custom = mount(StatsSkeleton, {props: {label: 'Custom loading'}});
    expect(custom.find('.stats-skeleton').attributes('aria-label')).toBe('Custom loading');
    custom.unmount();
  });
});
