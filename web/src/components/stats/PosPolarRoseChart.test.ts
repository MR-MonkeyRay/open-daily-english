/**
 * @fileoverview Unit tests for `PosPolarRoseChart.vue`: empty states, descending
 * sorting, localized POS names & abbreviations, 6-petal `etc.` folding,
 * hover/pinning interactions, and honest `<0.1%` percentage display.
 */

import {mount} from '@vue/test-utils';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {initLocalePreference, LOCALE_STORAGE_KEY, setLocale} from '../../composables/i18n';
import PosPolarRoseChart from './PosPolarRoseChart.vue';

describe('PosPolarRoseChart.vue', () => {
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

  it('renders empty status note when items are empty or non-positive', () => {
    const wrapper = mount(PosPolarRoseChart, {
      props: {items: [{name: 'n', count: 0}]},
    });

    expect(wrapper.find('.stats-empty-note').text()).toBe('—');
    expect(wrapper.find('.pos-rose-svg').exists()).toBe(false);
    wrapper.unmount();
  });

  it('sorts petals descending, formats abbreviations and honest <0.1% shares, and updates center stamp on hover/pin', async () => {
    const wrapper = mount(PosPolarRoseChart, {
      props: {
        items: [
          {name: 'phrase', count: 1},
          {name: 'v', count: 499},
          {name: 'n', count: 1500},
        ],
        ariaLabel: 'Part of speech breakdown',
      },
    });

    const rows = wrapper.findAll('button.pos-rose-row');
    const petals = wrapper.findAll('path.pos-rose-petal');
    expect(rows).toHaveLength(3);
    expect(petals).toHaveLength(3);

    // The centre label defaults to the largest sector (n., 75%).
    expect(wrapper.find('.pos-rose-center-abbr').text()).toBe('n.');
    expect(wrapper.find('.pos-rose-center-pct').text()).toBe('75%');
    expect(rows[2]!.find('.pos-rose-abbr').text()).toBe('phr.');
    expect(rows[2]!.find('.pos-rose-pct').text()).toBe('<0.1%');

    // Hovering verb row updates the centre label and dims other sectors.
    await rows[1]!.trigger('mouseenter');
    expect(wrapper.find('.pos-rose-center-abbr').text()).toBe('v.');
    expect(wrapper.find('.pos-rose-center-pct').text()).toBe('25%');
    expect(petals[1]!.classes()).toContain('is-active');
    expect(petals[0]!.classes()).toContain('is-dim');

    // Leaving restores lead petal when nothing is pinned.
    await wrapper.find('.pos-rose-body').trigger('mouseleave');
    expect(wrapper.find('.pos-rose-center-abbr').text()).toBe('n.');

    // Clicking a petal pins it across mouseleave; clicking again unpins it.
    await petals[2]!.trigger('click');
    expect(rows[2]!.classes()).toContain('is-pinned');
    await wrapper.find('.pos-rose-body').trigger('mouseleave');
    expect(wrapper.find('.pos-rose-center-abbr').text()).toBe('phr.');
    expect(wrapper.find('.pos-rose-center-pct').text()).toBe('<0.1%');

    await rows[2]!.trigger('click');
    expect(rows[2]!.classes()).not.toContain('is-pinned');
    expect(wrapper.find('.pos-rose-center-abbr').text()).toBe('n.');

    wrapper.unmount();
  });

  it('folds items beyond 6 petals into an etc. petal and localizes POS full names', async () => {
    setLocale('zh-CN');
    const wrapper = mount(PosPolarRoseChart, {
      props: {
        items: [
          {name: 'n', count: 500},
          {name: 'v', count: 300},
          {name: 'adj', count: 200},
          {name: 'adv', count: 100},
          {name: 'phrase', count: 80},
          {name: 'prep', count: 40},
          {name: 'conj', count: 30},
          {name: 'custom', count: 10},
        ],
        ariaLabel: '词性分布',
      },
    });

    const rows = wrapper.findAll('button.pos-rose-row');
    expect(rows).toHaveLength(6);
    expect(rows[0]!.text()).toContain('名词');
    expect(rows[5]!.find('.pos-rose-abbr').text()).toBe('etc.');
    expect(rows[5]!.text()).toContain('其他');

    // aria-label on stage summarizes all 6 petals.
    const aria = wrapper.find('[role="img"]').attributes('aria-label') ?? '';
    expect(aria).toContain('名词');
    expect(aria).toContain('其他');

    wrapper.unmount();
  });
});
