/**
 * @fileoverview Unit tests for `EndpointDomainChart.vue`: empty states, domain
 * filter buttons and reset, endpoint request ratios (including
 * zero-denominator edge cases), table toggle, tooltip formatting, and narrow
 * mobile horizontal bar orientation.
 */

import {mount} from '@vue/test-utils';
import type {ChartData, ChartOptions, TooltipItem} from 'chart.js';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {initLocalePreference, LOCALE_STORAGE_KEY, setLocale} from '../../composables/i18n';
import EndpointDomainChart, {type EndpointDatum} from './EndpointDomainChart.vue';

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

const SAMPLE_ITEMS: EndpointDatum[] = [
  {name: 'daily', label: 'Daily Word', count: 400},
  {name: 'daily_history', label: 'Daily History', count: 60},
  {name: 'daily_calendar', label: 'Daily Calendar', count: 40},
  {name: 'dictionary_lookup', label: 'Word Lookup', count: 300},
  {name: 'dictionary_search', label: 'Fuzzy Search', count: 120},
  {name: 'random_words', label: 'Random Words', count: 200},
  {name: 'random_quotes', label: 'Random Quotes', count: 80},
];

describe('EndpointDomainChart.vue', () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    Object.defineProperty(navigator, 'languages', {configurable: true, value: ['en']});
    Object.defineProperty(navigator, 'language', {configurable: true, value: 'en'});
    initLocalePreference();
  });

  afterEach(() => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    initLocalePreference();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
    vi.restoreAllMocks();
  });

  it('renders empty status note when all counts are zero or empty', () => {
    const wrapper = mount(EndpointDomainChart, {
      props: {
        items: [{name: 'daily', label: 'Daily Word', count: 0}],
        emptyText: 'No traffic yet',
      },
    });

    expect(wrapper.find('.stats-empty-note').text()).toBe('No traffic yet');
    expect(wrapper.find('.endpoint-domain-toolbar').exists()).toBe(false);
    wrapper.unmount();
  });

  it('uses short lookup and random labels in both languages', async () => {
    const wrapper = mount(EndpointDomainChart, {props: {items: SAMPLE_ITEMS}});
    const lookup = wrapper.get('[data-domain="lookup"]');
    const random = wrapper.get('[data-domain="random"]');
    expect(lookup.text()).toContain('Lookup');
    expect(random.text()).toContain('Random');
    setLocale('zh-CN');
    await wrapper.vm.$nextTick();
    expect(lookup.text()).toContain('查词');
    expect(random.text()).toContain('随机');
    expect(random.text()).not.toContain('随机探索');
    wrapper.unmount();
  });

  it('filters bar series by domain capsule, toggles back to all, and computes funnel ratios', async () => {
    const wrapper = mount(EndpointDomainChart, {
      props: {
        items: SAMPLE_ITEMS,
        ariaLabel: 'Traffic by endpoint',
      },
    });

    // Endpoint request ratios: lookup/search = 300/120 = 2.50×, archive/daily = (60+40)/400 = 25%.
    const funnelValues = wrapper.findAll('.endpoint-funnel-card dd').map((el) => el.text());
    expect(funnelValues).toEqual(['2.50×', '25%']);

    // Initially 'All' is active with all 7 endpoints sorted descending by count.
    const allPill = wrapper.findAll('button.endpoint-domain-pill')[0]!;
    expect(allPill.attributes('aria-pressed')).toBe('true');

    const getBarData = () =>
      wrapper.findComponent({name: 'BarChartStub'}).props('data') as ChartData<'bar', number[], string>;

    expect(getBarData().labels).toEqual([
      '/daily',
      '/lookup',
      '/words',
      '/search',
      '/quotes',
      '/history',
      '/calendar',
    ]);
    expect(getBarData().datasets[0]!.data).toEqual([400, 300, 200, 120, 80, 60, 40]);

    // Click 'Lookup' domain pill -> filters down to /lookup and /search.
    const lookupPill = wrapper.find('button.endpoint-domain-pill[data-domain="lookup"]');
    expect(lookupPill.exists()).toBe(true);
    await lookupPill.trigger('click');
    expect(lookupPill.attributes('aria-pressed')).toBe('true');
    expect(allPill.attributes('aria-pressed')).toBe('false');
    expect(getBarData().labels).toEqual(['/lookup', '/search']);
    expect(getBarData().datasets[0]!.data).toEqual([300, 120]);
    expect(wrapper.find('.endpoint-domain-body > .sr-only').text()).toBe(
      'Word Lookup: 300 · Fuzzy Search: 120',
    );

    // Clicking the active domain pill a second time resets selection to All.
    await lookupPill.trigger('click');
    expect(allPill.attributes('aria-pressed')).toBe('true');
    expect(lookupPill.attributes('aria-pressed')).toBe('false');
    expect(getBarData().labels).toHaveLength(7);

    // Tooltip title & label callbacks format route and overall share.
    const options = wrapper.findComponent({name: 'BarChartStub'}).props('options') as ChartOptions<'bar'>;
    const titleCb = options.plugins?.tooltip?.callbacks?.title as (items: Array<TooltipItem<'bar'>>) => string;
    const labelCb = options.plugins?.tooltip?.callbacks?.label as (item: TooltipItem<'bar'>) => string;
    expect(titleCb([{dataIndex: 0} as TooltipItem<'bar'>])).toBe('Daily Word (/daily)');
    expect(labelCb({parsed: {x: 0, y: 400}} as unknown as TooltipItem<'bar'>)).toBe('400 (33.3%)');

    wrapper.unmount();
  });

  it('labels calendar traffic as part of the ratio to all /daily requests in both languages', async () => {
    const wrapper = mount(EndpointDomainChart, {
      props: {
        items: [
          {name: 'daily', label: 'Daily Word', count: 400},
          {name: 'daily_calendar', label: 'Daily Calendar', count: 40},
        ],
      },
    });
    const ratio = wrapper.get('.endpoint-funnel-card:last-child');
    expect(ratio.get('dt').text()).toBe('(History + Calendar) ÷ /daily');
    expect(ratio.get('dd').text()).toBe('10%');
    setLocale('zh-CN');
    await wrapper.vm.$nextTick();
    expect(ratio.get('dt').text()).toBe('（历史列表＋日历）÷ /daily');
    expect(ratio.get('dd').text()).toBe('10%');
    wrapper.unmount();
  });

  it('handles zero-denominator funnel ratios gracefully', () => {
    const wrapper = mount(EndpointDomainChart, {
      props: {
        items: [
          {name: 'dictionary_lookup', label: 'Word Lookup', count: 25},
          {name: 'daily_history', label: 'Daily History', count: 12},
          {name: 'random_words', label: 'Random Words', count: 5},
        ],
      },
    });
    expect(wrapper.findAll('.endpoint-funnel-card dd').map((el) => el.text())).toEqual([
      '25 : 0',
      '12 : 0',
    ]);
    wrapper.unmount();

    const onlyRandom = mount(EndpointDomainChart, {
      props: {
        items: [{name: 'random_words', label: 'Random Words', count: 10}],
      },
    });
    expect(onlyRandom.findAll('.endpoint-funnel-card dd').map((el) => el.text())).toEqual([
      '—',
      '—',
    ]);
    // Only the non-empty random domain pill appears alongside 'All'.
    expect(onlyRandom.findAll('button.endpoint-domain-pill')).toHaveLength(2);
    onlyRandom.unmount();
  });

  it('toggles between chart canvas and accessible data table and switches to horizontal bars on narrow viewports', async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        matches: query === '(max-width: 640px)',
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    const wrapper = mount(EndpointDomainChart, {
      props: {
        items: SAMPLE_ITEMS.slice(0, 3),
        ariaLabel: 'Traffic by endpoint',
      },
    });

    const options = wrapper.findComponent({name: 'BarChartStub'}).props('options') as ChartOptions<'bar'>;
    expect(options.indexAxis).toBe('y');
    expect(wrapper.find('.endpoint-canvas-wrap').classes()).toContain('is-mobile-horiz');

    const toggle = wrapper.find('button.stats-table-toggle');
    expect(toggle.attributes('aria-pressed')).toBe('false');
    await toggle.trigger('click');
    expect(toggle.attributes('aria-pressed')).toBe('true');
    expect(wrapper.find('.stub-bar-chart').exists()).toBe(false);

    const rows = wrapper.findAll('table.stats-data-table tbody tr');
    expect(rows).toHaveLength(3);
    expect(rows[0]!.text()).toContain('Daily Word');
    expect(rows[0]!.text()).toContain('/daily');
    expect(rows[0]!.text()).toContain('400');

    await toggle.trigger('click');
    expect(wrapper.find('.stub-bar-chart').exists()).toBe(true);
    wrapper.unmount();
  });

  it('applies the active domain filter to the table and screen-reader summary, and resets to All when the group disappears', async () => {
    const wrapper = mount(EndpointDomainChart, {
      props: {
        items: SAMPLE_ITEMS,
        ariaLabel: 'Traffic by endpoint',
      },
    });

    const getBarData = () =>
      wrapper.findComponent({name: 'BarChartStub'}).props('data') as ChartData<'bar', number[], string>;

    // Default aria summary reflects the overall lead endpoint (Daily Word: 400).
    expect(wrapper.find('.endpoint-canvas-wrap').attributes('aria-label')).toBe(
      'Traffic by endpoint: Daily Word (400)',
    );

    // Filter to Lookup: aria summary, sr-only list, and data table all use the filtered rows.
    await wrapper.get('button.endpoint-domain-pill[data-domain="lookup"]').trigger('click');
    expect(wrapper.find('.endpoint-canvas-wrap').attributes('aria-label')).toBe(
      'Traffic by endpoint: Word Lookup (300)',
    );
    expect(wrapper.find('.endpoint-domain-body > .sr-only').text()).toBe(
      'Word Lookup: 300 · Fuzzy Search: 120',
    );

    await wrapper.get('button.stats-table-toggle').trigger('click');
    const filteredRows = wrapper.findAll('table.stats-data-table tbody tr');
    expect(filteredRows).toHaveLength(2);
    expect(filteredRows.map((r) => r.find('.endpoint-route-tag').text())).toEqual([
      '/lookup',
      '/search',
    ]);

    // Switch back to chart view, then drop all lookup traffic as if the range changed.
    await wrapper.get('button.stats-table-toggle').trigger('click');
    await wrapper.setProps({
      items: SAMPLE_ITEMS.filter((item) => !item.name.startsWith('dictionary_')),
    });

    expect(wrapper.find('button.endpoint-domain-pill[data-domain="lookup"]').exists()).toBe(false);
    const allPill = wrapper.findAll('button.endpoint-domain-pill')[0]!;
    expect(allPill.classes()).toContain('is-active');
    expect(allPill.attributes('aria-pressed')).toBe('true');
    expect(getBarData().labels).toEqual(['/daily', '/words', '/quotes', '/history', '/calendar']);
    expect(wrapper.find('.endpoint-canvas-wrap').attributes('aria-label')).toBe(
      'Traffic by endpoint: Daily Word (400)',
    );

    // When lookup traffic returns later, selection remains on All rather than re-filtering.
    await wrapper.setProps({items: SAMPLE_ITEMS});
    expect(wrapper.findAll('button.endpoint-domain-pill')[0]!.attributes('aria-pressed')).toBe('true');
    expect(getBarData().labels).toHaveLength(7);

    wrapper.unmount();
  });
});
