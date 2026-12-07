/**
 * @fileoverview Unit tests for `SegmentedBar.vue`: stacked share widths, CEFR tone
 * mapping, interactive click emission, and empty-state fallback.
 */

import {mount} from '@vue/test-utils';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {initLocalePreference, LOCALE_STORAGE_KEY} from '../../composables/i18n';
import SegmentedBar from './SegmentedBar.vue';

describe('SegmentedBar.vue', () => {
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

  it('renders stacked CEFR segments with proportional widths, legend, and click events', async () => {
    const wrapper = mount(SegmentedBar, {
      props: {
        palette: 'cefr',
        ariaLabel: 'CEFR 等级分布',
        items: [
          {name: 'A1', count: 200},
          {name: 'B1', count: 500},
          {name: 'C1', count: 300},
          {name: 'C2', count: 0},
        ],
      },
    });

    const segments = wrapper.findAll('button.segbar-segment');
    expect(segments).toHaveLength(3);
    expect(segments.map((s) => s.attributes('data-tone'))).toEqual([
      'cefr-a1',
      'cefr-b1',
      'cefr-c1',
    ]);
    expect(segments[0]!.attributes('style')).toBe('width: 20%;');
    expect(segments[1]!.attributes('style')).toBe('width: 50%;');
    expect(segments[2]!.attributes('style')).toBe('width: 30%;');

    // Clicking either a segment or its legend chip emits select(name).
    await segments[1]!.trigger('click');
    const legendBtns = wrapper.findAll('button.segbar-legend-btn');
    expect(legendBtns).toHaveLength(3);
    expect(legendBtns[2]!.text()).toContain('C1');
    expect(legendBtns[2]!.text()).toContain('300');
    expect(legendBtns[2]!.text()).toContain('30%');
    await legendBtns[2]!.trigger('click');

    expect(wrapper.emitted('select')).toEqual([['B1'], ['C1']]);
    wrapper.unmount();
  });

  it('renders empty state when all counts are zero', () => {
    const wrapper = mount(SegmentedBar, {
      props: {
        items: [{name: 'A1', count: 0}],
        emptyText: '暂无分布数据',
      },
    });
    expect(wrapper.find('.segbar-track').exists()).toBe(false);
    expect(wrapper.find('[role="status"]').text()).toBe('暂无分布数据');
    wrapper.unmount();
  });
});
