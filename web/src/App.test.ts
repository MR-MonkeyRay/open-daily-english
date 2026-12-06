/**
 * @fileoverview Component integration tests for the Open Daily English SPA (`App.vue`).
 */

import {flushPromises, mount, type VueWrapper} from '@vue/test-utils';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import App from './App.vue';
import {initLocalePreference, LOCALE_STORAGE_KEY} from './composables/i18n';
import {initThemePreference, THEME_STORAGE_KEY} from './composables/theme';

const MOCK_DAILY = {
  data: {
    date: '2026-11-29',
    word: {
      id: 101,
      word: 'serendipity',
      ipa: {uk: '/ˌser.ənˈdɪp.ə.ti/', us: '/ˌser.ənˈdɪp.ə.t̬i/'},
      cefr: 'C1',
      ngsl_tier: 'NAWL',
      collins: 3,
      oxford_3000: true,
      exchange: {s: 'serendipities'},
      senses: [{pos: 'n', zh: '机缘巧合', en: 'happy chance discovery'}],
      examples: [
        {
          en: 'Finding that book was pure serendipity.',
          zh: '淘到那本书纯属机缘巧合。',
          source: 'tatoeba',
          attribution: 'Tatoeba #1',
          license: 'CC-BY-2.0-FR',
        },
      ],
    },
    quote: {
      en: 'Fortune favors the prepared mind.',
      zh: '机遇偏爱有准备的头脑。',
      author: 'Louis Pasteur',
      category: 'wisdom',
      source: 'wikiquote',
      attribution: 'Wikiquote (Louis Pasteur) · CC BY-SA 4.0',
      license: 'CC-BY-SA-4.0',
    },
  },
  meta: {
    dataset_version: 20,
    server_date: '2026-11-29',
    server_timezone: 'Asia/Shanghai',
    next_rollover_in_sec: 3661,
  },
};

const MOCK_META = {
  data: {
    version: 'v0.1.3',
    dataset_version: 20,
    word_count: 36,
    example_count: 23,
    quote_count: 12,
    server_date: '2026-11-29',
    server_timezone: 'Asia/Shanghai',
    tags: [{name: 'ielts', count: 14}],
    attributions: [
      'skywind3000/ECDICT (MIT License)',
      'Tatoeba & ManyThings.org bilingual sentences (CC BY 2.0 FR)',
      'English Wikiquote (CC BY-SA 4.0)',
    ],
  },
  meta: {
    dataset_version: 20,
    server_date: '2026-11-29',
    server_timezone: 'Asia/Shanghai',
  },
};

const MOCK_RANDOM_WORDS = {
  data: [
    {
      id: 201,
      word: 'resilience',
      ipa: {uk: '/rɪˈzɪl.jəns/', us: '/rɪˈzɪl.jəns/'},
      cefr: 'C1',
      oxford_3000: true,
      tags: ['ielts'],
      senses: [{pos: 'n', zh: '韧性', en: 'ability to recover quickly'}],
      examples: [
        {
          en: 'Resilience grows through practice.',
          zh: '韧性在历练中成长。',
          source: 'tatoeba',
          attribution: 'Tatoeba #2',
          license: 'CC-BY-2.0-FR',
        },
      ],
    },
    {
      id: 202,
      word: 'eloquent',
      cefr: 'C1',
      tags: ['toefl'],
      senses: [{pos: 'adj', zh: '雄辩的', en: 'fluent or persuasive'}],
    },
  ],
  meta: {
    dataset_version: 20,
    server_date: '2026-11-29',
    server_timezone: 'Asia/Shanghai',
  },
};

const MOCK_QUOTES = {
  data: [
    {
      en: 'Knowledge is power.',
      zh: '知识就是力量。',
      author: 'Francis Bacon',
      category: 'wisdom',
      source: 'wikiquote',
      attribution: 'Wikiquote (Francis Bacon) · CC BY-SA 4.0',
      license: 'CC-BY-SA-4.0',
    },
  ],
  meta: {
    dataset_version: 20,
    server_date: '2026-11-29',
    server_timezone: 'Asia/Shanghai',
  },
};

const DEFAULT_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  vary: 'Accept',
  'x-service-version': 'v0.1.3',
  'x-dataset-version': '20',
  'x-server-timezone': 'Asia/Shanghai',
};

async function switchView(wrapper: VueWrapper, label: '今日' | '词库' | '文档'): Promise<void> {
  const navBtn = wrapper
    .findAll('.primary-nav .nav-link')
    .find((btn) => btn.text().trim() === label);
  if (!navBtn) {
    throw new Error(`Nav tab "${label}" not found`);
  }
  await navBtn.trigger('click');
  await flushPromises();
}

describe('App.vue integration', () => {
  const speakSpy = vi.fn();
  const cancelSpy = vi.fn();
  const writeTextSpy = vi.fn(() => Promise.resolve());

  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    document.documentElement.removeAttribute('data-theme');
    Object.defineProperty(navigator, 'languages', {configurable: true, value: ['zh-CN']});
    Object.defineProperty(navigator, 'language', {configurable: true, value: 'zh-CN'});
    try {
      window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    } catch {
      // Ignore if storage is stubbed.
    }
    initLocalePreference();
    try {
      window.localStorage.removeItem(THEME_STORAGE_KEY);
    } catch {
      // Ignore if a prior test stubbed storage.
    }
    vi.useFakeTimers();
    speakSpy.mockClear();
    cancelSpy.mockClear();
    writeTextSpy.mockClear();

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
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {writeText: writeTextSpy},
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.startsWith('/api/v1/meta')) {
          return new Response(JSON.stringify(MOCK_META), {
            status: 200,
            headers: DEFAULT_HEADERS,
          });
        }
        if (url.startsWith('/api/v1/daily/history')) {
          return new Response(
            JSON.stringify({
              data: [
                MOCK_DAILY.data,
                {
                  ...MOCK_DAILY.data,
                  date: '2026-11-28',
                  word: {...MOCK_DAILY.data.word, id: 102, word: 'pragmatic'},
                },
              ],
              meta: MOCK_DAILY.meta,
            }),
            {status: 200, headers: DEFAULT_HEADERS},
          );
        }
        if (url.includes('date=2026-11-28')) {
          return new Response(
            JSON.stringify({
              data: {
                ...MOCK_DAILY.data,
                date: '2026-11-28',
                word: {...MOCK_DAILY.data.word, id: 102, word: 'pragmatic'},
              },
              meta: MOCK_DAILY.meta,
            }),
            {status: 200, headers: DEFAULT_HEADERS},
          );
        }
        if (url.includes('date=2026-10-01')) {
          return new Response(
            JSON.stringify({
              data: {...MOCK_DAILY.data, date: '2026-09-28'},
              meta: {...MOCK_DAILY.meta, fallback_from_date: '2026-10-01'},
            }),
            {status: 200, headers: DEFAULT_HEADERS},
          );
        }
        if (url.startsWith('/api/v1/daily')) {
          return new Response(JSON.stringify(MOCK_DAILY), {
            status: 200,
            headers: DEFAULT_HEADERS,
          });
        }
        if (url.startsWith('/api/v1/words/random')) {
          return new Response(JSON.stringify(MOCK_RANDOM_WORDS), {
            status: 200,
            headers: DEFAULT_HEADERS,
          });
        }
        if (url.startsWith('/api/v1/quotes/random')) {
          return new Response(JSON.stringify(MOCK_QUOTES), {
            status: 200,
            headers: DEFAULT_HEADERS,
          });
        }
        if (url.startsWith('/api/v1/dictionary?')) {
          const parsedUrl = new URL(url, 'http://localhost');
          const q = (parsedUrl.searchParams.get('q') ?? '').trim().toLowerCase();
          const pool = [MOCK_DAILY.data.word, ...MOCK_RANDOM_WORDS.data];
          const matches = pool.filter((w) => w.word.toLowerCase().includes(q));
          return new Response(JSON.stringify({data: matches, meta: {count: matches.length}}), {
            status: 200,
            headers: DEFAULT_HEADERS,
          });
        }
  if (url.startsWith('/api/v1/dictionary/')) {
          const target = decodeURIComponent(
            url.slice('/api/v1/dictionary/'.length).split('?')[0] ?? '',
          );
          if (target.toLowerCase() === 'unknownword') {
            return new Response(JSON.stringify({detail: 'not found'}), {
              status: 404,
              headers: DEFAULT_HEADERS,
            });
          }
          return new Response(
            JSON.stringify({
              data: {...MOCK_DAILY.data.word, id: 301, word: target},
              meta: MOCK_DAILY.meta,
            }),
            {status: 200, headers: DEFAULT_HEADERS},
          );
        }
        return new Response('not found', {status: 404});
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('renders today view, minimalist footer, explore lookup/pronunciation, and static API docs', async () => {
    const wrapper = mount(App);
    await flushPromises();

    // Today view renders word, quote, redesigned date bar, and countdown
    expect(wrapper.text()).toContain('serendipity');
    expect(wrapper.text()).toContain('机缘巧合');
    expect(wrapper.text()).toContain('Fortune favors the prepared mind.');
    expect(wrapper.find('.edition-date-label').text()).toBe('2026年11月29日');
    expect(wrapper.find('.edition-rollover').text()).toContain('01:01:01');

    // Minimalist footer shows ONLY version and GitHub link
    const footer = wrapper.find('.site-footer');
    expect(footer.find('.footer-version').text()).toBe('v0.1.3');
    const footerLinks = footer.findAll('a');
    expect(footerLinks).toHaveLength(2);
    expect(footerLinks[0]!.text()).toContain('open-daily-english');
    expect(footerLinks[0]!.attributes('href')).toBe(
      'https://github.com/MR-MonkeyRay/open-daily-english',
    );
    expect(footerLinks[1]!.text()).toContain('GPL-3.0');
    expect(footerLinks[1]!.attributes('href')).toBe(
      'https://github.com/MR-MonkeyRay/open-daily-english/blob/main/LICENSE',
    );
    expect(footer.text()).not.toContain('Dataset');
    expect(footer.text()).not.toContain('Meta API');
    expect(footer.text()).not.toContain('SVG');

    // Pronunciation buttons use SVG icons (no emoji) and invoke SpeechSynthesis
    expect(wrapper.text()).not.toContain('🔊');
    const ipaButtons = wrapper.findAll('.ipa-btn');
    expect(ipaButtons.length).toBeGreaterThanOrEqual(2);
    await ipaButtons[0]!.trigger('click');
    await ipaButtons[1]!.trigger('click');
    expect(cancelSpy).toHaveBeenCalledTimes(2);
    expect(speakSpy).toHaveBeenCalledTimes(2);

    // Switch to Explore view
    await switchView(wrapper, '词库');
    expect(window.location.search).toBe('?view=explore');
    expect(wrapper.text()).toContain('resilience');

    // Step next and back
    const nextBtn = wrapper.findAll('button').find((b) => b.text().includes('换一词'))!;
    await nextBtn.trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('eloquent');

    const prevBtn = wrapper.findAll('button').find((b) => b.text().includes('上一词'))!;
    await prevBtn.trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('resilience');

    // Exact lookup success & 404 neutral notice
    const lookupInput = wrapper.find('.search-input');
    await lookupInput.setValue('serendipity');
    await wrapper.find('.search-form').trigger('submit');
    await flushPromises();
    expect(wrapper.text()).toContain('serendipity');

    await lookupInput.setValue('unknownword');
    await wrapper.find('.search-form').trigger('submit');
    await flushPromises();
    expect(wrapper.find('.notice-banner-inline').text()).toContain('未找到 “unknownword”');

    // Switch to Docs view & verify static reference (no Playground, no Badges & Widgets, has Rate Limits)
    await switchView(wrapper, '文档');
    expect(window.location.search).toBe('?view=docs');
    expect(wrapper.text()).toContain('API 快速上手');
    expect(wrapper.text()).toContain('接口与参数样例');
    expect(wrapper.text()).toContain('速率限制');
    expect(wrapper.text()).toContain('25 req/s');
    expect(wrapper.text()).toContain('Retry-After');
    expect(wrapper.text()).not.toContain('/livez');
    expect(wrapper.text()).not.toContain('/readyz');
    expect(wrapper.text()).not.toContain('configs/api.yaml');
    expect(wrapper.text()).not.toContain('内容协商与输出格式');
    expect(wrapper.text()).not.toContain('If-None-Match');
    expect(wrapper.text()).not.toContain('Cache-Control');
    expect(wrapper.text()).not.toContain('徽章与挂件');
    expect(wrapper.text()).not.toContain('实时调试');
    expect(wrapper.find('#playground').exists()).toBe(false);
    expect(wrapper.find('#embed').exists()).toBe(false);

    // Copy Base URL works
    const copyBaseBtn = wrapper.find('.baseurl-bar .copy-btn');
    await copyBaseBtn.trigger('click');
    await flushPromises();
    expect(writeTextSpy).toHaveBeenCalledTimes(1);
    expect(copyBaseBtn.text()).toContain('已复制');

    wrapper.unmount();
  });

  it('navigates dates via stepper, history popover with headwords, native picker, and back-to-today pill', async () => {
    const wrapper = mount(App);
    await flushPromises();

    // Next-day button disabled on today
    const stepButtons = wrapper.findAll('.edition-step-btn');
    expect(stepButtons).toHaveLength(2);
    expect(stepButtons[1]!.attributes('disabled')).toBeDefined();

    // Open date popover and select 2026-11-28 (pragmatic)
    await wrapper.find('.edition-date-trigger').trigger('click');
    await flushPromises();
    const popover = wrapper.find('.edition-popover');
    expect(popover.exists()).toBe(true);
    expect(popover.text()).toContain('pragmatic');

    const historyRow = popover
      .findAll('.edition-history-row')
      .find((b) => b.text().includes('11-28'))!;
    await historyRow.trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('pragmatic');
    expect(wrapper.find('.edition-today-pill').text()).toBe('回今日');

    // Re-open popover and pick historical fallback date via native date input
    await wrapper.find('.edition-date-trigger').trigger('click');
    await flushPromises();
    const dateInput = wrapper.find('#daily-date-input');
    await dateInput.setValue('2026-10-01');
    await dateInput.trigger('change');
    await flushPromises();
    expect(wrapper.text()).toContain('2026-10-01 暂无刊期，当前显示 2026-09-28');

    // Reset back to today
    await wrapper.find('.edition-today-pill').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('serendipity');
    expect(wrapper.find('.edition-today-pill').exists()).toBe(false);

    // Step previous day via left arrow
    await stepButtons[0]!.trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('pragmatic');

    // Switch to Explore, open filter drawer, apply filter, and remove via active chip
    await switchView(wrapper, '词库');
    const filterToggle = wrapper.find('.filter-toggle-btn');
    await filterToggle.trigger('click');
    await flushPromises();

    await wrapper.find('#filter-cefr').setValue('C1');
    await flushPromises();
    expect(wrapper.find('.filter-count-dot').text()).toBe('1');
    expect(wrapper.find('.filter-chip').text()).toContain('CEFR C1');

    // Remove filter chip
    await wrapper.find('.filter-chip').trigger('click');
    await flushPromises();
    expect(wrapper.find('.filter-count-dot').exists()).toBe(false);

    // Refresh quote
    const quoteBtn = wrapper.findAll('button').find((b) => b.text().includes('换句名言'))!;
    await quoteBtn.trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('Knowledge is power.');

    wrapper.unmount();
  });

  it('collapses endpoint parameters and examples by default and expands them on click in DocsView', async () => {
    window.history.replaceState(null, '', '/?view=docs');
    const wrapper = mount(App);
    await flushPromises();

    // All endpoints start collapsed by default
    const dailyCard = wrapper.find('#ep-daily');
    const historyCard = wrapper.find('#ep-history');
    expect(dailyCard.find('.endpoint-card-body').exists()).toBe(false);
    expect(historyCard.find('.endpoint-card-body').exists()).toBe(false);

    // Clicking /api/v1/daily expands its parameters and request/response examples
    await dailyCard.find('.endpoint-card-trigger').trigger('click');
    await flushPromises();
    expect(dailyCard.find('.endpoint-card-body').exists()).toBe(true);
    expect(dailyCard.find('.code-viewer-sample').exists()).toBe(true);

    const respTab = dailyCard
      .findAll('.sample-switch-bar .sample-switch-btn')
      .find((b) => b.text().includes('200'))!;
    await respTab.trigger('click');
    await flushPromises();
    expect(dailyCard.find('.code-viewer-sample').text()).toContain('"serendipity"');

    // Clicking again collapses it cleanly
    await dailyCard.find('.endpoint-card-trigger').trigger('click');
    await flushPromises();
    expect(dailyCard.find('.endpoint-card-body').exists()).toBe(false);

    wrapper.unmount();
  });

  it('supports keyboard shortcuts (/ for quick search, ArrowRight/ArrowLeft in explore)', async () => {
    const wrapper = mount(App, {attachTo: document.body});
    await flushPromises();

    window.dispatchEvent(new KeyboardEvent('keydown', {key: '/', cancelable: true}));
    await flushPromises();
    expect(window.location.search).toBe('?view=explore');

    (document.activeElement as HTMLElement | null)?.blur();
    window.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', cancelable: true}));
    await flushPromises();
    expect(wrapper.text()).toContain('eloquent');

    window.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowLeft', cancelable: true}));
    await flushPromises();
    expect(wrapper.text()).toContain('resilience');

    wrapper.unmount();
  });

  it('automatically refreshes daily edition and history when midnight rollover timer hits zero', async () => {
    let dailyCalls = 0;
    const baseFetch = vi.mocked(fetch);
    const originalImpl = baseFetch.getMockImplementation()!;
    baseFetch.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/daily') {
        dailyCalls += 1;
        return new Response(
          JSON.stringify({
            ...MOCK_DAILY,
            data: {
              ...MOCK_DAILY.data,
              word: {
                ...MOCK_DAILY.data.word,
                word: dailyCalls === 1 ? 'serendipity' : 'ephemeral',
              },
            },
            meta: {
              ...MOCK_DAILY.meta,
              next_rollover_in_sec: dailyCalls === 1 ? 2 : 86400,
            },
          }),
          {status: 200, headers: DEFAULT_HEADERS},
        );
      }
      return originalImpl(input, init);
    });

    const wrapper = mount(App);
    await flushPromises();
    expect(wrapper.text()).toContain('serendipity');

    await vi.advanceTimersByTimeAsync(2500);
    await flushPromises();
    expect(wrapper.text()).toContain('ephemeral');

    wrapper.unmount();
  });

  it('displays RFC 9457 error detail when /api/v1/daily returns HTTP 503', async () => {
    const baseFetch = vi.mocked(fetch);
    const originalImpl = baseFetch.getMockImplementation()!;
    baseFetch.mockImplementation(async (input, init) => {
      if (String(input).startsWith('/api/v1/daily') && !String(input).includes('history')) {
        return new Response(
          JSON.stringify({detail: 'database temporarily unavailable'}),
          {status: 503, headers: DEFAULT_HEADERS},
        );
      }
      return originalImpl(input, init);
    });

    const wrapper = mount(App);
    await flushPromises();
    expect(wrapper.find('.alert-banner').text()).toContain(
      'database temporarily unavailable',
    );
    wrapper.unmount();
  });

  it('hides version cleanly in footer when /api/v1/meta fails while keeping GitHub link', async () => {
    const baseFetch = vi.mocked(fetch);
    const originalImpl = baseFetch.getMockImplementation()!;
    baseFetch.mockImplementation(async (input, init) => {
      if (String(input).startsWith('/api/v1/meta')) {
        return new Response('unavailable', {status: 503});
      }
      return originalImpl(input, init);
    });

    const wrapper = mount(App);
    await flushPromises();
    const footer = wrapper.find('.site-footer');
    expect(footer.find('.footer-version').exists()).toBe(false);
    expect(footer.find('a[href="https://github.com/MR-MonkeyRay/open-daily-english"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it('sends word lookups with the original headword case and handles "random"', async () => {
    const wrapper = mount(App);
    await flushPromises();
    await switchView(wrapper, '词库');

    const input = wrapper.find('.search-input');
    await input.setValue('Polish');
    await wrapper.find('.search-form').trigger('submit');
    await flushPromises();

    const fetchMock = vi.mocked(fetch);
    expect(
      fetchMock.mock.calls.some(([u]) => String(u) === '/api/v1/dictionary/Polish'),
    ).toBe(true);

    await input.setValue('random');
    await wrapper.find('.search-form').trigger('submit');
    await flushPromises();
    expect(
      fetchMock.mock.calls.some(([u]) => String(u) === '/api/v1/dictionary/random'),
    ).toBe(true);
    expect(wrapper.find('.headword').text()).toBe('random');

    wrapper.unmount();
  });

  it('restores previous random word after lookup and guards against malformed/stale payloads', async () => {
    let resolveFirst!: (resp: Response) => void;
    const baseFetch = vi.mocked(fetch);
    const originalImpl = baseFetch.getMockImplementation()!;
    baseFetch.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/dictionary/slow') {
        return new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        });
      }
      if (url === '/api/v1/dictionary/bad') {
        return new Response(JSON.stringify({data: []}), {
          status: 200,
          headers: DEFAULT_HEADERS,
        });
      }
      return originalImpl(input, init);
    });

    const wrapper = mount(App);
    await flushPromises();
    await switchView(wrapper, '词库');

    await wrapper.find('.search-input').setValue('bad');
    await wrapper.find('.search-form').trigger('submit');
    await flushPromises();
    expect(wrapper.text()).toContain('查询 “bad” 失败');

    await wrapper.find('.search-input').setValue('slow');
    await wrapper.find('.search-form').trigger('submit');
    await wrapper.find('.search-input').setValue('serendipity');
    await wrapper.find('.search-form').trigger('submit');
    await flushPromises();
    expect(wrapper.find('.headword').text()).toBe('serendipity');

    resolveFirst(
      new Response(
        JSON.stringify({data: {...MOCK_DAILY.data.word, id: 999, word: 'slow'}, meta: MOCK_DAILY.meta}),
        {status: 200, headers: DEFAULT_HEADERS},
      ),
    );
    await flushPromises();
    expect(wrapper.find('.headword').text()).toBe('serendipity');

    const prevBtn = wrapper.findAll('button').find((b) => b.text().includes('上一词'))!;
    await prevBtn.trigger('click');
    await flushPromises();
    expect(wrapper.find('.headword').text()).toBe('resilience');

    wrapper.unmount();
  });

  it('reads valid initial ?date=, strips invalid ?date=, and updates URL on history selection', async () => {
    window.history.replaceState(null, '', '/?ref=nav&date=2026-11-28#top');
    const wrapper1 = mount(App);
    await flushPromises();
    expect(wrapper1.text()).toContain('pragmatic');
    expect(window.location.search).toBe('?ref=nav&date=2026-11-28');
    expect(window.location.hash).toBe('#top');
    wrapper1.unmount();

    window.history.replaceState(null, '', '/?date=not-a-date');
    const wrapper2 = mount(App);
    await flushPromises();
    expect(window.location.search).toBe('');
    expect(wrapper2.text()).toContain('serendipity');
    wrapper2.unmount();

    window.history.replaceState(null, '', '/?ref=nav');
    const wrapper3 = mount(App);
    await flushPromises();
    await wrapper3.find('.edition-date-trigger').trigger('click');
    await flushPromises();
    const row = wrapper3
      .findAll('.edition-history-row')
      .find((b) => b.text().includes('11-28'))!;
    await row.trigger('click');
    await flushPromises();
    expect(window.location.search).toBe('?ref=nav&date=2026-11-28');

    await wrapper3.find('.edition-today-pill').trigger('click');
    await flushPromises();
    expect(window.location.search).toBe('?ref=nav');
    wrapper3.unmount();
  });

  it('toggles directly between light and dark in a single click and persists to localStorage', async () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    expect(initThemePreference()).toBe('dark');
    window.localStorage.removeItem(THEME_STORAGE_KEY);
    initThemePreference();

    const wrapper = mount(App);
    await flushPromises();

    const themeBtn = () => wrapper.find('.theme-toggle-btn');
    // Default system preference in test env is light, so one click switches straight to dark.
    expect(themeBtn().attributes('aria-label')).toContain('深色');

    await themeBtn().trigger('click');
    await flushPromises();
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(themeBtn().attributes('aria-label')).toContain('浅色');

    await themeBtn().trigger('click');
    await flushPromises();
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(themeBtn().attributes('aria-label')).toContain('深色');

    wrapper.unmount();
  });

  it('auto-adapts to English browser locale and toggles live between English and Chinese', async () => {
    Object.defineProperty(navigator, 'languages', {configurable: true, value: ['en-US', 'en']});
    Object.defineProperty(navigator, 'language', {configurable: true, value: 'en-US'});
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    initLocalePreference();

    const wrapper = mount(App);
    await flushPromises();

    expect(document.documentElement.lang).toBe('en');
    expect(wrapper.find('.primary-nav').text()).toContain('Today');
    expect(wrapper.find('.primary-nav').text()).toContain('Explore');
    expect(wrapper.find('.primary-nav').text()).toContain('Docs');
    expect(wrapper.find('.edition-date-label').text()).toBe('Nov 29, 2026');
    expect(wrapper.find('.edition-rollover').text()).toContain('Next in');
    expect(wrapper.find('.locale-toggle-btn').text().trim()).toBe('中');

    await wrapper.find('.locale-toggle-btn').trigger('click');
    await flushPromises();
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('zh-CN');
    expect(wrapper.find('.primary-nav').text()).toContain('今日');
    expect(wrapper.find('.edition-date-label').text()).toBe('2026年11月29日');
    expect(wrapper.find('.edition-rollover').text()).toContain('距更新');
    expect(wrapper.find('.locale-toggle-btn').text().trim()).toBe('EN');

    wrapper.unmount();
  });

  it('omits topbar search icon and triggers live fuzzy search only when typing 3+ letters in Explore', async () => {
    vi.useFakeTimers();
    try {
      const wrapper = mount(App);
      await flushPromises();

      // Topbar no longer has a search magnifying glass button
      expect(wrapper.findAll('.topbar-actions .icon-btn')).toHaveLength(2);

      await switchView(wrapper, '词库');
      const input = wrapper.find('.search-input');

      // 2 letters: should NOT fire fuzzy search
      await input.setValue('se');
      vi.advanceTimersByTime(250);
      await flushPromises();
      expect(wrapper.find('.search-suggestions').exists()).toBe(false);

      // 3 letters: fires debounced fuzzy search and displays dropdown suggestions
      await input.setValue('ser');
      vi.advanceTimersByTime(250);
      await flushPromises();
      expect(wrapper.find('.search-suggestions').exists()).toBe(true);
      expect(wrapper.find('.search-suggestions').text()).toContain('serendipity');

      // Clicking a suggestion selects it and closes the dropdown
      await wrapper.find('.search-suggestion-row').trigger('mousedown');
      await flushPromises();
      expect(wrapper.find('.search-suggestions').exists()).toBe(false);
      expect(wrapper.text()).toContain('serendipity');

      wrapper.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});
