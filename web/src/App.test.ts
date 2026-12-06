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
      id: 1,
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
    version: 'v0.1.2',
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
      id: 2,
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
  'x-service-version': 'v0.1.2',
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
  let blobUrlSeq = 0;
  const createObjectUrlSpy = vi.fn(() => `blob:mock-svg-${++blobUrlSeq}`);
  const revokeObjectUrlSpy = vi.fn();
  const originalCreateObjectUrl = URL.createObjectURL;
  const originalRevokeObjectUrl = URL.revokeObjectURL;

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
    blobUrlSeq = 0;
    createObjectUrlSpy.mockClear();
    revokeObjectUrlSpy.mockClear();

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: createObjectUrlSpy,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: revokeObjectUrlSpy,
    });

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
        if (url.includes('format=svg')) {
          return new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', {
            status: 200,
            headers: {...DEFAULT_HEADERS, 'content-type': 'image/svg+xml'},
          });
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
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: originalCreateObjectUrl,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: originalRevokeObjectUrl,
    });
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('renders today view, switches to explore for lookup/pronunciation, and opens docs playground', async () => {
    const wrapper = mount(App);
    await flushPromises();

    // Default Today view renders word, quote, countdown, and footer metadata
    expect(wrapper.text()).toContain('serendipity');
    expect(wrapper.text()).toContain('机缘巧合');
    expect(wrapper.text()).toContain('Fortune favors the prepared mind.');
    expect(wrapper.text()).toContain('01:01:01 后更新');
    expect(wrapper.find('.footer-meta').text()).toBe('v0.1.2 · Dataset v20');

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

    // Exact lookup success & 404
    const lookupInput = wrapper.find('.search-input');
    await lookupInput.setValue('serendipity');
    await wrapper.find('.search-form').trigger('submit');
    await flushPromises();
    expect(wrapper.text()).toContain('serendipity');

    await lookupInput.setValue('unknownword');
    await wrapper.find('.search-form').trigger('submit');
    await flushPromises();
    expect(wrapper.text()).toContain('未找到 “unknownword”');

    // Switch to Docs view & test 8-format playground + cURL copy
    await switchView(wrapper, '文档');
    expect(window.location.search).toBe('?view=docs');
    expect(wrapper.text()).toContain('快速上手');
    expect(wrapper.text()).toContain('端点速查');
    expect(wrapper.text()).toContain('徽章与挂件');

    const svgTab = wrapper.find('#pg-tab-svg');
    await svgTab.trigger('click');
    await flushPromises();
    expect(wrapper.find('.svg-preview-img').exists()).toBe(true);

    const copyBtn = wrapper.find('.curl-bar .copy-btn');
    await copyBtn.trigger('click');
    await flushPromises();
    expect(writeTextSpy).toHaveBeenCalledTimes(1);
    expect(copyBtn.text()).toContain('已复制');

    wrapper.unmount();
  });

  it('switches history date chips, resets to today, and applies filter drawer with removable chips', async () => {
    const wrapper = mount(App);
    await flushPromises();

    // Click recent history chip for 2026-11-28 (displayed as 11-28)
    const historyChip = wrapper
      .findAll('.history-pills .date-chip')
      .find((b) => b.attributes('title') === '2026-11-28')!;
    await historyChip.trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('pragmatic');
    expect(wrapper.text()).toContain('回今日');

    // Historical fallback date via date input
    const dateInput = wrapper.find('#daily-date-input');
    await dateInput.setValue('2026-10-01');
    await dateInput.trigger('change');
    await flushPromises();
    expect(wrapper.text()).toContain('2026-10-01 暂无刊期，当前显示 2026-09-28');

    // Reset back to today
    const resetBtn = wrapper.findAll('button').find((b) => b.text().trim() === '回今日')!;
    await resetBtn.trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('serendipity');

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

  it('supports keyboard shortcuts (/ for quick search, ArrowRight/ArrowLeft in explore)', async () => {
    const wrapper = mount(App, {attachTo: document.body});
    await flushPromises();

    window.dispatchEvent(new KeyboardEvent('keydown', {key: '/', cancelable: true}));
    await flushPromises();
    expect(window.location.search).toBe('?view=explore');

    // Blur search input so ArrowRight / ArrowLeft step words
    (document.activeElement as HTMLElement | null)?.blur();
    window.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', cancelable: true}));
    await flushPromises();
    expect(wrapper.text()).toContain('eloquent');

    window.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowLeft', cancelable: true}));
    await flushPromises();
    expect(wrapper.text()).toContain('resilience');

    wrapper.unmount();
  });

  it('jumps from docs endpoint table to live playground with selected endpoint', async () => {
    window.history.replaceState(null, '', '/?view=docs');
    const wrapper = mount(App);
    await flushPromises();

    const tryMetaBtn = wrapper
      .findAll('.doc-table button.btn-link')
      .find((b) => b.attributes('aria-label') === '调试 /api/v1/meta')!;
    await tryMetaBtn.trigger('click');
    await flushPromises();

    const selectEl = wrapper.find('#pg-endpoint').element as HTMLSelectElement;
    expect(selectEl.value).toBe('/api/v1/meta');
    expect(wrapper.find('#pg-tab-json').exists()).toBe(true);
    expect(wrapper.find('#pg-tab-yaml').exists()).toBe(true);
    expect(wrapper.find('#pg-tab-svg').exists()).toBe(false);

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

  it('falls back to neutral README attribution link when /api/v1/meta attributions are unavailable', async () => {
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
    expect(footer.text()).toContain('引用数据与合规说明');
    expect(footer.find('a[href*="#引用数据与合规说明"]').exists()).toBe(true);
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

  it('restores previous random word after lookup and clears lookup errors', async () => {
    const wrapper = mount(App);
    await flushPromises();
    await switchView(wrapper, '词库');

    expect(wrapper.find('.headword').text()).toBe('resilience');
    await wrapper.find('.search-input').setValue('serendipity');
    await wrapper.find('.search-form').trigger('submit');
    await flushPromises();
    expect(wrapper.find('.headword').text()).toBe('serendipity');

    const prevBtn = wrapper.findAll('button').find((b) => b.text().includes('上一词'))!;
    expect(prevBtn.attributes('disabled')).toBeUndefined();
    await prevBtn.trigger('click');
    await flushPromises();
    expect(wrapper.find('.headword').text()).toBe('resilience');

    wrapper.unmount();
  });

  it('guards lookup against malformed payloads and stale responses', async () => {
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

    wrapper.unmount();
  });

  it('supports ARIA tab semantics and roving-tabindex keyboard navigation in the playground', async () => {
    window.history.replaceState(null, '', '/?view=docs');
    const wrapper = mount(App, {attachTo: document.body});
    await flushPromises();

    const jsonTab = wrapper.find('#pg-tab-json');
    expect(jsonTab.attributes('role')).toBe('tab');
    expect(jsonTab.attributes('aria-selected')).toBe('true');
    expect(jsonTab.attributes('tabindex')).toBe('0');

    await jsonTab.trigger('keydown', {key: 'ArrowRight'});
    await flushPromises();
    expect(wrapper.find('#pg-tab-text').attributes('aria-selected')).toBe('true');

    await wrapper.find('#pg-tab-text').trigger('keydown', {key: 'End'});
    await flushPromises();
    expect(wrapper.find('#pg-tab-js').attributes('aria-selected')).toBe('true');

    await wrapper.find('#pg-tab-js').trigger('keydown', {key: 'Home'});
    await flushPromises();
    expect(wrapper.find('#pg-tab-json').attributes('aria-selected')).toBe('true');

    wrapper.unmount();
  });

  it('renders playground SVG preview from a single fetch via blob URL and revokes old URLs', async () => {
    window.history.replaceState(null, '', '/?view=docs');
    const wrapper = mount(App);
    await flushPromises();

    await wrapper.find('#pg-tab-svg').trigger('click');
    await flushPromises();
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(wrapper.find('.svg-preview-img').attributes('src')).toBe('blob:mock-svg-1');

    await wrapper.find('#pg-tab-json').trigger('click');
    await flushPromises();
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:mock-svg-1');

    wrapper.unmount();
  });

  it('handles clipboard failures gracefully in playground', async () => {
    writeTextSpy.mockRejectedValueOnce(new Error('denied'));
    window.history.replaceState(null, '', '/?view=docs');
    const wrapper = mount(App);
    await flushPromises();

    await wrapper.find('.curl-bar .copy-btn').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('复制失败，请手动复制');

    wrapper.unmount();
  });

  it('reads valid initial ?date=, strips invalid/future ?date=, and updates URL on chip click', async () => {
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
    const chip = wrapper3
      .findAll('.history-pills .date-chip')
      .find((b) => b.attributes('title') === '2026-11-28')!;
    await chip.trigger('click');
    await flushPromises();
    expect(window.location.search).toBe('?ref=nav&date=2026-11-28');

    const resetBtn = wrapper3.findAll('button').find((b) => b.text().trim() === '回今日')!;
    await resetBtn.trigger('click');
    await flushPromises();
    expect(window.location.search).toBe('?ref=nav');
    wrapper3.unmount();
  });

  it('cycles theme preference, persists to localStorage, and updates SVG requests to theme=dark', async () => {
    window.history.replaceState(null, '', '/?view=docs');
    const wrapper = mount(App);
    await flushPromises();

    const themeBtn = () => wrapper.find('.theme-toggle-btn');
    expect(themeBtn().attributes('aria-label')).toContain('跟随系统');
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();

    await wrapper.find('#pg-tab-svg').trigger('click');
    await flushPromises();

    // system -> light
    await themeBtn().trigger('click');
    await flushPromises();
    expect(themeBtn().attributes('aria-label')).toContain('浅色');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');

    // light -> dark
    await themeBtn().trigger('click');
    await flushPromises();
    expect(themeBtn().attributes('aria-label')).toContain('深色');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    const fetchMock = vi.mocked(fetch);
    expect(
      fetchMock.mock.calls.some(([u]) => String(u).includes('format=svg') && String(u).includes('theme=dark')),
    ).toBe(true);

    wrapper.unmount();
  });

  it('applies stored data-theme on startup and renders no hardcoded version fallback when /api/v1/meta fails', async () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    expect(initThemePreference()).toBe('dark');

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
    expect(wrapper.find('.theme-toggle-btn').attributes('aria-label')).toContain('深色');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(wrapper.find('.footer-meta').text()).toBe('Dataset v20');
    expect(wrapper.find('.footer-meta').text()).not.toContain('v0.1.2');

    wrapper.unmount();
  });

  it('auto-adapts to English browser locale and toggles live between English and Chinese', async () => {
    Object.defineProperty(navigator, 'languages', {configurable: true, value: ['en-US', 'en']});
    Object.defineProperty(navigator, 'language', {configurable: true, value: 'en-US'});
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    initLocalePreference();

    const wrapper = mount(App);
    await flushPromises();

    // Auto-detected English UI
    expect(document.documentElement.lang).toBe('en');
    expect(wrapper.find('.primary-nav').text()).toContain('Today');
    expect(wrapper.find('.primary-nav').text()).toContain('Explore');
    expect(wrapper.find('.primary-nav').text()).toContain('Docs');
    expect(wrapper.text()).toContain('Updates in 01:01:01');
    expect(wrapper.find('.locale-toggle-btn').text().trim()).toBe('中');

    // Toggle to Chinese
    await wrapper.find('.locale-toggle-btn').trigger('click');
    await flushPromises();
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('zh-CN');
    expect(wrapper.find('.primary-nav').text()).toContain('今日');
    expect(wrapper.text()).toContain('01:01:01 后更新');
    expect(wrapper.find('.locale-toggle-btn').text().trim()).toBe('EN');

    wrapper.unmount();
  });
});
