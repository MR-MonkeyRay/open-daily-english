/**
 * @fileoverview Component integration tests for the Open Daily English SPA (`App.vue`).
 */

import {flushPromises, mount} from '@vue/test-utils';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import App from './App.vue';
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
    version: 'v0.1.1',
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
  'x-service-version': 'v0.1.1',
  'x-dataset-version': '20',
  'x-server-timezone': 'Asia/Shanghai',
};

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
                  word: {...MOCK_DAILY.data.word, word: 'pragmatic'},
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
                word: {...MOCK_DAILY.data.word, word: 'pragmatic'},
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
        if (url.startsWith('/api/v1/dictionary/ephemeral')) {
          return new Response(
            JSON.stringify({
              data: {
                id: 303,
                word: 'ephemeral',
                cefr: 'C2',
                senses: [{pos: 'adj', zh: '短暂的', en: 'short-lived'}],
              },
              meta: MOCK_DAILY.meta,
            }),
            {status: 200, headers: DEFAULT_HEADERS},
          );
        }
        if (url.startsWith('/api/v1/dictionary/random')) {
          return new Response(
            JSON.stringify({
              data: {
                id: 304,
                word: 'random',
                cefr: 'B2',
                senses: [
                  {
                    pos: 'adj',
                    zh: '随机的；任意的',
                    en: 'made or happening without method or conscious decision',
                  },
                ],
              },
              meta: MOCK_DAILY.meta,
            }),
            {status: 200, headers: DEFAULT_HEADERS},
          );
        }
        if (url.startsWith('/api/v1/dictionary/serendipity')) {
          return new Response(
            JSON.stringify({
              data: MOCK_DAILY.data.word,
              meta: MOCK_DAILY.meta,
            }),
            {status: 200, headers: DEFAULT_HEADERS},
          );
        }
        return new Response(JSON.stringify({detail: 'Not Found'}), {
          status: 404,
        });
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
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders daily edition, random explorer, pronunciation, lookup, and 8-format playground', async () => {
    const wrapper = mount(App);
    await flushPromises();

    // Top status strip displays version, counts, Shanghai timezone, and formatted countdown.
    expect(wrapper.text()).toContain('v0.1.1 · Dataset v20');
    expect(wrapper.text()).toContain('词条 36 · 例句 23 · 名言 12');
    expect(wrapper.text()).toContain('2026-11-29 (Asia/Shanghai)');
    expect(wrapper.text()).toContain('01:01:01');

    vi.advanceTimersByTime(2000);
    await flushPromises();
    expect(wrapper.text()).toContain('01:00:59');

    // Daily word, inflection label ("复数"), examples & quote attributions rendered cleanly.
    expect(wrapper.text()).toContain('serendipity');
    expect(wrapper.text()).toContain('复数: serendipities');
    expect(wrapper.text()).toContain('机缘巧合');
    expect(wrapper.text()).toContain('Tatoeba #1');
    expect(wrapper.text()).toContain('Fortune favors the prepared mind.');
    expect(wrapper.text()).toContain('Wikiquote (Louis Pasteur) · CC BY-SA 4.0');
    // Random example & quote attributions + dynamic footer attributions from /api/v1/meta.
    expect(wrapper.text()).toContain('Tatoeba #2');
    expect(wrapper.text()).toContain('Wikiquote (Francis Bacon) · CC BY-SA 4.0');
    expect(wrapper.find('.site-footer').text()).toContain(
      'skywind3000/ECDICT (MIT License)；Tatoeba & ManyThings.org bilingual sentences (CC BY 2.0 FR)；English Wikiquote (CC BY-SA 4.0)',
    );

    // Pronunciation button invokes Web Speech API.
    const ipaButtons = wrapper.findAll('.ipa-btn');
    expect(ipaButtons.length).toBeGreaterThanOrEqual(2);
    await ipaButtons[0]!.trigger('click');
    expect(speakSpy).toHaveBeenCalledTimes(1);

    // Random Explorer prefetched next/previous navigation & exact word lookup.
    expect(wrapper.text()).toContain('resilience');
    const nextBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('换一词'));
    expect(nextBtn).toBeDefined();
    await nextBtn!.trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('eloquent');

    const prevBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('上一词'));
    await prevBtn!.trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('resilience');

    const searchInput = wrapper.find('input[type="search"]');
    await searchInput.setValue('ephemeral');
    await wrapper.find('form.lookup-bar').trigger('submit');
    await flushPromises();
    expect(wrapper.text()).toContain('ephemeral');
    expect(wrapper.text()).toContain('短暂的');

    // Missing word lookup displays alert banner.
    await searchInput.setValue('unknownzz');
    await wrapper.find('form.lookup-bar').trigger('submit');
    await flushPromises();
    expect(wrapper.text()).toContain('未在词库中找到 “unknownzz”');

    // Historical fallback notice banner when selecting an unmaterialized past date.
    const dateInput = wrapper.find('#daily-date-input');
    await dateInput.setValue('2026-10-01');
    await dateInput.trigger('change');
    await flushPromises();
    const noticeBanner = wrapper.find('.notice-banner');
    expect(noticeBanner.attributes('role')).toBe('status');
    expect(noticeBanner.text()).toContain(
      '历史日期 2026-10-01 未留存独立刊期，已为您回退至最近一期已发布刊期（2026-09-28）。',
    );
    expect(noticeBanner.text()).not.toContain('确定性种子');
    expect((dateInput.element as HTMLInputElement).value).toBe('2026-09-28');

    // API Playground: switching to SVG renders SVG preview image & copies cURL command.
    const svgTab = wrapper
      .findAll('.format-tabs .chip-btn')
      .find((b) => b.text() === 'SVG');
    expect(svgTab).toBeDefined();
    await svgTab!.trigger('click');
    await flushPromises();
    expect(wrapper.find('.svg-preview-img').exists()).toBe(true);
    expect(wrapper.text()).toContain('x-service-version: v0.1.1');

    const copyBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('复制 cURL'));
    await copyBtn!.trigger('click');
    await flushPromises();
    expect(writeTextSpy).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).toContain('已复制');
    vi.advanceTimersByTime(1700);
    await flushPromises();
    expect(wrapper.text()).toContain('复制 cURL');

    // Switching playground endpoint to /api/v1/meta restricts format tabs to JSON & YAML.
    const endpointSelect = wrapper.find('#pg-endpoint');
    await endpointSelect.setValue('/api/v1/meta');
    await endpointSelect.trigger('change');
    await flushPromises();
    const formatLabels = wrapper
      .findAll('.format-tabs .chip-btn')
      .map((b) => b.text());
    expect(formatLabels).toEqual(['JSON', 'YAML']);

    wrapper.unmount();
  });

  it('switches history date chips, resets back to today, and applies random filters and quote refresh', async () => {
    const fetchSpy = vi.mocked(globalThis.fetch);
    const wrapper = mount(App);
    await flushPromises();

    // Select historical chip 2026-11-28 -> loads "pragmatic", then click "回到今日" -> restores "serendipity".
    const historyChip = wrapper
      .findAll('.history-strip .chip-btn')
      .find((b) => b.text() === '2026-11-28');
    expect(historyChip).toBeDefined();
    await historyChip!.trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('pragmatic');

    const todayBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('回到今日'));
    await todayBtn!.trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('serendipity');

    // Change CEFR, POS, Tag, and IPA variant selects -> triggers filtered random fetch.
    await wrapper.find('#filter-cefr').setValue('C1');
    await wrapper.find('#filter-pos').setValue('n');
    await wrapper.find('#filter-tag').setValue('ielts');
    await wrapper.find('#filter-ipa').setValue('us');
    await flushPromises();

    const calledUrls = fetchSpy.mock.calls.map((c) => String(c[0]));
    expect(
      calledUrls.some(
        (u) =>
          u.includes('/api/v1/words/random') &&
          u.includes('cefr=C1') &&
          u.includes('pos=n') &&
          u.includes('tag=ielts') &&
          u.includes('ipa_variant=us'),
      ),
    ).toBe(true);

    // Click "随机双语名言" -> triggers quote refresh.
    const quoteCallsBefore = calledUrls.filter((u) =>
      u.startsWith('/api/v1/quotes/random'),
    ).length;
    const quoteBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('随机双语名言'));
    await quoteBtn!.trigger('click');
    await flushPromises();
    const quoteCallsAfter = fetchSpy.mock.calls
      .map((c) => String(c[0]))
      .filter((u) => u.startsWith('/api/v1/quotes/random')).length;
    expect(quoteCallsAfter).toBe(quoteCallsBefore + 1);

    wrapper.unmount();
  });

  it('automatically refreshes daily edition and history when midnight rollover timer hits zero', async () => {
    let dailyFetchCount = 0;
    let historyFetchCount = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.startsWith('/api/v1/daily/history')) {
          historyFetchCount += 1;
          return new Response(
            JSON.stringify({data: [MOCK_DAILY.data], meta: MOCK_DAILY.meta}),
            {status: 200, headers: DEFAULT_HEADERS},
          );
        }
        if (url === '/api/v1/daily') {
          dailyFetchCount += 1;
          return new Response(
            JSON.stringify({
              ...MOCK_DAILY,
              meta: {...MOCK_DAILY.meta, next_rollover_in_sec: 1},
            }),
            {status: 200, headers: DEFAULT_HEADERS},
          );
        }
        if (url.startsWith('/api/v1/words/random')) {
          return new Response(JSON.stringify(MOCK_RANDOM_WORDS), {status: 200});
        }
        if (url.startsWith('/api/v1/quotes/random')) {
          return new Response(JSON.stringify(MOCK_QUOTES), {status: 200});
        }
        return new Response(JSON.stringify(MOCK_META), {status: 200});
      }),
    );

    const wrapper = mount(App);
    await flushPromises();
    expect(dailyFetchCount).toBe(1);
    expect(historyFetchCount).toBe(1);

    // Advance 1 second past midnight rollover -> auto-refreshes daily & history!
    vi.advanceTimersByTime(1000);
    await flushPromises();
    expect(dailyFetchCount).toBe(2);
    expect(historyFetchCount).toBe(2);

    wrapper.unmount();
  });

  it('displays RFC 9457 error detail when /api/v1/daily returns HTTP 503', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url === '/api/v1/daily') {
          return new Response(
            JSON.stringify({
              title: 'Service Unavailable',
              status: 503,
              detail: 'Lexicon snapshot is warming up',
            }),
            {status: 503, headers: {'content-type': 'application/problem+json'}},
          );
        }
        if (url.startsWith('/api/v1/words/random')) {
          return new Response(JSON.stringify(MOCK_RANDOM_WORDS), {status: 200});
        }
        return new Response(JSON.stringify(MOCK_META), {status: 200});
      }),
    );

    const wrapper = mount(App);
    await flushPromises();
    expect(wrapper.find('.alert-banner').text()).toContain(
      'Lexicon snapshot is warming up',
    );
    wrapper.unmount();
  });

  it('falls back to neutral README attribution link when /api/v1/meta attributions are unavailable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.startsWith('/api/v1/meta')) {
          return new Response(
            JSON.stringify({detail: 'Metadata unavailable'}),
            {status: 503, headers: {'content-type': 'application/problem+json'}},
          );
        }
        if (url.startsWith('/api/v1/daily/history')) {
          return new Response(
            JSON.stringify({data: [MOCK_DAILY.data], meta: MOCK_DAILY.meta}),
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
        return new Response(JSON.stringify(MOCK_QUOTES), {
          status: 200,
          headers: DEFAULT_HEADERS,
        });
      }),
    );

    const wrapper = mount(App);
    await flushPromises();

    const footer = wrapper.find('.site-footer');
    expect(footer.text()).toContain(
      '开源语料署名清单暂时无法加载，请参阅项目 README 的「引用数据与合规说明」。',
    );
    const readmeLink = footer.find(
      'a[href="https://github.com/MR-MonkeyRay/open-daily-english#引用数据与合规说明"]',
    );
    expect(readmeLink.exists()).toBe(true);
    expect(readmeLink.attributes('target')).toBe('_blank');
    expect(readmeLink.attributes('rel')).toBe('noopener noreferrer');
    wrapper.unmount();
  });

  it('sends word lookups with the original headword case', async () => {
    const fetchSpy = vi.mocked(globalThis.fetch);
    const wrapper = mount(App);
    await flushPromises();

    await wrapper.find('input[type="search"]').setValue('Polish');
    await wrapper.find('form.lookup-bar').trigger('submit');
    await flushPromises();

    const calledUrls = fetchSpy.mock.calls.map((c) => String(c[0]));
    expect(calledUrls).toContain('/api/v1/dictionary/Polish');
    expect(calledUrls).not.toContain('/api/v1/dictionary/polish');
    wrapper.unmount();
  });

  it('looks up "random" through /api/v1/dictionary/random and renders the word card', async () => {
    const fetchSpy = vi.mocked(globalThis.fetch);
    const wrapper = mount(App);
    await flushPromises();

    const searchInput = wrapper.find('input[type="search"]');
    await searchInput.setValue('random');
    await wrapper.find('form.lookup-bar').trigger('submit');
    await flushPromises();

    const calledUrls = fetchSpy.mock.calls.map((c) => String(c[0]));
    expect(calledUrls).toContain('/api/v1/dictionary/random');
    expect(wrapper.findAll('.word-card .headword')[1]?.text()).toBe('random');
    expect(wrapper.text()).toContain('随机的；任意的');
    expect(wrapper.find('.alert-banner').exists()).toBe(false);

    // Playground exposes /api/v1/dictionary/serendipity with the 6 dictionary formats.
    const endpointSelect = wrapper.find('#pg-endpoint');
    await endpointSelect.setValue('/api/v1/dictionary/serendipity');
    await endpointSelect.trigger('change');
    await flushPromises();

    const formatLabels = wrapper
      .findAll('.format-tabs [role="tab"]')
      .map((b) => b.text());
    expect(formatLabels).toEqual([
      'JSON',
      'TEXT',
      'XML',
      'YAML',
      'MARKDOWN',
      'SVG',
    ]);
    expect(
      fetchSpy.mock.calls.some(
        (c) => String(c[0]) === '/api/v1/dictionary/serendipity?format=json',
      ),
    ).toBe(true);
    wrapper.unmount();
  });

  it('restores previous random word after lookup and clears lookup errors', async () => {
    const wrapper = mount(App);
    await flushPromises();

    const prevBtn = () =>
      wrapper.findAll('button').find((b) => b.text().includes('上一词'))!;
    const nextBtn = () =>
      wrapper.findAll('button').find((b) => b.text().includes('换一词'))!;
    const searchInput = wrapper.find('input[type="search"]');

    // On the first random word ("resilience"), previous button is disabled.
    expect(wrapper.text()).toContain('resilience');
    expect(prevBtn().attributes('disabled')).toBeDefined();

    // After exact lookup, previous button becomes enabled and dismisses the lookup back to word 1.
    await searchInput.setValue('ephemeral');
    await wrapper.find('form.lookup-bar').trigger('submit');
    await flushPromises();
    expect(wrapper.text()).toContain('ephemeral');
    expect(prevBtn().attributes('disabled')).toBeUndefined();

    await prevBtn().trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('resilience');
    expect(wrapper.text()).not.toContain('ephemeral');

    // Step to word 2 ("eloquent"), look up "ephemeral", then trigger a 404 lookup error.
    await nextBtn().trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('eloquent');

    await searchInput.setValue('ephemeral');
    await wrapper.find('form.lookup-bar').trigger('submit');
    await flushPromises();
    await searchInput.setValue('unknownzz');
    await wrapper.find('form.lookup-bar').trigger('submit');
    await flushPromises();
    expect(wrapper.text()).toContain('未在词库中找到 “unknownzz”');

    // 1st click restores "eloquent" and clears lookupError; 2nd click steps back to "resilience".
    await prevBtn().trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('eloquent');
    expect(wrapper.text()).not.toContain('未在词库中找到');

    await prevBtn().trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('resilience');
    wrapper.unmount();
  });

  it('guards lookup against array payloads, non-JSON responses, non-404 errors, and stale responses', async () => {
    let resolveSlowLookup: ((resp: Response) => void) | null = null;

    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) => {
        const url = String(input);
        if (url.startsWith('/api/v1/meta')) {
          return Promise.resolve(
            new Response(JSON.stringify(MOCK_META), {
              status: 200,
              headers: DEFAULT_HEADERS,
            }),
          );
        }
        if (url.startsWith('/api/v1/daily/history')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({data: [MOCK_DAILY.data], meta: MOCK_DAILY.meta}),
              {status: 200, headers: DEFAULT_HEADERS},
            ),
          );
        }
        if (url.startsWith('/api/v1/daily')) {
          return Promise.resolve(
            new Response(JSON.stringify(MOCK_DAILY), {
              status: 200,
              headers: DEFAULT_HEADERS,
            }),
          );
        }
        if (url.startsWith('/api/v1/words/random')) {
          return Promise.resolve(
            new Response(JSON.stringify(MOCK_RANDOM_WORDS), {
              status: 200,
              headers: DEFAULT_HEADERS,
            }),
          );
        }
        if (url.startsWith('/api/v1/quotes/random')) {
          return Promise.resolve(
            new Response(JSON.stringify(MOCK_QUOTES), {
              status: 200,
              headers: DEFAULT_HEADERS,
            }),
          );
        }
        if (url === '/api/v1/dictionary/malformed') {
          return Promise.resolve(
            new Response(JSON.stringify(MOCK_RANDOM_WORDS), {
              status: 200,
              headers: DEFAULT_HEADERS,
            }),
          );
        }
        if (url === '/api/v1/dictionary/serendipity.svg') {
          return Promise.resolve(
            new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', {
              status: 200,
              headers: {'content-type': 'image/svg+xml'},
            }),
          );
        }
        if (url === '/api/v1/dictionary/ratelimited') {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                title: 'Too Many Requests',
                status: 429,
                detail: 'rate limit exceeded; respect Retry-After',
              }),
              {status: 429, headers: {'content-type': 'application/problem+json'}},
            ),
          );
        }
        if (url === '/api/v1/dictionary/slowword') {
          return new Promise<Response>((resolve) => {
            resolveSlowLookup = resolve;
          });
        }
        return Promise.resolve(
          new Response(JSON.stringify({detail: 'Not Found'}), {status: 404}),
        );
      }),
    );

    const wrapper = mount(App);
    await flushPromises();

    const searchInput = wrapper.find('input[type="search"]');
    const randomHeadword = () =>
      wrapper.findAll('.word-card .headword')[1]?.text() ?? '';

    expect(randomHeadword()).toBe('resilience');

    // Malformed array payload from lookup endpoint -> guarded, never blanks card.
    await searchInput.setValue('malformed');
    await wrapper.find('form.lookup-bar').trigger('submit');
    await flushPromises();
    expect(wrapper.text()).toContain('暂无法精准查询 “malformed”');
    expect(randomHeadword()).toBe('resilience');

    // Extension-suffixed lookup returning 200 SVG -> friendly error instead of raw SyntaxError.
    await searchInput.setValue('serendipity.svg');
    await wrapper.find('form.lookup-bar').trigger('submit');
    await flushPromises();
    expect(wrapper.text()).toContain('暂无法精准查询 “serendipity.svg”');
    expect(wrapper.text()).not.toContain('Unexpected token');
    expect(randomHeadword()).toBe('resilience');

    // Non-404 RFC 9457 error surfaces server detail rather than "未在词库中找到".
    await searchInput.setValue('ratelimited');
    await wrapper.find('form.lookup-bar').trigger('submit');
    await flushPromises();
    expect(wrapper.text()).toContain('rate limit exceeded; respect Retry-After');
    expect(wrapper.text()).not.toContain('未在词库中找到');

    // Stale lookup preempted by "换一词" must not overwrite the newer random word.
    await searchInput.setValue('slowword');
    await wrapper.find('form.lookup-bar').trigger('submit');
    const nextBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('换一词'))!;
    await nextBtn.trigger('click');
    await flushPromises();
    expect(randomHeadword()).toBe('eloquent');

    if (resolveSlowLookup !== null) {
      (resolveSlowLookup as (resp: Response) => void)(
        new Response(
          JSON.stringify({
            data: {
              id: 404,
              word: 'slowword',
              cefr: 'B2',
              senses: [{pos: 'n', zh: '迟到的词'}],
            },
            meta: MOCK_DAILY.meta,
          }),
          {status: 200, headers: DEFAULT_HEADERS},
        ),
      );
    }
    await flushPromises();
    expect(randomHeadword()).toBe('eloquent');
    wrapper.unmount();
  });

  it('resyncs rollover countdown on visibilitychange after background timer drift', async () => {
    let dailyFetchCount = 0;
    const visibilitySpy = vi
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('visible');

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url === '/api/v1/daily') {
          dailyFetchCount += 1;
          return new Response(
            JSON.stringify({
              ...MOCK_DAILY,
              meta: {...MOCK_DAILY.meta, next_rollover_in_sec: 120},
            }),
            {status: 200, headers: DEFAULT_HEADERS},
          );
        }
        if (url.startsWith('/api/v1/daily/history')) {
          return new Response(
            JSON.stringify({data: [MOCK_DAILY.data], meta: MOCK_DAILY.meta}),
            {status: 200, headers: DEFAULT_HEADERS},
          );
        }
        if (url.startsWith('/api/v1/words/random')) {
          return new Response(JSON.stringify(MOCK_RANDOM_WORDS), {status: 200});
        }
        if (url.startsWith('/api/v1/quotes/random')) {
          return new Response(JSON.stringify(MOCK_QUOTES), {status: 200});
        }
        return new Response(JSON.stringify(MOCK_META), {status: 200});
      }),
    );

    const wrapper = mount(App);
    await flushPromises();
    expect(wrapper.text()).toContain('00:02:00');
    expect(dailyFetchCount).toBe(1);

    // Jump wall clock 45s without advancing setInterval (simulating background tab throttling).
    vi.setSystemTime(Date.now() + 45_000);
    visibilitySpy.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await flushPromises();
    expect(wrapper.text()).toContain('00:02:00');

    // Returning to visible snaps the countdown to the exact deadline without reloading early.
    visibilitySpy.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await flushPromises();
    expect(wrapper.text()).toContain('00:01:15');
    expect(dailyFetchCount).toBe(1);

    wrapper.unmount();
  });

  it('triggers a single rollover reload on cross-midnight resume and retries a failed reload on next visibilitychange', async () => {
    let dailyFetchCount = 0;
    let historyFetchCount = 0;
    let resolvePendingDaily: ((resp: Response) => void) | null = null;
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');

    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) => {
        const url = String(input);
        if (url === '/api/v1/daily') {
          dailyFetchCount += 1;
          if (dailyFetchCount === 1) {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  ...MOCK_DAILY,
                  meta: {...MOCK_DAILY.meta, next_rollover_in_sec: 60},
                }),
                {status: 200, headers: DEFAULT_HEADERS},
              ),
            );
          }
          if (dailyFetchCount === 2) {
            return new Promise<Response>((resolve) => {
              resolvePendingDaily = resolve;
            });
          }
          if (dailyFetchCount === 3) {
            return Promise.resolve(
              new Response(
                JSON.stringify({detail: 'Temporary outage'}),
                {status: 503, headers: {'content-type': 'application/problem+json'}},
              ),
            );
          }
          return Promise.resolve(
            new Response(
              JSON.stringify({
                ...MOCK_DAILY,
                meta: {...MOCK_DAILY.meta, next_rollover_in_sec: 86400},
              }),
              {status: 200, headers: DEFAULT_HEADERS},
            ),
          );
        }
        if (url.startsWith('/api/v1/daily/history')) {
          historyFetchCount += 1;
          return Promise.resolve(
            new Response(
              JSON.stringify({data: [MOCK_DAILY.data], meta: MOCK_DAILY.meta}),
              {status: 200, headers: DEFAULT_HEADERS},
            ),
          );
        }
        if (url.startsWith('/api/v1/words/random')) {
          return Promise.resolve(
            new Response(JSON.stringify(MOCK_RANDOM_WORDS), {status: 200}),
          );
        }
        if (url.startsWith('/api/v1/quotes/random')) {
          return Promise.resolve(
            new Response(JSON.stringify(MOCK_QUOTES), {status: 200}),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify(MOCK_META), {status: 200}),
        );
      }),
    );

    const wrapper = mount(App);
    await flushPromises();
    expect(dailyFetchCount).toBe(1);
    expect(historyFetchCount).toBe(1);

    // Jump wall clock past midnight and resume tab -> triggers exactly one reload.
    vi.setSystemTime(Date.now() + 90_000);
    document.dispatchEvent(new Event('visibilitychange'));
    await flushPromises();
    expect(dailyFetchCount).toBe(2);
    expect(historyFetchCount).toBe(2);
    expect(wrapper.text()).toContain('00:00:00');

    // Interval ticks and extra visibility events must not duplicate an in-flight reload.
    vi.advanceTimersByTime(3000);
    document.dispatchEvent(new Event('visibilitychange'));
    await flushPromises();
    expect(dailyFetchCount).toBe(2);
    expect(historyFetchCount).toBe(2);

    // Resolve call 2 with 0s (clamped to >= 1s) so we can verify failed-reload retry behavior.
    if (resolvePendingDaily !== null) {
      (resolvePendingDaily as (resp: Response) => void)(
        new Response(
          JSON.stringify({
            ...MOCK_DAILY,
            meta: {...MOCK_DAILY.meta, next_rollover_in_sec: 0},
          }),
          {status: 200, headers: DEFAULT_HEADERS},
        ),
      );
    }
    await flushPromises();
    expect(wrapper.text()).toContain('00:00:01');
    expect(dailyFetchCount).toBe(2);

    // Next 1s tick triggers call 3 (HTTP 503 failure); subsequent ticks must NOT retry every second.
    vi.advanceTimersByTime(1000);
    await flushPromises();
    expect(dailyFetchCount).toBe(3);

    vi.advanceTimersByTime(5000);
    await flushPromises();
    expect(dailyFetchCount).toBe(3);

    // Next visibilitychange retries once and re-arms the 24h countdown.
    document.dispatchEvent(new Event('visibilitychange'));
    await flushPromises();
    expect(dailyFetchCount).toBe(4);
    expect(wrapper.text()).toContain('24:00:00');

    wrapper.unmount();
  });

  it('cleans up rollover interval and visibilitychange listener on unmount', async () => {
    let dailyFetchCount = 0;
    let historyFetchCount = 0;
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url === '/api/v1/daily') {
          dailyFetchCount += 1;
          return new Response(
            JSON.stringify({
              ...MOCK_DAILY,
              meta: {...MOCK_DAILY.meta, next_rollover_in_sec: 10},
            }),
            {status: 200, headers: DEFAULT_HEADERS},
          );
        }
        if (url.startsWith('/api/v1/daily/history')) {
          historyFetchCount += 1;
          return new Response(
            JSON.stringify({data: [MOCK_DAILY.data], meta: MOCK_DAILY.meta}),
            {status: 200, headers: DEFAULT_HEADERS},
          );
        }
        if (url.startsWith('/api/v1/words/random')) {
          return new Response(JSON.stringify(MOCK_RANDOM_WORDS), {status: 200});
        }
        if (url.startsWith('/api/v1/quotes/random')) {
          return new Response(JSON.stringify(MOCK_QUOTES), {status: 200});
        }
        return new Response(JSON.stringify(MOCK_META), {status: 200});
      }),
    );

    const wrapper = mount(App);
    await flushPromises();
    expect(dailyFetchCount).toBe(1);
    expect(historyFetchCount).toBe(1);

    wrapper.unmount();

    // Advancing past the deadline and firing visibilitychange after unmount must trigger no fetches.
    vi.setSystemTime(Date.now() + 20_000);
    vi.advanceTimersByTime(5000);
    document.dispatchEvent(new Event('visibilitychange'));
    await flushPromises();
    expect(dailyFetchCount).toBe(1);
    expect(historyFetchCount).toBe(1);
  });

  it('ignores a slow older daily edition response after switching to a newer date', async () => {
    let resolveSlowDaily: ((resp: Response) => void) | null = null;

    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) => {
        const url = String(input);
        if (url.startsWith('/api/v1/meta')) {
          return Promise.resolve(
            new Response(JSON.stringify(MOCK_META), {
              status: 200,
              headers: DEFAULT_HEADERS,
            }),
          );
        }
        if (url.startsWith('/api/v1/daily/history')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                data: [
                  MOCK_DAILY.data,
                  {
                    ...MOCK_DAILY.data,
                    date: '2026-11-28',
                    word: {...MOCK_DAILY.data.word, word: 'pragmatic'},
                  },
                ],
                meta: MOCK_DAILY.meta,
              }),
              {status: 200, headers: DEFAULT_HEADERS},
            ),
          );
        }
        if (url.includes('date=2026-11-28')) {
          return new Promise<Response>((resolve) => {
            resolveSlowDaily = resolve;
          });
        }
        if (url.startsWith('/api/v1/daily')) {
          return Promise.resolve(
            new Response(JSON.stringify(MOCK_DAILY), {
              status: 200,
              headers: DEFAULT_HEADERS,
            }),
          );
        }
        if (url.startsWith('/api/v1/words/random')) {
          return Promise.resolve(
            new Response(JSON.stringify(MOCK_RANDOM_WORDS), {status: 200}),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify(MOCK_QUOTES), {status: 200}),
        );
      }),
    );

    const wrapper = mount(App);
    await flushPromises();

    const dailyHeadword = () =>
      wrapper.findAll('.word-card .headword')[0]?.text() ?? '';
    expect(dailyHeadword()).toBe('serendipity');

    // Click historical chip 2026-11-28 (slow), then click "回到今日" (fast).
    const historyChip = wrapper
      .findAll('.history-strip .chip-btn')
      .find((b) => b.text() === '2026-11-28')!;
    await historyChip.trigger('click');

    const todayBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('回到今日'))!;
    await todayBtn.trigger('click');
    await flushPromises();
    expect(dailyHeadword()).toBe('serendipity');

    // Resolve the stale 2026-11-28 response afterwards; it must be ignored.
    if (resolveSlowDaily !== null) {
      (resolveSlowDaily as (resp: Response) => void)(
        new Response(
          JSON.stringify({
            data: {
              ...MOCK_DAILY.data,
              date: '2026-11-28',
              word: {...MOCK_DAILY.data.word, word: 'pragmatic'},
            },
            meta: MOCK_DAILY.meta,
          }),
          {status: 200, headers: DEFAULT_HEADERS},
        ),
      );
    }
    await flushPromises();

    expect(dailyHeadword()).toBe('serendipity');
    expect(
      (wrapper.find('#daily-date-input').element as HTMLInputElement).value,
    ).toBe('2026-11-29');
    wrapper.unmount();
  });

  it('aborts and ignores a stale playground response when switching formats quickly', async () => {
    let resolveSlowYaml: ((resp: Response) => void) | null = null;
    let yamlSignal: AbortSignal | undefined;

    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('format=yaml')) {
          yamlSignal = init?.signal ?? undefined;
          return new Promise<Response>((resolve) => {
            resolveSlowYaml = resolve;
          });
        }
        if (url.includes('format=text')) {
          return Promise.resolve(
            new Response('serendipity — fresh text output', {
              status: 200,
              headers: {
                ...DEFAULT_HEADERS,
                'content-type': 'text/plain; charset=utf-8',
              },
            }),
          );
        }
        if (url.startsWith('/api/v1/meta')) {
          return Promise.resolve(
            new Response(JSON.stringify(MOCK_META), {
              status: 200,
              headers: DEFAULT_HEADERS,
            }),
          );
        }
        if (url.startsWith('/api/v1/daily/history')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({data: [MOCK_DAILY.data], meta: MOCK_DAILY.meta}),
              {status: 200, headers: DEFAULT_HEADERS},
            ),
          );
        }
        if (url.startsWith('/api/v1/daily')) {
          return Promise.resolve(
            new Response(JSON.stringify(MOCK_DAILY), {
              status: 200,
              headers: DEFAULT_HEADERS,
            }),
          );
        }
        if (url.startsWith('/api/v1/words/random')) {
          return Promise.resolve(
            new Response(JSON.stringify(MOCK_RANDOM_WORDS), {status: 200}),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify(MOCK_QUOTES), {status: 200}),
        );
      }),
    );

    const wrapper = mount(App);
    await flushPromises();

    const findTab = (label: string) =>
      wrapper
        .findAll('.format-tabs .chip-btn')
        .find((b) => b.text() === label)!;

    // Trigger slow YAML request, then switch immediately to TEXT.
    await findTab('YAML').trigger('click');
    await findTab('TEXT').trigger('click');
    await flushPromises();

    expect(yamlSignal?.aborted).toBe(true);
    expect(wrapper.find('.code-viewer').text()).toBe(
      'serendipity — fresh text output',
    );
    expect(wrapper.find('.headers-bar').text()).toContain(
      'content-type: text/plain; charset=utf-8',
    );

    // Even if the stale YAML promise still resolves, it must not overwrite TEXT output.
    if (resolveSlowYaml !== null) {
      (resolveSlowYaml as (resp: Response) => void)(
        new Response('stale: yaml-body', {
          status: 200,
          headers: {
            ...DEFAULT_HEADERS,
            'content-type': 'application/yaml; charset=utf-8',
          },
        }),
      );
    }
    await flushPromises();

    expect(wrapper.find('.code-viewer').text()).toBe(
      'serendipity — fresh text output',
    );
    expect(wrapper.find('.headers-bar').text()).not.toContain(
      'application/yaml',
    );
    wrapper.unmount();
  });

  it('renders playground SVG preview from a single fetch via blob URL and revokes old URLs', async () => {
    const fetchSpy = vi.mocked(globalThis.fetch);
    const wrapper = mount(App);
    await flushPromises();

    // Switch endpoint to /api/v1/words/random, then select SVG format.
    const endpointSelect = wrapper.find('#pg-endpoint');
    await endpointSelect.setValue('/api/v1/words/random');
    await endpointSelect.trigger('change');
    await flushPromises();

    const svgCallsBefore = fetchSpy.mock.calls.filter((c) =>
      String(c[0]).includes('format=svg'),
    ).length;
    expect(svgCallsBefore).toBe(0);

    const findTab = (label: string) =>
      wrapper
        .findAll('.format-tabs .chip-btn')
        .find((b) => b.text() === label)!;

    await findTab('SVG').trigger('click');
    await flushPromises();

    // Exactly one network fetch for the SVG request; <img> uses a blob: URL from that body.
    const svgCallsAfterFirst = fetchSpy.mock.calls.filter((c) =>
      String(c[0]).includes('format=svg'),
    ).length;
    expect(svgCallsAfterFirst).toBe(1);
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    const createdBlob = (createObjectUrlSpy.mock.calls[0] as unknown[])[0];
    expect(createdBlob).toBeInstanceOf(Blob);
    expect((createdBlob as Blob).type).toBe('image/svg+xml');
    expect(wrapper.find('.svg-preview-img').attributes('src')).toBe(
      'blob:mock-svg-1',
    );

    // Re-running the SVG request fetches once more and revokes the previous blob URL.
    const sendBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('发送实时请求'))!;
    await sendBtn.trigger('click');
    await flushPromises();

    const svgCallsAfterSecond = fetchSpy.mock.calls.filter((c) =>
      String(c[0]).includes('format=svg'),
    ).length;
    expect(svgCallsAfterSecond).toBe(2);
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:mock-svg-1');
    expect(wrapper.find('.svg-preview-img').attributes('src')).toBe(
      'blob:mock-svg-2',
    );

    // Switching away from SVG revokes the current blob URL and hides the preview image.
    await findTab('JSON').trigger('click');
    await flushPromises();
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:mock-svg-2');
    expect(wrapper.find('.svg-preview-img').exists()).toBe(false);

    // Switching back to SVG and unmounting revokes the active blob URL.
    await findTab('SVG').trigger('click');
    await flushPromises();
    expect(wrapper.find('.svg-preview-img').attributes('src')).toBe(
      'blob:mock-svg-3',
    );

    wrapper.unmount();
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:mock-svg-3');
  });

  it('keeps the old SVG preview during a refresh and removes it if the refresh fails', async () => {
    const fetchSpy = vi.mocked(globalThis.fetch);
    const wrapper = mount(App);
    try {
      await flushPromises();
      await wrapper.get('#pg-tab-svg').trigger('click');
      await flushPromises();

      const preview = () => wrapper.find('.svg-preview-img');
      const previousUrl = preview().attributes('src');
      let resolveRefresh!: (response: Response) => void;
      fetchSpy.mockImplementationOnce(() => new Promise((resolve) => {
        resolveRefresh = resolve;
      }));

      await wrapper.get('.playground-controls .btn-primary').trigger('click');
      expect(preview().attributes('src')).toBe(previousUrl);
      expect(revokeObjectUrlSpy).not.toHaveBeenCalled();

      resolveRefresh(new Response('Service unavailable', {status: 503}));
      await flushPromises();
      expect(preview().exists()).toBe(false);
      expect(revokeObjectUrlSpy).toHaveBeenCalledExactlyOnceWith(previousUrl);
      expect(wrapper.get('.code-viewer').text()).toBe('Service unavailable');
    } finally {
      wrapper.unmount();
    }
  });

  it('supports ARIA tab semantics and roving-tabindex keyboard navigation in the playground', async () => {
    const wrapper = mount(App, {attachTo: document.body});
    try {
      await flushPromises();

      const tabs = () => wrapper.findAll('.format-tabs [role="tab"]');
      const panel = () => wrapper.find('#pg-response-panel');

      expect(tabs().length).toBe(8);
      expect(tabs()[0]!.attributes('aria-selected')).toBe('true');
      expect(tabs()[0]!.attributes('tabindex')).toBe('0');
      expect(tabs()[0]!.attributes('aria-controls')).toBe('pg-response-panel');
      expect(tabs()[1]!.attributes('aria-selected')).toBe('false');
      expect(tabs()[1]!.attributes('tabindex')).toBe('-1');
      expect(panel().attributes('role')).toBe('tabpanel');
      expect(panel().attributes('aria-labelledby')).toBe('pg-tab-json');

      // ArrowRight moves from JSON -> TEXT and shifts focus.
      await tabs()[0]!.trigger('keydown', {key: 'ArrowRight'});
      await flushPromises();
      expect(tabs()[1]!.attributes('aria-selected')).toBe('true');
      expect(tabs()[1]!.attributes('tabindex')).toBe('0');
      expect(tabs()[0]!.attributes('tabindex')).toBe('-1');
      expect(panel().attributes('aria-labelledby')).toBe('pg-tab-text');
      expect(document.activeElement?.id).toBe('pg-tab-text');

      // End jumps to the last format tab (JS).
      await tabs()[1]!.trigger('keydown', {key: 'End'});
      await flushPromises();
      expect(tabs()[7]!.attributes('aria-selected')).toBe('true');
      expect(panel().attributes('aria-labelledby')).toBe('pg-tab-js');
      expect(document.activeElement?.id).toBe('pg-tab-js');

      // ArrowRight on last tab wraps back to JSON.
      await tabs()[7]!.trigger('keydown', {key: 'ArrowRight'});
      await flushPromises();
      expect(tabs()[0]!.attributes('aria-selected')).toBe('true');
      expect(document.activeElement?.id).toBe('pg-tab-json');

      // ArrowLeft on first tab wraps to last tab (JS).
      await tabs()[0]!.trigger('keydown', {key: 'ArrowLeft'});
      await flushPromises();
      expect(tabs()[7]!.attributes('aria-selected')).toBe('true');
      expect(document.activeElement?.id).toBe('pg-tab-js');

      // Home jumps back to the first tab (JSON).
      await tabs()[7]!.trigger('keydown', {key: 'Home'});
      await flushPromises();
      expect(tabs()[0]!.attributes('aria-selected')).toBe('true');
      expect(panel().attributes('aria-labelledby')).toBe('pg-tab-json');
      expect(document.activeElement?.id).toBe('pg-tab-json');
    } finally {
      wrapper.unmount();
    }
  });

  it('handles clipboard failures gracefully and clears the copied reset timer on unmount', async () => {
    const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout');

    // Case 1: navigator.clipboard.writeText rejects.
    writeTextSpy.mockRejectedValueOnce(new Error('Permission denied'));
    const wrapper = mount(App);
    await flushPromises();

    const copyBtn = () =>
      wrapper
        .findAll('button')
        .find(
          (b) => b.text().includes('复制 cURL') || b.text().includes('已复制'),
        )!;

    await copyBtn().trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('复制失败，请手动复制命令。');
    expect(copyBtn().text()).toBe('复制 cURL');

    // Case 2: navigator.clipboard is unavailable (e.g. insecure context).
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: undefined,
    });
    await copyBtn().trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('复制失败，请手动复制命令。');

    // Case 3: successful copy clears its pending reset timer on unmount.
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {writeText: writeTextSpy},
    });
    await copyBtn().trigger('click');
    await flushPromises();
    expect(copyBtn().text()).toBe('已复制');
    expect(wrapper.text()).not.toContain('复制失败，请手动复制命令。');

    clearTimeoutSpy.mockClear();
    wrapper.unmount();
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
  });

  it('reads a valid initial ?date= from the URL and preserves other params and hash', async () => {
    window.history.replaceState(null, '', '/?foo=bar&date=2026-11-28#daily');
    const wrapper = mount(App);
    await flushPromises();

    expect(wrapper.findAll('.word-card .headword')[0]?.text()).toBe(
      'pragmatic',
    );
    expect(window.location.search).toBe('?foo=bar&date=2026-11-28');
    expect(window.location.hash).toBe('#daily');
    wrapper.unmount();
  });

  it('ignores and strips invalid or future ?date= params on page load', async () => {
    // Non-existent calendar date (Feb 30) is stripped immediately while preserving other params/hash.
    window.history.replaceState(null, '', '/?lang=zh&date=2026-02-30#top');
    const wrapper1 = mount(App);
    await flushPromises();

    expect(wrapper1.findAll('.word-card .headword')[0]?.text()).toBe(
      'serendipity',
    );
    expect(window.location.search).toBe('?lang=zh');
    expect(window.location.hash).toBe('#top');
    wrapper1.unmount();

    // Syntactically valid date after server_date (HTTP 400 from API) is stripped and falls back to today.
    const defaultFetch = vi.mocked(globalThis.fetch);
    const wrappedFetch = vi.fn(
      (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).includes('date=2099-01-01')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                title: 'Future Date Forbidden',
                status: 400,
                detail: 'requested date exceeds server local date',
              }),
              {status: 400, headers: {'content-type': 'application/problem+json'}},
            ),
          );
        }
        return defaultFetch(input, init);
      },
    );
    vi.stubGlobal('fetch', wrappedFetch);

    window.history.replaceState(null, '', '/?keep=1&date=2099-01-01#section');
    const wrapper2 = mount(App);
    await flushPromises();

    expect(wrapper2.findAll('.word-card .headword')[0]?.text()).toBe(
      'serendipity',
    );
    expect(wrapper2.find('.alert-banner').exists()).toBe(false);
    expect(window.location.search).toBe('?keep=1');
    expect(window.location.hash).toBe('#section');
    wrapper2.unmount();
  });

  it('updates ?date= when selecting a history chip and removes it on reset to today or midnight rollover', async () => {
    let dailyCall = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) => {
        const url = String(input);
        if (url.startsWith('/api/v1/meta')) {
          return Promise.resolve(
            new Response(JSON.stringify(MOCK_META), {
              status: 200,
              headers: DEFAULT_HEADERS,
            }),
          );
        }
        if (url.startsWith('/api/v1/daily/history')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                data: [
                  MOCK_DAILY.data,
                  {
                    ...MOCK_DAILY.data,
                    date: '2026-11-28',
                    word: {...MOCK_DAILY.data.word, word: 'pragmatic'},
                  },
                ],
                meta: MOCK_DAILY.meta,
              }),
              {status: 200, headers: DEFAULT_HEADERS},
            ),
          );
        }
        if (url.includes('date=2026-11-28')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                data: {
                  ...MOCK_DAILY.data,
                  date: '2026-11-28',
                  word: {...MOCK_DAILY.data.word, word: 'pragmatic'},
                },
                meta: {...MOCK_DAILY.meta, next_rollover_in_sec: 1},
              }),
              {status: 200, headers: DEFAULT_HEADERS},
            ),
          );
        }
        if (url.startsWith('/api/v1/daily')) {
          dailyCall += 1;
          return Promise.resolve(
            new Response(
              JSON.stringify({
                ...MOCK_DAILY,
                meta: {...MOCK_DAILY.meta, next_rollover_in_sec: dailyCall === 1 ? 10 : 86400},
              }),
              {status: 200, headers: DEFAULT_HEADERS},
            ),
          );
        }
        if (url.startsWith('/api/v1/words/random')) {
          return Promise.resolve(
            new Response(JSON.stringify(MOCK_RANDOM_WORDS), {status: 200}),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify(MOCK_QUOTES), {status: 200}),
        );
      }),
    );

    window.history.replaceState(null, '', '/?ref=nav#daily');
    const wrapper = mount(App);
    await flushPromises();
    expect(window.location.search).toBe('?ref=nav');

    // Selecting a history chip writes ?date= while keeping existing query params and hash.
    const historyChip = wrapper
      .findAll('.history-strip .chip-btn')
      .find((b) => b.text() === '2026-11-28')!;
    await historyChip.trigger('click');
    await flushPromises();
    expect(window.location.search).toBe('?ref=nav&date=2026-11-28');
    expect(window.location.hash).toBe('#daily');

    // Clicking "回到今日" removes ?date= while preserving other params and hash.
    const todayBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('回到今日'))!;
    await todayBtn.trigger('click');
    await flushPromises();
    expect(window.location.search).toBe('?ref=nav');
    expect(window.location.hash).toBe('#daily');

    // Select history chip again, then let midnight rollover fire -> removes ?date=.
    await historyChip.trigger('click');
    await flushPromises();
    expect(window.location.search).toBe('?ref=nav&date=2026-11-28');

    vi.advanceTimersByTime(1000);
    await flushPromises();
    expect(window.location.search).toBe('?ref=nav');
    expect(window.location.hash).toBe('#daily');
    wrapper.unmount();
  });

  it('cycles theme preference, persists to localStorage, and updates SVG requests to theme=dark', async () => {
    const fetchSpy = vi.mocked(globalThis.fetch);
    const wrapper = mount(App);
    await flushPromises();

    const themeBtn = () => wrapper.find('.theme-toggle-btn');
    expect(themeBtn().text()).toBe('主题：跟随系统');
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();

    // 跟随系统 -> 浅色
    await themeBtn().trigger('click');
    expect(themeBtn().text()).toBe('主题：浅色');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');

    // 浅色 -> 深色
    await themeBtn().trigger('click');
    expect(themeBtn().text()).toBe('主题：深色');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    // Selecting SVG in dark mode sends theme=dark and shows it in cURL preview.
    const svgTab = wrapper
      .findAll('.format-tabs [role="tab"]')
      .find((b) => b.text() === 'SVG')!;
    await svgTab.trigger('click');
    await flushPromises();

    const svgUrls = fetchSpy.mock.calls
      .map((c) => String(c[0]))
      .filter((u) => u.includes('format=svg'));
    expect(svgUrls[svgUrls.length - 1]).toContain('theme=dark');
    expect(wrapper.find('.curl-text').text()).toContain('theme=dark');

    // 深色 -> 跟随系统 (light in jsdom default matchMedia) refreshes SVG without theme=dark.
    await themeBtn().trigger('click');
    await flushPromises();
    expect(themeBtn().text()).toBe('主题：跟随系统');
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('system');

    const latestSvgUrl = fetchSpy.mock.calls
      .map((c) => String(c[0]))
      .filter((u) => u.includes('format=svg'))
      .pop();
    expect(latestSvgUrl).toBe('/api/v1/daily?format=svg');

    wrapper.unmount();
  });

  it('applies stored data-theme on startup and survives localStorage access errors', async () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    expect(initThemePreference()).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

    const wrapper1 = mount(App);
    await flushPromises();
    expect(wrapper1.find('.theme-toggle-btn').text()).toBe('主题：深色');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    wrapper1.unmount();

    // Throwing storage getters/setters must not break initialization, mounting, or toggling.
    document.documentElement.removeAttribute('data-theme');
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });

    expect(initThemePreference()).toBe('system');
    const wrapper2 = mount(App);
    await flushPromises();
    expect(wrapper2.find('.theme-toggle-btn').text()).toBe('主题：跟随系统');

    await wrapper2.find('.theme-toggle-btn').trigger('click');
    expect(wrapper2.find('.theme-toggle-btn').text()).toBe('主题：浅色');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    wrapper2.unmount();
  });

  it('renders no hardcoded version or dataset fallback when /api/v1/meta fails', async () => {
    // Scenario 1: /api/v1/meta fails (503) while /api/v1/daily succeeds -> shows only Dataset v20, no v0.1.1.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.startsWith('/api/v1/meta')) {
          return new Response(JSON.stringify({detail: 'Meta unavailable'}), {
            status: 503,
            headers: {'content-type': 'application/problem+json'},
          });
        }
        if (url.startsWith('/api/v1/daily/history')) {
          return new Response(
            JSON.stringify({data: [MOCK_DAILY.data], meta: MOCK_DAILY.meta}),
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
          return new Response(JSON.stringify(MOCK_RANDOM_WORDS), {status: 200});
        }
        return new Response(JSON.stringify(MOCK_QUOTES), {status: 200});
      }),
    );

    const wrapper1 = mount(App);
    // Before any API response settles, no fallback version badge is rendered.
    expect(wrapper1.find('.status-pill-accent').exists()).toBe(false);
    await flushPromises();

    const strip1 = wrapper1.find('.status-strip');
    expect(strip1.text()).not.toContain('v0.1.1');
    expect(wrapper1.find('.status-pill-accent').text()).toBe('Dataset v20');
    wrapper1.unmount();

    // Scenario 2: both /api/v1/meta and /api/v1/daily fail -> version/dataset badge omitted completely.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Unavailable', {status: 503})),
    );

    const wrapper2 = mount(App);
    await flushPromises();
    const strip2 = wrapper2.find('.status-strip');
    expect(wrapper2.find('.status-pill-accent').exists()).toBe(false);
    expect(strip2.text()).not.toContain('v0.1.1');
    expect(strip2.text()).not.toContain('Dataset v');
    wrapper2.unmount();
  });
});
