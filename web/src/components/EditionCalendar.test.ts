/**
 * @fileoverview Unit tests for `EditionCalendar.vue`: month grid layout, stored-edition
 * cells, bounded month navigation, caching, rollover refresh, and failure handling.
 */

import {flushPromises, mount, type VueWrapper} from '@vue/test-utils';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {nextTick} from 'vue';
import {initLocalePreference, LOCALE_STORAGE_KEY, setLocale} from '../composables/i18n';
import type {DailyCalendar} from '../types';
import EditionCalendar from './EditionCalendar.vue';

const MONTHS: Record<string, DailyCalendar> = {
  '2026-10': {
    month: '2026-10',
    first_date: '2026-10-20',
    last_date: '2026-11-29',
    days: [{date: '2026-10-20', word: 'nostalgia', cefr: 'B2', zh: '怀旧'}],
  },
  '2026-11': {
    month: '2026-11',
    first_date: '2026-10-20',
    last_date: '2026-11-29',
    days: [
      {date: '2026-11-27', word: 'ephemeral', cefr: 'C2', zh: '短暂的'},
      {date: '2026-11-28', word: 'pragmatic', cefr: 'B1'},
      {date: '2026-11-29', word: 'serendipity', cefr: 'C1', zh: '机缘巧合'},
    ],
  },
};

function calendarResponse(month: string, serverDate = '2026-11-29'): Response {
  const data = MONTHS[month] ?? {month, first_date: '2026-10-20', last_date: '2026-11-29', days: []};
  return new Response(JSON.stringify({data, meta: {server_date: serverDate}}), {
    status: 200,
    headers: {'content-type': 'application/json'},
  });
}

const WORD_FIXTURES: Record<string, {ipa: {uk: string; us: string}; senses: Array<{pos: string; zh: string; en: string}>}> = {
  ephemeral: {
    ipa: {uk: '/ɪˈfem.ər.əl/', us: '/ɪˈfem.ɚ.əl/'},
    senses: [{pos: 'adj', zh: '短暂的；朝生暮死的', en: 'lasting for a very short time'}],
  },
  pragmatic: {
    ipa: {uk: '/præɡˈmæt.ɪk/', us: '/præɡˈmæt̬.ɪk/'},
    senses: [{pos: 'adj', zh: '务实的；实用主义的', en: 'dealing with things sensibly and realistically'}],
  },
  serendipity: {
    ipa: {uk: '/ˌser.ənˈdɪp.ə.ti/', us: '/ˌser.ənˈdɪp.ə.t̬i/'},
    senses: [{pos: 'n', zh: '机缘巧合', en: 'the occurrence of events by chance in a happy way'}],
  },
  nostalgia: {
    ipa: {uk: '/nɒˈstæl.dʒə/', us: '/nɑːˈstæl.dʒə/'},
    senses: [{pos: 'n', zh: '怀旧；乡愁', en: 'a sentimental longing for the past'}],
  },
};

const fetchMock = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>(async (input) => {
  const rawUrl = String(input);
  if (rawUrl.startsWith('/api/v1/dictionary/')) {
    const seg = decodeURIComponent(rawUrl.slice('/api/v1/dictionary/'.length).split('?')[0] ?? '');
    const word = seg.endsWith('.json') ? seg.slice(0, -'.json'.length) : seg;
    const entry = WORD_FIXTURES[word.toLowerCase()];
    if (!entry) {
      return new Response(JSON.stringify({detail: 'not found'}), {status: 404});
    }
    return new Response(
      JSON.stringify({data: {id: 1, word, ipa: entry.ipa, senses: entry.senses}, meta: {server_date: '2026-11-29'}}),
      {status: 200, headers: {'content-type': 'application/json'}},
    );
  }
  const month = new URL(rawUrl, 'http://localhost').searchParams.get('month') ?? '2026-11';
  if (month > '2026-11') {
    return new Response(JSON.stringify({detail: 'month must be YYYY-MM not exceeding server local month'}), {
      status: 400,
    });
  }
  return calendarResponse(month);
});

function calendarUrls(): string[] {
  return fetchMock.mock.calls.map(([u]) => String(u)).filter((u) => u.startsWith('/api/v1/daily/calendar'));
}

function mountCalendar(props: {serverDate?: string; selectedDate?: string} = {}): VueWrapper {
  return mount(EditionCalendar, {
    props: {serverDate: '2026-11-29', selectedDate: '2026-11-29', ...props},
  });
}

describe('EditionCalendar.vue', () => {
  beforeEach(() => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    Object.defineProperty(navigator, 'languages', {configurable: true, value: ['zh-CN']});
    Object.defineProperty(navigator, 'language', {configurable: true, value: 'zh-CN'});
    initLocalePreference();
    fetchMock.mockClear();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    initLocalePreference();
  });

  it('lays out a Monday-first month with stored words, today, future days, and the viewed date', async () => {
    const wrapper = mountCalendar({selectedDate: '2026-11-28'});
    expect(wrapper.find('.cal-grid-skeleton').exists()).toBe(true);
    expect(wrapper.find('section.edition-calendar').attributes('aria-label')).toBe('日历');
    expect(wrapper.find('section.edition-calendar').attributes('aria-labelledby')).toBeUndefined();
    expect(wrapper.find('.cal-eyebrow').exists()).toBe(false);
    expect(wrapper.find('.cal-legend-note').exists()).toBe(false);
    expect(wrapper.find('#edition-calendar-heading').text()).toBe('日历');
    expect(wrapper.find('.cal-summary').exists()).toBe(false);
    await flushPromises();

    expect(calendarUrls()).toEqual(['/api/v1/daily/calendar.json?month=2026-11']);
    expect(wrapper.find('section.edition-calendar').attributes('aria-label')).toBe('日历');
    expect(wrapper.find('#edition-calendar-heading').text()).toBe('2026年11月');
    expect(wrapper.find('.cal-summary').exists()).toBe(false);
    expect(wrapper.findAll('.cal-weekday').map((w) => w.text())).toEqual(['一', '二', '三', '四', '五', '六', '日']);

    // 2026-11-01 is a Sunday: six leading pads, then 30 days, padded to six weeks.
    const cells = wrapper.findAll('.cal-cell');
    expect(cells).toHaveLength(42);
    expect(cells.slice(0, 6).every((c) => c.classes('is-padding'))).toBe(true);
    expect(cells[6]!.text()).toBe('1');
    expect(cells[6]!.classes()).toContain('is-weekend');
    expect(cells[6]!.attributes('aria-hidden')).toBe('true');

    const stored = wrapper.findAll('.cal-cell.has-edition');
    expect(stored.map((c) => c.find('.cal-word').text())).toEqual(['ephemeral', 'pragmatic', 'serendipity']);
    expect(stored[0]!.find('.cal-gloss').text()).toBe('短暂的');
    expect(stored[0]!.find('.cal-day').attributes('data-cefr')).toBe('c');
    expect(stored[1]!.find('.cal-day').attributes('data-cefr')).toBe('b');
    expect(stored[1]!.find('.cal-gloss').exists()).toBe(false);

    const todayCell = wrapper.find('.cal-cell.is-today');
    expect(todayCell.find('.cal-word').text()).toBe('serendipity');
    expect(todayCell.find('.cal-day').attributes('aria-current')).toBe('date');
    expect(todayCell.find('.cal-day').attributes('aria-label')).toBe('2026年11月29日星期日：serendipity (C1)，今日');

    const viewing = wrapper.find('.cal-cell.is-selected');
    expect(viewing.find('.cal-word').text()).toBe('pragmatic');
    expect(viewing.find('.cal-day').attributes('aria-label')).toContain('，正在查看');

    const future = wrapper.findAll('.cal-cell.is-future');
    expect(future.map((c) => c.text())).toEqual(['30']);
    // Days without an edition are not buttons.
    expect(wrapper.findAll('button.cal-day')).toHaveLength(3);

    // Hovering over another date must NOT change the right-pane preview (selection is click-only)
    expect(wrapper.find('.tearoff-word').text()).toBe('pragmatic');
    expect(wrapper.find('.tearoff-ipa-row').text()).toContain('/præɡˈmæt.ɪk/');
    expect(wrapper.find('.tearoff-sense-list').text()).toContain('adj.');
    expect(wrapper.find('.tearoff-sense-list').text()).toContain('务实的；实用主义的');

    await stored[0]!.find('button').trigger('mouseenter');
    await flushPromises();
    expect(wrapper.find('.tearoff-word').text()).toBe('pragmatic');

    // Clicking a date updates the right pane with its word, IPA, POS, and translation
    await stored[0]!.find('button').trigger('click');
    await flushPromises();
    expect(wrapper.emitted('select')).toEqual([['2026-11-27']]);
    expect(wrapper.find('.tearoff-word').text()).toBe('ephemeral');
    expect(wrapper.find('.tearoff-ipa-row').text()).toContain('/ɪˈfem.ər.əl/');
    expect(wrapper.find('.tearoff-sense-list').text()).toContain('adj.');
    expect(wrapper.find('.tearoff-sense-list').text()).toContain('短暂的；朝生暮死的');

    // CTA reads "查看详情" (not "阅读本期" or "查询单词") and emits lookup-word with the selected headword
    const lookupBtn = wrapper.find('.tearoff-open-btn');
    expect(lookupBtn.text()).toContain('查看详情');
    expect(lookupBtn.text()).not.toContain('查询单词');
    expect(lookupBtn.text()).not.toContain('阅读本期');
    await lookupBtn.trigger('click');
    expect(wrapper.emitted('lookup-word')).toEqual([['ephemeral']]);
  });

  it('uses Sunday-first weeks and English labels in English', async () => {
    setLocale('en');
    const wrapper = mountCalendar();
    expect(wrapper.find('section.edition-calendar').attributes('aria-label')).toBe('Calendar');
    expect(wrapper.find('#edition-calendar-heading').text()).toBe('Calendar');
    await flushPromises();

    expect(wrapper.find('section.edition-calendar').attributes('aria-label')).toBe('Calendar');
    expect(wrapper.find('.cal-title').text()).toBe('November 2026');
    expect(wrapper.findAll('.cal-weekday').map((w) => w.text())).toEqual([
      'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat',
    ]);
    expect(wrapper.findAll('.cal-cell')).toHaveLength(35);
    expect(wrapper.findAll('.cal-cell')[0]!.text()).toBe('1');
    expect(wrapper.find('.cal-summary').exists()).toBe(false);
    expect(wrapper.find('.tearoff-open-btn').text()).toContain('View details');
    expect(wrapper.find('.cal-cell.is-today .cal-day').attributes('aria-label')).toBe(
      'Sunday, November 29, 2026: serendipity (C1), today, now viewing',
    );
  });

  it('navigates only between the first stored month and the server month, reusing fetched months', async () => {
    const wrapper = mountCalendar();
    await flushPromises();
    const [prev, current, next] = wrapper.findAll('.cal-nav button');
    expect(prev!.attributes('disabled')).toBeUndefined();
    expect(current!.attributes('disabled')).toBeDefined();
    expect(next!.attributes('disabled')).toBeDefined();

    await prev!.trigger('click');
    await flushPromises();
    expect(wrapper.find('.cal-title').text()).toBe('2026年10月');
    expect(wrapper.findAll('.cal-cell.has-edition').map((c) => c.find('.cal-word').text())).toEqual(['nostalgia']);
    expect(prev!.attributes('disabled')).toBeDefined();
    expect(next!.attributes('disabled')).toBeUndefined();
    expect(wrapper.find('.cal-summary').exists()).toBe(false);

    await current!.trigger('click');
    await flushPromises();
    expect(wrapper.find('.cal-title').text()).toBe('2026年11月');
    expect(calendarUrls()).toEqual([
      '/api/v1/daily/calendar.json?month=2026-11',
      '/api/v1/daily/calendar.json?month=2026-10',
    ]);
  });

  it('follows the viewed date into another month', async () => {
    const wrapper = mountCalendar();
    await flushPromises();
    await wrapper.setProps({selectedDate: '2026-10-20'});
    await flushPromises();
    expect(wrapper.find('.cal-title').text()).toBe('2026年10月');
    expect(wrapper.find('.cal-cell.is-selected .cal-word').text()).toBe('nostalgia');

    // A requested date without an edition is still marked, on its blank cell.
    await wrapper.setProps({selectedDate: '2026-10-05'});
    expect(wrapper.find('.cal-cell.is-selected .cal-day-blank').text()).toBe('5');
  });

  it('starts from the server month when the date is unknown or the server rejects the month', async () => {
    const unknown = mountCalendar({serverDate: '', selectedDate: ''});
    await flushPromises();
    expect(calendarUrls()).toEqual(['/api/v1/daily/calendar.json']);
    expect(unknown.find('.cal-title').text()).toBe('2026年11月');
    // The response's server date bounds navigation until the prop arrives.
    expect(unknown.findAll('.cal-nav button')[2]!.attributes('disabled')).toBeDefined();
    expect(unknown.find('.cal-cell.is-today .cal-word').text()).toBe('serendipity');

    fetchMock.mockClear();
    const future = mountCalendar({serverDate: '', selectedDate: '2027-03-01'});
    await flushPromises();
    expect(calendarUrls()).toEqual(['/api/v1/daily/calendar.json?month=2027-03', '/api/v1/daily/calendar.json']);
    expect(future.find('.cal-title').text()).toBe('2026年11月');
    expect(future.find('[role="alert"]').exists()).toBe(false);
  });

  it('revalidates the affected month when the server date rolls over', async () => {
    const wrapper = mountCalendar();
    await flushPromises();
    await wrapper.setProps({serverDate: '2026-11-30'});
    await flushPromises();
    const lastCall = fetchMock.mock.calls.at(-1)!;
    expect(String(lastCall[0])).toBe('/api/v1/daily/calendar.json?month=2026-11');
    expect((lastCall[1] as RequestInit).cache).toBe('no-cache');
    // The grid stays in place while the refresh runs.
    expect(wrapper.find('.cal-grid-skeleton').exists()).toBe(false);
  });

  it('drops malformed days and shows a note for months without editions', async () => {
    fetchMock.mockImplementationOnce(async () =>
      new Response(
        JSON.stringify({
          data: {
            month: '2026-11',
            days: [
              {date: '2026-11-03', word: 'valid'},
              {date: '2026-12-01', word: 'other-month'},
              {date: '2026-11-04', word: '  '},
              {date: 'nope', word: 'bad-date'},
              null,
            ],
          },
          meta: {server_date: '2026-11-29'},
        }),
      ),
    );
    const wrapper = mountCalendar();
    await flushPromises();
    expect(wrapper.findAll('.cal-cell.has-edition').map((c) => c.find('.cal-word').text())).toEqual(['valid']);
    // Without first_date there is nothing earlier to visit.
    expect(wrapper.findAll('.cal-nav button')[0]!.attributes('disabled')).toBeDefined();

    fetchMock.mockImplementationOnce(async () =>
      new Response(JSON.stringify({data: {month: '2026-11', days: []}, meta: {}})),
    );
    const empty = mountCalendar();
    await flushPromises();
    expect(empty.find('.cal-empty-note').text()).toBe('暂无内容');
    expect(empty.find('.cal-summary').exists()).toBe(false);
  });

  it('shows a retryable error, keeping a loaded grid in place when a later month fails', async () => {
    fetchMock.mockImplementationOnce(async () =>
      new Response(JSON.stringify({detail: 'Calendar backend exploded'}), {status: 500}),
    );
    const wrapper = mountCalendar();
    await flushPromises();
    expect(wrapper.find('.cal-state[role="alert"]').text()).toContain('Calendar backend exploded');
    expect(wrapper.find('.cal-title').text()).toBe('日历');
    expect(wrapper.find('.cal-title').text()).not.toContain('加载');

    setLocale('en');
    await flushPromises();
    expect(wrapper.find('.cal-title').text()).toBe('Calendar');
    expect(wrapper.find('.cal-title').text()).not.toContain('Loading');
    setLocale('zh-CN');
    await flushPromises();

    await wrapper.find('.cal-state button').trigger('click');
    await flushPromises();
    expect(wrapper.find('.cal-state').exists()).toBe(false);
    expect(wrapper.find('.cal-title').text()).toBe('2026年11月');

    fetchMock.mockImplementationOnce(async () => {
      throw new TypeError('network down');
    });
    await wrapper.findAll('.cal-nav button')[0]!.trigger('click');
    await flushPromises();
    expect(wrapper.find('.cal-inline-alert').text()).toContain('无法连接服务器');
    expect(wrapper.find('.cal-title').text()).toBe('2026年11月');

    await wrapper.find('.cal-inline-alert button').trigger('click');
    await flushPromises();
    expect(wrapper.find('.cal-inline-alert').exists()).toBe(false);
    expect(wrapper.find('.cal-title').text()).toBe('2026年10月');
  });

  it('ignores a slow month response after the reader moved on', async () => {
    const pending: {releaseOctober?: () => void} = {};
    const wrapper = mountCalendar();
    await flushPromises();
    fetchMock.mockImplementationOnce(
      (input) =>
        new Promise<Response>((resolve, reject) => {
          const signal = (fetchMock.mock.calls.at(-1)![1] as RequestInit).signal!;
          signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          pending.releaseOctober = () => resolve(calendarResponse(new URL(String(input), 'http://x').searchParams.get('month')!));
        }),
    );
    await wrapper.findAll('.cal-nav button')[0]!.trigger('click');
    expect(wrapper.find('.cal-viewport').classes()).toContain('is-loading');
    // "This month" is cached, so it cancels the October request.
    await wrapper.findAll('.cal-nav button')[1]!.trigger('click');
    pending.releaseOctober?.();
    await flushPromises();
    expect(wrapper.find('.cal-title').text()).toBe('2026年11月');
    expect(wrapper.find('.cal-viewport').classes()).not.toContain('is-loading');
    expect(wrapper.findAll('.cal-cell.has-edition')).toHaveLength(3);
  });

  it('requests the new month when the implicit cold load returns last month, without overriding navigation', async () => {
    let resolveInitial!: (resp: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => {
      resolveInitial = resolve;
    }));
    const wrapper = mountCalendar({serverDate: '', selectedDate: ''});
    await wrapper.setProps({serverDate: '2026-11-29', selectedDate: '2026-11-29'});
    resolveInitial(calendarResponse('2026-10', '2026-10-31'));
    await flushPromises();

    expect(calendarUrls()).toEqual(['/api/v1/daily/calendar.json', '/api/v1/daily/calendar.json?month=2026-11']);
    expect(wrapper.get('.cal-title').text()).toBe('2026年11月');
    expect(wrapper.get('.cal-cell.is-selected .cal-word').text()).toBe('serendipity');

    await wrapper.findAll('.cal-nav button')[0]!.trigger('click');
    await flushPromises();
    expect(wrapper.get('.cal-title').text()).toBe('2026年10月');
    expect(wrapper.get('.cal-cell.has-edition .cal-word').text()).toBe('nostalgia');
    wrapper.unmount();
  });

  it('keeps an explicit history selection when the superseded implicit request finishes late', async () => {
    let resolveInitial!: (resp: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => {
      resolveInitial = resolve;
    }));
    const wrapper = mountCalendar({serverDate: '', selectedDate: ''});
    await wrapper.setProps({serverDate: '2026-11-29', selectedDate: '2026-10-20'});
    await flushPromises();
    resolveInitial(calendarResponse('2026-11'));
    await flushPromises();
    expect(calendarUrls()).toEqual(['/api/v1/daily/calendar.json', '/api/v1/daily/calendar.json?month=2026-10']);
    expect(wrapper.get('.cal-title').text()).toBe('2026年10月');
    expect(wrapper.get('.cal-cell.is-selected .cal-word').text()).toBe('nostalgia');
    wrapper.unmount();
  });

  it('does not abort or duplicate the implicit cold-load request when serverDate and selectedDate arrive first', async () => {
    let resolveInitial!: (resp: Response) => void;
    let initialSignal: AbortSignal | null | undefined;
    fetchMock.mockImplementationOnce(
      (_input, init) =>
        new Promise<Response>((resolve, reject) => {
          initialSignal = init?.signal;
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          resolveInitial = resolve;
        }),
    );

    const wrapper = mountCalendar({serverDate: '', selectedDate: ''});
    expect(calendarUrls()).toEqual(['/api/v1/daily/calendar.json']);
    expect(initialSignal?.aborted).toBe(false);

    // Server date and selected date arrive (e.g. from /api/v1/meta) while calendar is still pending.
    await wrapper.setProps({serverDate: '2026-11-29', selectedDate: '2026-11-29'});
    await flushPromises();

    expect(initialSignal?.aborted).toBe(false);
    expect(calendarUrls()).toEqual(['/api/v1/daily/calendar.json']);

    resolveInitial(calendarResponse('2026-11'));
    await flushPromises();

    expect(wrapper.find('.cal-title').text()).toBe('2026年11月');
    expect(wrapper.find('.cal-cell.is-today .cal-word').text()).toBe('serendipity');
    expect(wrapper.find('.cal-cell.is-selected .cal-word').text()).toBe('serendipity');
    expect(calendarUrls()).toEqual(['/api/v1/daily/calendar.json']);
  });

  it('switches cleanly between grid (月历) and word-list (词单) layers with ARIA keyboard roving and synced selection', async () => {
    const wrapper = mount(EditionCalendar, {
      attachTo: document.body,
      props: {serverDate: '2026-11-29', selectedDate: '2026-11-29'},
    });
    await flushPromises();

    const [gridTab, listTab] = wrapper.findAll('.cal-mode-seg [role="tab"]');
    expect(gridTab!.attributes('aria-selected')).toBe('true');
    expect(listTab!.attributes('aria-selected')).toBe('false');
    expect(wrapper.find('.cal-grid-layer').classes()).not.toContain('is-hidden-mode');
    expect(wrapper.find('.cal-wordlist-layer').classes()).not.toContain('is-active-mode');

    // Switch to 词单 via click
    await listTab!.trigger('click');
    await flushPromises();
    expect(gridTab!.attributes('aria-selected')).toBe('false');
    expect(listTab!.attributes('aria-selected')).toBe('true');
    expect(wrapper.find('.cal-grid-layer').classes()).toContain('is-hidden-mode');
    expect(wrapper.find('.cal-wordlist-layer').classes()).toContain('is-active-mode');

    // Word list shows stored editions newest-first and updates right-pane details on click
    const rows = wrapper.findAll('.cal-wordlist-row');
    expect(rows.map((r) => r.find('.cal-wordlist-word').text())).toEqual([
      'serendipity',
      'pragmatic',
      'ephemeral',
    ]);
    await rows[2]!.trigger('click');
    await flushPromises();
    expect(rows[2]!.classes()).toContain('is-previewed');
    expect(wrapper.find('.tearoff-word').text()).toBe('ephemeral');

    // ArrowLeft switches back to 月历 while keeping ephemeral selected
    await listTab!.trigger('keydown', {key: 'ArrowLeft'});
    await flushPromises();
    expect(gridTab!.attributes('aria-selected')).toBe('true');
    expect(wrapper.find('.cal-grid-layer').classes()).not.toContain('is-hidden-mode');
    expect(wrapper.find('.cal-cell.is-selected .cal-word').text()).toBe('ephemeral');

    wrapper.unmount();
  });

  it('cancels calendar preview pronunciation when the previewed word or view mode changes', async () => {
    const cancelSpy = vi.fn();
    const speakSpy = vi.fn();
    const originalSpeech = Object.getOwnPropertyDescriptor(window, 'speechSynthesis');
    vi.stubGlobal(
      'SpeechSynthesisUtterance',
      class {
        text: string;
        lang = '';
        rate = 1;
        onend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      },
    );
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {speak: speakSpy, cancel: cancelSpy},
    });

    const wrapper = mountCalendar();
    try {
      await flushPromises();
      await wrapper.find('.tearoff-ipa-btn').trigger('click');
      expect(wrapper.find('.tearoff-ipa-btn.is-speaking').exists()).toBe(true);

      // Selecting another day cancels the previous word's pronunciation.
      cancelSpy.mockClear();
      await wrapper.findAll('.cal-cell.has-edition button')[0]!.trigger('click');
      await flushPromises();
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(wrapper.find('.tearoff-ipa-btn.is-speaking').exists()).toBe(false);

      // Switching between Grid and Words mode also stops active preview pronunciation.
      await wrapper.find('.tearoff-ipa-btn').trigger('click');
      expect(wrapper.find('.tearoff-ipa-btn.is-speaking').exists()).toBe(true);
      cancelSpy.mockClear();
      await wrapper.findAll('.cal-mode-seg [role="tab"]')[1]!.trigger('click');
      await flushPromises();
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(wrapper.find('.tearoff-ipa-btn.is-speaking').exists()).toBe(false);
    } finally {
      wrapper.unmount();
      if (originalSpeech) {
        Object.defineProperty(window, 'speechSynthesis', originalSpeech);
      } else {
        Reflect.deleteProperty(window, 'speechSynthesis');
      }
    }
  });

  it('ignores modified Arrow/Home/End keys on Grid/Words tabs (e.g. Alt+ArrowLeft browser back)', async () => {
    const wrapper = mount(EditionCalendar, {
      attachTo: document.body,
      props: {serverDate: '2026-11-29', selectedDate: '2026-11-29'},
    });
    try {
      await flushPromises();
      const [gridTab, listTab] = wrapper.findAll('.cal-mode-seg [role="tab"]');
      (gridTab!.element as HTMLButtonElement).focus();

      for (const init of [
        {key: 'ArrowLeft', altKey: true},
        {key: 'ArrowRight', altKey: true},
        {key: 'ArrowRight', ctrlKey: true},
        {key: 'ArrowRight', metaKey: true},
        {key: 'ArrowRight', shiftKey: true},
        {key: 'End', altKey: true},
      ]) {
        const ev = new KeyboardEvent('keydown', {...init, bubbles: true, cancelable: true});
        gridTab!.element.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(false);
        expect(gridTab!.attributes('aria-selected')).toBe('true');
        expect(listTab!.attributes('aria-selected')).toBe('false');
      }
    } finally {
      wrapper.unmount();
    }
  });

  it('revalidates a stale HTTP-cached month on reopen after midnight without bypassing cache on the same day or past months', async () => {
    const nov30Data: DailyCalendar = {
      month: '2026-11',
      first_date: '2026-10-20',
      last_date: '2026-11-30',
      days: [
        ...MONTHS['2026-11']!.days,
        {date: '2026-11-30', word: 'luminous', cefr: 'C1', zh: '发光的'},
      ],
    };

    // 1. Reopened after midnight (serverDate = 2026-11-30): first uncached-flag fetch gets stale 2026-11-29 cache,
    //    component must revalidate with cache: 'no-cache' and render day 30.
    fetchMock.mockImplementationOnce(async () => calendarResponse('2026-11', '2026-11-29'));
    fetchMock.mockImplementationOnce(async () =>
      new Response(JSON.stringify({data: nov30Data, meta: {server_date: '2026-11-30'}}), {
        status: 200,
        headers: {'content-type': 'application/json'},
      }),
    );

    const reopened = mountCalendar({serverDate: '2026-11-30', selectedDate: '2026-11-30'});
    await flushPromises();

    const calCalls = fetchMock.mock.calls.filter(([u]) => String(u).startsWith('/api/v1/daily/calendar'));
    expect(calCalls).toHaveLength(2);
    expect((calCalls[0]![1] as RequestInit | undefined)?.cache).toBeUndefined();
    expect((calCalls[1]![1] as RequestInit | undefined)?.cache).toBe('no-cache');
    expect(reopened.findAll('.cal-cell.has-edition')).toHaveLength(4);
    expect(reopened.find('.cal-cell.is-today .cal-word').text()).toBe('luminous');
    reopened.unmount();

    // 2. Reopened on the same day: keeps normal HTTP cache (single call, no cache: 'no-cache').
    fetchMock.mockClear();
    const sameDay = mountCalendar({serverDate: '2026-11-29', selectedDate: '2026-11-29'});
    await flushPromises();
    const sameDayCalls = fetchMock.mock.calls.filter(([u]) => String(u).startsWith('/api/v1/daily/calendar'));
    expect(sameDayCalls).toHaveLength(1);
    expect((sameDayCalls[0]![1] as RequestInit | undefined)?.cache).toBeUndefined();
    sameDay.unmount();

    // 3. Past historical month (2026-10) cached on 2026-11-29 while today is 2026-11-30: does not revalidate.
    fetchMock.mockClear();
    fetchMock.mockImplementationOnce(async () => calendarResponse('2026-10', '2026-11-29'));
    const pastMonth = mountCalendar({serverDate: '2026-11-30', selectedDate: '2026-10-20'});
    await flushPromises();
    const pastCalls = fetchMock.mock.calls.filter(([u]) => String(u).startsWith('/api/v1/daily/calendar'));
    expect(pastCalls).toHaveLength(1);
    expect((pastCalls[0]![1] as RequestInit | undefined)?.cache).toBeUndefined();
    pastMonth.unmount();
  });

  it('moves focus to an enabled neighbour when prev, next, or this-month nav buttons become disabled', async () => {
    const wrapper = mount(EditionCalendar, {
      attachTo: document.body,
      props: {serverDate: '2026-11-29', selectedDate: '2026-11-29', closable: true},
    });
    try {
      await flushPromises();
      const [prevBtn, thisMonthBtn, nextBtn] = wrapper.findAll('.cal-nav button');

      // 1. Stepping to the earliest month disables Prev -> focus moves to This month.
      (prevBtn!.element as HTMLButtonElement).focus();
      expect(document.activeElement).toBe(prevBtn!.element);
      await prevBtn!.trigger('click');
      await flushPromises();
      expect((prevBtn!.element as HTMLButtonElement).disabled).toBe(true);
      expect(document.activeElement).toBe(thisMonthBtn!.element);

      // 2. Stepping to the latest month disables Next (and This month) -> focus moves to Prev.
      (nextBtn!.element as HTMLButtonElement).focus();
      expect(document.activeElement).toBe(nextBtn!.element);
      await nextBtn!.trigger('click');
      await flushPromises();
      expect((nextBtn!.element as HTMLButtonElement).disabled).toBe(true);
      expect(document.activeElement).toBe(prevBtn!.element);

      // 3. Clicking This month from an earlier month disables This month -> focus moves to Prev.
      await prevBtn!.trigger('click');
      await flushPromises();
      (thisMonthBtn!.element as HTMLButtonElement).focus();
      expect(document.activeElement).toBe(thisMonthBtn!.element);
      await thisMonthBtn!.trigger('click');
      await flushPromises();
      expect((thisMonthBtn!.element as HTMLButtonElement).disabled).toBe(true);
      expect(document.activeElement).toBe(prevBtn!.element);
    } finally {
      wrapper.unmount();
    }
  });

  it('keeps focus inside the calendar dialog on initial and inline Retry (fail again, success, and moved focus)', async () => {
    const errResp = (detail: string, status = 500): Response =>
      new Response(JSON.stringify({detail}), {
        status,
        headers: {'content-type': 'application/json'},
      });
    let novCalls = 0;
    let octCalls = 0;
    let resolveOct: ((resp: Response) => void) | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('month=2026-10')) {
          octCalls += 1;
          if (octCalls === 1) {
            return Promise.resolve(errResp('oct failed'));
          }
          return new Promise<Response>((resolve) => {
            resolveOct = resolve;
          });
        }
        if (url.startsWith('/api/v1/daily/calendar')) {
          novCalls += 1;
          if (novCalls <= 2) {
            return Promise.resolve(errResp('nov failed'));
          }
          return Promise.resolve(calendarResponse('2026-11'));
        }
        return Promise.resolve(errResp('not found', 404));
      }),
    );

    const wrapper = mount(EditionCalendar, {
      attachTo: document.body,
      props: {serverDate: '2026-11-29', selectedDate: '2026-11-29', closable: true},
    });
    try {
      await flushPromises();
      await nextTick();

      // 1. Initial load Retry fails again -> focus returns to Retry button inside dialog.
      const stateRetry1 = wrapper.get<HTMLButtonElement>('.cal-state button');
      stateRetry1.element.focus();
      await stateRetry1.trigger('click');
      await flushPromises();
      await nextTick();
      const stateRetry2 = wrapper.get<HTMLButtonElement>('.cal-state button');
      expect(document.activeElement).toBe(stateRetry2.element);

      // 2. Initial load Retry succeeds -> focus moves to dialog heading (stays inside dialog).
      await stateRetry2.trigger('click');
      await flushPromises();
      await nextTick();
      expect(document.activeElement).toBe(wrapper.get('#edition-calendar-heading').element);

      // 3. Inline month-switch Retry fails again -> focus lands on inline Retry button.
      await wrapper.get('.cal-nav-btn').trigger('click');
      await flushPromises();
      await nextTick();
      const inlineRetry1 = wrapper.get<HTMLButtonElement>('.cal-inline-alert .alert-retry');
      inlineRetry1.element.focus();
      await inlineRetry1.trigger('click');
      resolveOct!(errResp('oct failed 2'));
      resolveOct = null;
      await flushPromises();
      await nextTick();
      const inlineRetry2 = wrapper.get<HTMLButtonElement>('.cal-inline-alert .alert-retry');
      expect(document.activeElement).toBe(inlineRetry2.element);

      // 4. Moving focus to Close while inline Retry loads keeps focus on Close.
      await inlineRetry2.trigger('click');
      const closeBtn = wrapper.get<HTMLButtonElement>('.cal-close-btn').element;
      closeBtn.focus();
      resolveOct!(errResp('oct failed 3'));
      resolveOct = null;
      await flushPromises();
      await nextTick();
      expect(document.activeElement).toBe(closeBtn);

      // 5. Inline Retry succeeds -> focus moves to dialog heading.
      const inlineRetry3 = wrapper.get<HTMLButtonElement>('.cal-inline-alert .alert-retry');
      inlineRetry3.element.focus();
      await inlineRetry3.trigger('click');
      resolveOct!(calendarResponse('2026-10'));
      resolveOct = null;
      await flushPromises();
      await nextTick();
      expect(wrapper.find('.cal-inline-alert').exists()).toBe(false);
      expect(document.activeElement).toBe(wrapper.get('#edition-calendar-heading').element);
    } finally {
      wrapper.unmount();
    }
  });

  it('disarms retryFocus when a newer month load supersedes an in-flight Retry', async () => {
    const makeErrResp = (detail: string, status = 500) =>
      new Response(JSON.stringify({detail}), {
        status,
        headers: {'Content-Type': 'application/json'},
      });
    let octCalls = 0;
    let resolveOctRetry: ((resp: Response) => void) | null = null;
    let resolveSep: ((resp: Response) => void) | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('month=2026-09')) {
          return new Promise<Response>((resolve) => {
            resolveSep = resolve;
          });
        }
        if (url.includes('month=2026-10')) {
          octCalls += 1;
          if (octCalls === 1) {
            return Promise.resolve(makeErrResp('oct failed'));
          }
          return new Promise<Response>((resolve) => {
            resolveOctRetry = resolve;
          });
        }
        if (url.startsWith('/api/v1/daily/calendar')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                data: {
                  ...MONTHS['2026-11']!,
                  first_date: '2026-08-01',
                },
                meta: {server_date: '2026-11-29'},
              }),
              {status: 200, headers: {'content-type': 'application/json'}},
            ),
          );
        }
        return Promise.resolve(makeErrResp('not found', 404));
      }),
    );

    const addSpy = vi.spyOn(document, 'addEventListener');
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    const wrapper = mount(EditionCalendar, {
      attachTo: document.body,
      props: {serverDate: '2026-11-29', selectedDate: '2026-11-29', closable: true},
    });
    try {
      await flushPromises();
      await nextTick();

      // Switch to 2026-10 (fails -> shows inline Retry alert while 2026-11 stays visible).
      await wrapper.get('.cal-nav-btn').trigger('click');
      await flushPromises();
      await nextTick();

      addSpy.mockClear();
      removeSpy.mockClear();

      // 1. Focus inline Retry and click -> arms retryFocus (attaches capture focusin listener).
      const inlineRetry = wrapper.get<HTMLButtonElement>('.cal-inline-alert .alert-retry');
      inlineRetry.element.focus();
      await inlineRetry.trigger('click');
      await nextTick();
      const addedFocusin = addSpy.mock.calls.filter(([type]) => type === 'focusin').length;
      expect(addedFocusin).toBe(1);

      // 2. While 2026-10 retry is in flight, switch to 2026-09 without moving focus (focus fell to body).
      await wrapper.get('.cal-nav-btn').trigger('click');
      resolveOctRetry!(makeErrResp('aborted'));
      resolveOctRetry = null;
      await flushPromises();
      await nextTick();

      // The superseded retry must have disarmed retryFocus and detached its focusin listener.
      const removedFocusin = removeSpy.mock.calls.filter(([type]) => type === 'focusin').length;
      expect(removedFocusin).toBe(addedFocusin);

      resolveSep!(calendarResponse('2026-09'));
      resolveSep = null;
      await flushPromises();
      await nextTick();
      // The newer month load must NOT hijack focus onto the dialog heading.
      expect(document.activeElement).not.toBe(wrapper.get('#edition-calendar-heading').element);
    } finally {
      addSpy.mockRestore();
      removeSpy.mockRestore();
      wrapper.unmount();
    }
  });
});
