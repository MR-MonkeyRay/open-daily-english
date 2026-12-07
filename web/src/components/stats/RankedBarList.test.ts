/**
 * @fileoverview Unit tests for `RankedBarList.vue`: compact inline bar ledger,
 * mono ranks, serif headword / italic POS modes, CEFR badge reuse, collapsible
 * `maxVisible` toggle, and interactive selection.
 */

import {mount} from '@vue/test-utils';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {initLocalePreference, LOCALE_STORAGE_KEY} from '../../composables/i18n';
import RankedBarList from './RankedBarList.vue';

describe('RankedBarList.vue', () => {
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

  it('renders compact inline bars with 01-style ranks, CEFR badges, collapsible overflow, and emits select', async () => {
    const wrapper = mount(RankedBarList, {
      props: {
        headword: true,
        interactive: true,
        showPercent: true,
        maxVisible: 2,
        items: [
          {name: 'serendipity', count: 100, cefr: 'C1'},
          {name: 'ephemeral', count: 50, cefr: 'C2'},
          {name: 'lucid', count: 25, cefr: null},
        ],
      },
    });

    expect(wrapper.find('ol.ranked-list').exists()).toBe(true);
    expect(wrapper.findAll('ol > li')).toHaveLength(2);

    const expandBtn = wrapper.find('button.ranked-expand-btn');
    expect(expandBtn.exists()).toBe(true);
    expect(expandBtn.text()).toContain('展开全部（3）');
    await expandBtn.trigger('click');

    const items = wrapper.findAll('ol > li');
    expect(items).toHaveLength(3);
    expect(items.map((li) => li.find('.ranked-rank').text())).toEqual(['01', '02', '03']);
    expect(items[0]!.find('.ranked-label').classes()).toContain('ranked-label-headword');

    const badge = items[0]!.find('.meta-badge.meta-badge-cefr');
    expect(badge.exists()).toBe(true);
    expect(badge.attributes('data-cefr')).toBe('C1');
    expect(badge.text()).toBe('C1');
    expect(items[2]!.find('.meta-badge').exists()).toBe(false);

    expect(items[0]!.find('.ranked-bar-fill').attributes('style')).toBe('width: 100%;');
    expect(items[1]!.find('.ranked-bar-fill').attributes('style')).toBe('width: 50%;');
    expect(items[2]!.find('.ranked-bar-fill').attributes('style')).toBe('width: 25%;');

    const buttons = wrapper.findAll('button.ranked-row-btn');
    expect(buttons).toHaveLength(3);
    await buttons[1]!.trigger('click');
    expect(wrapper.emitted('select')).toEqual([['ephemeral']]);

    wrapper.unmount();
  });

  it('renders non-interactive POS stamps and empty-state text when empty', () => {
    const wrapper = mount(RankedBarList, {
      props: {
        interactive: false,
        posStamp: true,
        items: [{name: 'n', label: 'n.', count: 1200}],
      },
    });
    expect(wrapper.find('button').exists()).toBe(false);
    expect(wrapper.find('.ranked-label').classes()).toContain('ranked-label-pos');
    expect(wrapper.find('.ranked-label').text()).toBe('n.');
    expect(wrapper.find('.ranked-count').text()).toBe('1,200');
    wrapper.unmount();

    const empty = mount(RankedBarList, {
      props: {
        items: [],
        emptyText: '暂无数据',
      },
    });
    expect(empty.find('ol').exists()).toBe(false);
    expect(empty.find('[role="status"]').text()).toBe('暂无数据');
    empty.unmount();
  });
});
