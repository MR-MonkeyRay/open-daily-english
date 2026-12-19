/**
 * @fileoverview Unit tests for `InteractiveDonutChart.vue`: empty states,
 * descending sort & center readout, slice/chip hover & pinning, `__other__`
 * tail aggregation, full-circle single-slice rendering, honest `<0.1%`
 * formatting, and table toggle accessibility & exposed controls.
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

  it('renders empty note and omits SVG, chips, and toolbar when no positive items exist', () => {
    const wrapper = mount(InteractiveDonutChart, {
      props: {
        items: [
          {id: 'json', label: 'JSON', count: 0},
          {id: 'text', label: 'Text', count: -5},
        ],
        emptyText: 'No format data',
      },
    });

    expect(wrapper.find('.stats-empty-note').text()).toBe('No format data');
    expect(wrapper.find('.stats-donut-svg').exists()).toBe(false);
    expect(wrapper.find('.stats-table-toggle').exists()).toBe(false);
    wrapper.unmount();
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
    const rows = wrapper.findAll('table.stats-data-table tbody tr');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.text()).toContain('JSON');
    expect(rows[0]!.text()).toContain('100');
    expect(rows[0]!.text()).toContain('80%');

    await toggle.trigger('click');
    expect(toggle.attributes('aria-label')).toBe('View data table');
    expect(toggle.attributes('aria-pressed')).toBe('false');
    expect(wrapper.find('table.stats-data-table').exists()).toBe(false);

    wrapper.unmount();
  });

  it('updates center readout on hover and persists selection when pinned until unpinned', async () => {
    const wrapper = mount(InteractiveDonutChart, {
      props: {
        items: [
          {id: 'text', label: 'Text', count: 1},
          {id: 'json', label: 'JSON', count: 1500},
          {id: 'xml', label: 'XML', count: 499},
        ],
        ariaLabel: 'Response formats',
      },
    });

    // Default center readout displays Total + lead item (sorted descending: JSON, XML, Text).
    expect(wrapper.find('.stats-donut-center-label').text()).toBe('Total');
    expect(wrapper.find('.stats-donut-center-value').text()).toBe('2,000');
    expect(wrapper.find('.stats-donut-center-sub').text()).toBe('JSON 75%');

    // Tiny positive share renders honestly as <0.1% instead of 0%.
    const chips = wrapper.findAll('button.stats-donut-chip');
    expect(chips).toHaveLength(3);
    expect(chips[2]!.text()).toContain('Text');
    expect(chips[2]!.text()).toContain('<0.1%');

    // Hovering XML slice updates readout and dims non-active slices; mouseleave clears hover.
    const paths = wrapper.findAll('path.stats-donut-path');
    expect(paths).toHaveLength(3);
    await paths[1]!.trigger('mouseenter');
    expect(wrapper.find('.stats-donut-center-label').text()).toBe('XML');
    expect(wrapper.find('.stats-donut-center-value').text()).toBe('499');
    expect(paths[1]!.classes()).toContain('is-active');
    expect(paths[0]!.classes()).toContain('is-dim');

    await wrapper.find('.stats-donut-layout').trigger('mouseleave');
    expect(wrapper.find('.stats-donut-center-label').text()).toBe('Total');

    // Clicking a chip pins it across mouseleave; hovering another previews temporarily; clicking again unpins.
    await chips[1]!.trigger('click');
    expect(chips[1]!.classes()).toContain('is-pinned');
    await wrapper.find('.stats-donut-layout').trigger('mouseleave');
    expect(wrapper.find('.stats-donut-center-label').text()).toBe('XML');

    await chips[0]!.trigger('mouseenter');
    expect(wrapper.find('.stats-donut-center-label').text()).toBe('JSON');
    await wrapper.find('.stats-donut-layout').trigger('mouseleave');
    expect(wrapper.find('.stats-donut-center-label').text()).toBe('XML');

    await chips[1]!.trigger('click');
    expect(chips[1]!.classes()).not.toContain('is-pinned');
    expect(wrapper.find('.stats-donut-center-label').text()).toBe('Total');

    wrapper.unmount();
  });

  it('aggregates tail items into an Other slice and links hover/pin state with tail chips', async () => {
    const wrapper = mount(InteractiveDonutChart, {
      props: {
        maxSlices: 3,
        items: [
          {id: 'a', label: 'Alpha', count: 500},
          {id: 'b', label: 'Beta', count: 300},
          {id: 'c', label: 'Gamma', count: 120},
          {id: 'd', label: 'Delta', count: 80},
        ],
        ariaLabel: 'Categories',
      },
    });

    // 3 slices: Alpha, Beta, and aggregated Other (2 items: Gamma + Delta = 200).
    const paths = wrapper.findAll('path.stats-donut-path');
    expect(paths).toHaveLength(3);
    const chips = wrapper.findAll('button.stats-donut-chip');
    expect(chips).toHaveLength(4);

    // Hovering the aggregated __other__ slice highlights both tail chips and shows combined readout.
    await paths[2]!.trigger('mouseenter');
    expect(wrapper.find('.stats-donut-center-label').text()).toContain('2');
    expect(wrapper.find('.stats-donut-center-value').text()).toBe('200');
    expect(wrapper.find('.stats-donut-center-sub').text()).toBe('20%');
    expect(chips[2]!.classes()).toContain('is-active');
    expect(chips[3]!.classes()).toContain('is-active');
    expect(chips[0]!.classes()).not.toContain('is-active');

    // Hovering a tail chip activates the aggregated __other__ slice while displaying that chip's count.
    await wrapper.find('.stats-donut-layout').trigger('mouseleave');
    await chips[3]!.trigger('mouseenter');
    expect(paths[2]!.classes()).toContain('is-active');
    expect(wrapper.find('.stats-donut-center-label').text()).toBe('Delta');
    expect(wrapper.find('.stats-donut-center-value').text()).toBe('80');

    wrapper.unmount();
  });

  it('renders a full-circle arc for a single item and supports hideToolbar with exposed toggleTable', async () => {
    const wrapper = mount(InteractiveDonutChart, {
      props: {
        items: [{id: 'json', label: 'JSON', count: 125_000}],
        ariaLabel: 'Single format',
        hideToolbar: true,
      },
    });

    expect(wrapper.find('.stats-table-toggle').exists()).toBe(false);
    expect(wrapper.find('circle.stats-donut-arc').exists()).toBe(true);
    expect(wrapper.find('path.stats-donut-path').exists()).toBe(false);
    expect(wrapper.find('.stats-donut-center-value').text()).toBe('125K');

    const exposed = wrapper.vm as unknown as {showTable: boolean; toggleTable: () => void};
    expect(exposed.showTable).toBe(false);
    exposed.toggleTable();
    await wrapper.vm.$nextTick();
    expect(exposed.showTable).toBe(true);
    expect(wrapper.find('table.stats-data-table').exists()).toBe(true);

    wrapper.unmount();
  });

  it('uses countLabel for the data table count column when provided and defaults to Requests', async () => {
    const custom = mount(InteractiveDonutChart, {
      props: {
        items: [{id: 'idiom', label: 'Idiom', count: 42}],
        ariaLabel: 'Quote categories',
        countLabel: 'Quotes',
      },
    });
    await custom.get('button.stats-table-toggle').trigger('click');
    expect(custom.findAll('table.stats-data-table th').map((th) => th.text())).toEqual([
      'Category',
      'Quotes',
      'Share',
    ]);
    custom.unmount();

    const fallback = mount(InteractiveDonutChart, {
      props: {
        items: [{id: 'json', label: 'JSON', count: 10}],
        ariaLabel: 'Formats',
      },
    });
    await fallback.get('button.stats-table-toggle').trigger('click');
    expect(fallback.findAll('table.stats-data-table th').map((th) => th.text())).toEqual([
      'Category',
      'Requests',
      'Share',
    ]);
    fallback.unmount();
  });
});
