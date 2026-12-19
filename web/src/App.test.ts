/**
 * @fileoverview Component integration tests for the Open Daily English SPA (`App.vue`).
 */

import {flushPromises, mount, type VueWrapper} from '@vue/test-utils';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import randomQuizFixture from '../../api/examples/quiz-random.json';
import App from './App.vue';
import {asyncViewRuntime} from './composables/async_view';
import {initLocalePreference, LOCALE_STORAGE_KEY} from './composables/i18n';
import {resetSharedQuizSession} from './composables/quiz_session';
import {QUIZ_STORAGE_KEYS, useQuizStorage} from './composables/quiz_storage';
import {clearStatsCache} from './composables/stats';
import {initThemePreference, THEME_STORAGE_KEY} from './composables/theme';
import type {StatsRange} from './types';

vi.mock('vue-chartjs', async () => {
  const {defineComponent, h} = await import('vue');
  const stub = (name: string) =>
    defineComponent({
      name,
      props: {
        data: {type: Object, required: true},
        options: {type: Object, required: true},
      },
      setup() {
        return () => h('canvas', {class: `stub-${name.toLowerCase()}`});
      },
    });
  return {
    Line: stub('LineChartStub'),
    Bar: stub('BarChartStub'),
  };
});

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
      category: 'quote',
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
    version: 'v0.1.6',
    dataset_version: 20,
    word_count: 36,
    example_count: 23,
    quote_count: 12,
    server_date: '2026-11-29',
    server_timezone: 'Asia/Shanghai',
    tags: [
      {name: 'ielts', count: 14},
      {name: 'kaoyan', count: 10},
      {name: 'ky', count: 10},
      {name: 'ngsl', count: 8},
    ],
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
      category: 'quote',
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

const MOCK_CALENDAR_MONTHS: Record<string, unknown> = {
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
      {date: '2026-11-28', word: 'pragmatic', cefr: 'B1', zh: '务实的'},
      {date: '2026-11-29', word: 'serendipity', cefr: 'C1', zh: '机缘巧合'},
    ],
  },
};

function makeMockStats(range: StatsRange = '7d') {
  return {
    data: {
      corpus: {
        dataset_version: 20,
        updated_at: '2026-11-29T00:00:00Z',
        word_count: 770609,
        example_count: 27616,
        quote_count: 1200,
        daily_pool_word_count: 8056,
        cefr_levels: [
          {name: 'A1', count: 200},
          {name: 'B1', count: 320},
          {name: 'C1', count: 180},
        ],
        pos_list: [{name: 'n', count: 650}],
        tags: [{name: 'ielts', count: 220}],
        quote_categories: [{name: 'quote', count: 120}],
        ngsl_tiers: [
          {name: 'NGSL', count: 300},
          {name: 'unlisted', count: 700},
        ],
        collins_stars: [
          {name: '0', count: 850},
          {name: '3', count: 150},
        ],
        word_length_buckets: [
          {name: '1-4', count: 230},
          {name: '5-8', count: 510},
        ],
      },
      editions: {
        total: 186,
        first_date: '2026-06-04',
        latest_date: '2026-11-29',
        recent: [
          {date: '2026-11-29', word: 'serendipity', cefr: 'C1'},
          {date: '2026-11-28', word: 'pragmatic', cefr: 'B1'},
        ],
      },
      usage: {
        enabled: true,
        generated_at: '2026-11-29T10:00:00+08:00',
        refresh_interval_seconds: 600,
        persistence: 'file',
        since: '2026-11-20T15:00:00+08:00',
        today_requests: 432,
        summary: {
          range,
          timezone: 'Asia/Shanghai',
          granularity: range === '24h' || range === '3d' || range === 'today' ? 'hour' : 'day',
          start: '2026-11-23T00:00:00+08:00',
          end: '2026-11-29T10:00:00+08:00',
          total_requests: range === '30d' ? 42000 : 12840,
          previous_total_requests: 11020,
          series: [
            {t: '2026-11-28', count: 1200},
            {t: '2026-11-29', count: 1500},
          ],
          hour_of_day: Array.from({length: 24}, (_, h) => h * 3),
          by_endpoint: [{name: 'random_words', count: 620}],
          by_format: [{name: 'json', count: 1020}],
          hot_filters: {
            cefr: [{name: 'B1', count: 150}],
            tags: [{name: 'ielts', count: 90}],
          },
          hot_words: [{name: 'serendipity', count: 57, cefr: 'C1'}],
        },
      },
    },
    meta: MOCK_DAILY.meta,
  };
}

const DEFAULT_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  vary: 'Accept',
  'x-service-version': 'v0.1.6',
  'x-dataset-version': '20',
  'x-server-timezone': 'Asia/Shanghai',
};

/** Flushes promises and lets the lazily imported DocsView chunk resolve. */
async function settle(): Promise<void> {
  await flushPromises();
  await vi.dynamicImportSettled();
  await flushPromises();
}

async function switchView(
  wrapper: VueWrapper,
  label: '今日' | '词库' | '测验' | '统计' | '文档',
): Promise<void> {
  const navBtn = wrapper
    .findAll('.primary-nav .nav-link')
    .find((btn) => btn.text().trim() === label);
  if (!navBtn) {
    throw new Error(`Nav tab "${label}" not found`);
  }
  await navBtn.trigger('click');
  await settle();
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {status, headers: DEFAULT_HEADERS});
}

/**
 * Layers per-test routes over the default fetch mock: `handler` returns a
 * response (or a pending promise) to take over a request, or `undefined` to
 * fall through to the defaults.
 */
function overrideFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined,
): void {
  const baseFetch = vi.mocked(fetch);
  const originalImpl = baseFetch.getMockImplementation()!;
  baseFetch.mockImplementation(async (input, init) => {
    const routed = handler(String(input), init);
    return routed !== undefined ? routed : originalImpl(input, init);
  });
}

function fetchedUrls(): string[] {
  return vi.mocked(fetch).mock.calls.map(([u]) => String(u));
}

function findButton(wrapper: VueWrapper, text: string) {
  const btn = wrapper.findAll('button').find((b) => b.text().includes(text));
  if (!btn) {
    throw new Error(`Button containing "${text}" not found`);
  }
  return btn;
}

describe('App.vue integration', () => {
  const speakSpy = vi.fn();
  const cancelSpy = vi.fn();
  const writeTextSpy = vi.fn(() => Promise.resolve());

  beforeEach(() => {
    clearStatsCache();
    resetSharedQuizSession();
    try {
      for (const key of Object.values(QUIZ_STORAGE_KEYS)) {
        window.localStorage.removeItem(key);
      }
      useQuizStorage().reload();
    } catch {
      // Ignore if storage is stubbed.
    }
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
        if (url.startsWith('/api/v1/stats.json')) {
          const r = (new URL(url, 'http://localhost').searchParams.get('range') ?? '7d') as StatsRange;
          return new Response(JSON.stringify(makeMockStats(r)), {
            status: 200,
            headers: DEFAULT_HEADERS,
          });
        }
        if (url.startsWith('/api/v1/meta.json')) {
          return new Response(JSON.stringify(MOCK_META), {
            status: 200,
            headers: DEFAULT_HEADERS,
          });
        }
        if (url.startsWith('/api/v1/daily/calendar.json')) {
          const month = new URL(url, 'http://localhost').searchParams.get('month') ?? '2026-11';
          if (month > '2026-11') {
            return new Response(JSON.stringify({detail: 'month must be YYYY-MM not exceeding server local month'}), {
              status: 400,
              headers: DEFAULT_HEADERS,
            });
          }
          const data = MOCK_CALENDAR_MONTHS[month] ?? {month, first_date: '2026-10-20', days: []};
          return new Response(JSON.stringify({data, meta: MOCK_DAILY.meta}), {
            status: 200,
            headers: DEFAULT_HEADERS,
          });
        }
        if (url.startsWith('/api/v1/daily/history.json')) {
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
        if (url.startsWith('/api/v1/daily.json')) {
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
          const rawSegment = decodeURIComponent(
            url.slice('/api/v1/dictionary/'.length).split('?')[0] ?? '',
          );
          const target = rawSegment.endsWith('.json')
            ? rawSegment.slice(0, -'.json'.length)
            : rawSegment;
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
        if (url.startsWith('/api/v1/quiz')) {
          const fixture = JSON.parse(JSON.stringify(randomQuizFixture)) as {
            data: {page: {next_offset: number | null; candidate_total: number; skipped: number}};
          };
          fixture.data.page.next_offset = null;
          fixture.data.page.candidate_total = 2;
          fixture.data.page.skipped = 0;
          return new Response(JSON.stringify(fixture), {
            status: 200,
            headers: DEFAULT_HEADERS,
          });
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

    // Today view renders word & quote cleanly without top concrete date prose, and exposes Top-Dock Calendar button
    expect(wrapper.text()).toContain('serendipity');
    expect(wrapper.text()).toContain('机缘巧合');
    expect(wrapper.text()).toContain('Fortune favors the prepared mind.');
    expect(wrapper.find('.edition-date-label').exists()).toBe(false);
    expect(wrapper.find('#top-calendar-btn').exists()).toBe(true);

    // Footer shows only the version and GitHub link.
    const footer = wrapper.find('.site-footer');
    expect(footer.find('.footer-version').text()).toBe('v0.1.6');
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

    // Switch to Docs view & verify two-pane Developer API Workbench + split Quickstart / Rate-Limits / Errors panes
    await switchView(wrapper, '文档');
    expect(window.location.search).toBe('?view=docs');
    expect(wrapper.find('#ep-daily').exists()).toBe(true);
    expect(wrapper.find('#nav-protocol').exists()).toBe(false);
    expect(wrapper.findAll('.doc-lead')).toHaveLength(0);

    await wrapper.find('#nav-quickstart').trigger('click');
    await flushPromises();
    expect(wrapper.find('#quickstart').exists()).toBe(true);
    expect(wrapper.text()).toContain('快速上手');
    expect(wrapper.text()).not.toContain('免鉴权');
    expect(wrapper.text()).not.toContain('无需鉴权');
    expect(wrapper.text()).not.toContain('CORS');
    expect(wrapper.text()).not.toContain('只读');

    // Copy Base URL works via CopyMorphButton on Quickstart pane
    const copyBaseBtn = wrapper.find('.baseurl-bar .copy-btn');
    await copyBaseBtn.trigger('click');
    await flushPromises();
    expect(writeTextSpy).toHaveBeenCalledTimes(1);
    expect(copyBaseBtn.text()).toBe('已复制');

    await wrapper.find('#nav-limits').trigger('click');
    await flushPromises();
    expect(wrapper.find('#limits').exists()).toBe(true);
    expect(wrapper.text()).toContain('请求限流');
    expect(wrapper.text()).toContain('25/s · 50');
    expect(wrapper.text()).toContain('5/s · 10');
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

    wrapper.unmount();
  });

  it('previews word, IPA, POS, and translation on calendar date click without mutating Today, and jumps to Explore via 查看详情', async () => {
    const wrapper = mount(App);
    await flushPromises();
    expect(wrapper.find('.headword').text()).toBe('serendipity');

    // Open floating Jewel Calendar modal from the Top Capsule Dock
    expect(wrapper.find('input[type="date"]').exists()).toBe(false);
    await wrapper.find('#top-calendar-btn').trigger('click');
    await flushPromises();
    const calendar = wrapper.find('.cal-modal-backdrop .edition-calendar');
    expect(calendar.exists()).toBe(true);
    expect(calendar.text()).toContain('pragmatic');

    // Clicking a date displays word, IPA, POS, and translation on the right pane WITHOUT changing Today behind it
    const pragmaticStamp = calendar
      .findAll('.cal-cell.has-edition button')
      .find((b) => b.text().includes('pragmatic'))!;
    await pragmaticStamp.trigger('click');
    await flushPromises();
    expect(calendar.find('.tearoff-word').text()).toBe('pragmatic');
    expect(calendar.find('.tearoff-ipa-row').exists()).toBe(true);
    expect(calendar.find('.tearoff-sense-list').text()).toContain('n.');
    expect(wrapper.find('main .headword').text()).toBe('serendipity');
    expect(window.location.search).toBe('');
    expect(wrapper.find('.edition-today-pill').exists()).toBe(false);

    // Clicking "查看详情" closes the modal and switches to Explore lookup for that exact word
    expect(calendar.find('.cal-summary').exists()).toBe(false);
    expect(calendar.find('.tearoff-open-btn').text()).toContain('查看详情');
    await calendar.find('.tearoff-open-btn').trigger('click');
    await flushPromises();
    expect(wrapper.find('.cal-modal-backdrop').exists()).toBe(false);
    expect(window.location.search).toBe('?view=explore&word=pragmatic');
    expect(wrapper.find('main .headword').text()).toBe('pragmatic');
    expect(wrapper.find('.edition-today-pill').exists()).toBe(false);

    // Switch to Explore, open filter drawer, apply filter, and remove via active chip
    await switchView(wrapper, '词库');
    const filterToggle = wrapper.find('.filter-toggle-btn');
    await filterToggle.trigger('click');
    await flushPromises();

    // CEFR is shown in the level buttons (and counted), not duplicated as a chip.
    await wrapper.find('#filter-cefr').setValue('C1');
    await flushPromises();
    expect(wrapper.find('.filter-count-dot').text()).toBe('1');
    expect(wrapper.find('.cefr-pill[data-cefr="C1"]').classes()).toContain('is-active');
    expect(wrapper.find('.filter-chip').exists()).toBe(false);
    await wrapper.find('.cefr-pill[data-cefr="C1"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('.filter-count-dot').exists()).toBe(false);

    await wrapper.find('#filter-pos').setValue('n');
    await flushPromises();
    expect(wrapper.find('.filter-count-dot').text()).toBe('1');
    expect(wrapper.find('.filter-chip').text()).toContain('词性 n');

    // Remove filter chip
    await wrapper.find('.filter-chip').trigger('click');
    await flushPromises();
    expect(wrapper.find('.filter-count-dot').exists()).toBe(false);

    const tagFilter = wrapper.get('#filter-tag');
    expect(tagFilter.get('option[value="kaoyan"]').text()).toBe('考研 (kaoyan) (10)');
    expect(tagFilter.get('option[value="ky"]').text()).toBe('考研 (ky) (10)');
    expect(tagFilter.get('option[value="ngsl"]').text()).toBe('NGSL (8)');
    await tagFilter.setValue('kaoyan');
    await flushPromises();
    expect(wrapper.get('.filter-chip').text()).toBe('考研 (kaoyan)');
    expect(fetchedUrls().some((url) => url.startsWith('/api/v1/words/random?') && url.includes('tag=kaoyan'))).toBe(true);

    // Refresh quote
    const quoteBtn = wrapper.findAll('button').find((b) => b.text().includes('换句名言'))!;
    await quoteBtn.trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('Knowledge is power.');

    wrapper.unmount();
  });

  it('focuses one endpoint at a time in the two-pane DocsView workbench and switches routes & response tabs cleanly', async () => {
    window.history.replaceState(null, '', '/?view=docs');
    const wrapper = mount(App);
    await settle();

    // /api/v1/daily is focused in the right workbench pane by default
    expect(wrapper.find('#ep-daily').exists()).toBe(true);
    expect(wrapper.find('#ep-history').exists()).toBe(false);
    expect(wrapper.find('#ep-daily .code-viewer-sample').exists()).toBe(true);

    const respTab = wrapper
      .findAll('#ep-daily .sample-switch-bar .sample-switch-btn')
      .find((b) => b.text().includes('200'))!;
    await respTab.trigger('click');
    await flushPromises();
    expect(wrapper.find('#ep-daily .code-viewer-sample').text()).toContain('"serendipity"');

    // Clicking /daily/history in the left rail swaps the focused pane cleanly
    await wrapper.find('#nav-ep-history').trigger('click');
    await flushPromises();
    expect(wrapper.find('#ep-daily').exists()).toBe(false);
    expect(wrapper.find('#ep-history').exists()).toBe(true);

    wrapper.unmount();
  });

  it('supports keyboard shortcuts (/ for quick search, ArrowRight/ArrowLeft in explore)', async () => {
    const wrapper = mount(App, {attachTo: document.body});
    await flushPromises();

    window.dispatchEvent(new KeyboardEvent('keydown', {key: '/', cancelable: true}));
    await flushPromises();
    expect(window.location.search).toBe('?view=explore');
    expect(document.activeElement).toBe(wrapper.find('.search-input').element);

    (document.activeElement as HTMLElement | null)?.blur();
    window.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', cancelable: true}));
    await flushPromises();
    expect(wrapper.text()).toContain('eloquent');

    window.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowLeft', cancelable: true}));
    await flushPromises();
    expect(wrapper.text()).toContain('resilience');

    wrapper.unmount();
  });

  it('ignores handled, composing, repeat, Shift+Arrow, and arrow-widget events in global shortcuts', async () => {
    const wrapper = mount(App, {attachTo: document.body});
    await flushPromises();
    await switchView(wrapper, '词库');
    await flushPromises();
    expect(wrapper.find('.headword').text()).toBe('resilience');

    // Already handled (defaultPrevented) events must not trigger global shortcuts.
    const preventedArrow = new KeyboardEvent('keydown', {key: 'ArrowRight', cancelable: true});
    preventedArrow.preventDefault();
    window.dispatchEvent(preventedArrow);
    const preventedCal = new KeyboardEvent('keydown', {key: 'c', cancelable: true});
    preventedCal.preventDefault();
    window.dispatchEvent(preventedCal);
    await flushPromises();
    expect(wrapper.find('.headword').text()).toBe('resilience');
    expect(wrapper.find('.cal-modal-backdrop').exists()).toBe(false);

    // Composition events (isComposing / keyCode 229) and key repeats must be ignored.
    const composingArrow = new KeyboardEvent('keydown', {key: 'ArrowRight', cancelable: true});
    Object.defineProperty(composingArrow, 'isComposing', {value: true});
    window.dispatchEvent(composingArrow);
    const ime229Cal = new KeyboardEvent('keydown', {key: 'c', cancelable: true});
    Object.defineProperty(ime229Cal, 'keyCode', {value: 229});
    window.dispatchEvent(ime229Cal);
    window.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', repeat: true, cancelable: true}));
    window.dispatchEvent(new KeyboardEvent('keydown', {key: 'c', repeat: true, cancelable: true}));
    await flushPromises();
    expect(wrapper.find('.headword').text()).toBe('resilience');
    expect(wrapper.find('.cal-modal-backdrop').exists()).toBe(false);

    // Shift+ArrowRight must not advance the word.
    window.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', shiftKey: true, cancelable: true}));
    await flushPromises();
    expect(wrapper.find('.headword').text()).toBe('resilience');

    // ArrowRight on a tab inside a tablist must not change the word.
    const firstTab = wrapper.find('.explore-mode-seg [role="tab"]').element as HTMLButtonElement;
    firstTab.focus();
    const tabArrow = new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true, cancelable: true});
    firstTab.dispatchEvent(tabArrow);
    await flushPromises();
    expect(wrapper.find('.headword').text()).toBe('resilience');

    // Shortcuts still work on ordinary buttons outside arrow-consuming widgets.
    const cefrAllBtn = wrapper.find('.explore-cefr-rail .cefr-pill').element as HTMLButtonElement;
    cefrAllBtn.focus();
    cefrAllBtn.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true, cancelable: true}));
    await flushPromises();
    expect(wrapper.find('.headword').text()).toBe('eloquent');

    // Shift+ArrowLeft must not step back, whereas plain ArrowLeft still does.
    cefrAllBtn.dispatchEvent(
      new KeyboardEvent('keydown', {key: 'ArrowLeft', shiftKey: true, bubbles: true, cancelable: true}),
    );
    await flushPromises();
    expect(wrapper.find('.headword').text()).toBe('eloquent');

    cefrAllBtn.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowLeft', bubbles: true, cancelable: true}));
    await flushPromises();
    expect(wrapper.find('.headword').text()).toBe('resilience');

    wrapper.unmount();
  });

  it('lets ArrowLeft/ArrowRight turn words after a pointer click on Explore mode tabs while keeping keyboard tab arrows', async () => {
    const wrapper = mount(App, {attachTo: document.body});
    await flushPromises();
    await switchView(wrapper, '词库');
    await flushPromises();

    const [lookupTab, flashTab] = wrapper.findAll('.explore-mode-seg [role="tab"]');
    const lookupEl = lookupTab!.element as HTMLButtonElement;
    const flashEl = flashTab!.element as HTMLButtonElement;
    const headword = () => wrapper.find('.headword, .flashcard-headword').text();

    // 1. Mouse click on Flashcards: focus stays on the tab, and ArrowRight / ArrowLeft turn the word.
    await flashTab!.trigger('pointerdown');
    await flashTab!.trigger('mousedown');
    flashEl.focus();
    await flashTab!.trigger('click', {detail: 1});
    await flushPromises();
    expect(flashTab!.attributes('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(flashEl);

    flashEl.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true, cancelable: true}));
    await flushPromises();
    expect(flashTab!.attributes('aria-selected')).toBe('true');
    expect(headword()).toBe('eloquent');
    expect(document.activeElement).toBe(flashEl);

    flashEl.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowLeft', bubbles: true, cancelable: true}));
    await flushPromises();
    expect(flashTab!.attributes('aria-selected')).toBe('true');
    expect(headword()).toBe('resilience');

    // 2. Mouse click on Lookup: focus stays on Lookup tab, and ArrowRight turns the word.
    await lookupTab!.trigger('pointerdown');
    await lookupTab!.trigger('mousedown');
    lookupEl.focus();
    await lookupTab!.trigger('click', {detail: 1});
    await flushPromises();
    expect(lookupTab!.attributes('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(lookupEl);

    lookupEl.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true, cancelable: true}));
    await flushPromises();
    expect(lookupTab!.attributes('aria-selected')).toBe('true');
    expect(headword()).toBe('eloquent');
    expect(document.activeElement).toBe(lookupEl);

    // 3. Touch tap order (pointerdown -> pointerup -> mousedown -> focus -> click) on Flashcards also lets arrows turn words.
    await flashTab!.trigger('pointerdown');
    await flashTab!.trigger('pointerup');
    await flashTab!.trigger('mousedown');
    flashEl.focus();
    await flashTab!.trigger('click', {detail: 1});
    await flushPromises();
    flashEl.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowLeft', bubbles: true, cancelable: true}));
    await flushPromises();
    expect(flashTab!.attributes('aria-selected')).toBe('true');
    expect(headword()).toBe('resilience');

    // 4. Pressing Enter or Space on the tab engages keyboard tab mode: arrows now switch tabs without turning the word.
    flashEl.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}));
    await flashTab!.trigger('click', {detail: 0});
    await flushPromises();
    flashEl.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowLeft', bubbles: true, cancelable: true}));
    await flushPromises();
    expect(lookupTab!.attributes('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(lookupEl);
    expect(headword()).toBe('resilience');

    // 5. Leaving the tablist and re-entering via keyboard keeps arrow keys switching tabs.
    await flashTab!.trigger('pointerdown');
    flashEl.focus();
    await flashTab!.trigger('click', {detail: 1});
    await flushPromises();
    const cefrAll = wrapper.find('.explore-cefr-rail .cefr-pill').element as HTMLButtonElement;
    cefrAll.focus();
    flashEl.focus();
    await flushPromises();
    flashEl.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true, cancelable: true}));
    await flushPromises();
    expect(lookupTab!.attributes('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(lookupEl);
    expect(headword()).toBe('resilience');

    wrapper.unmount();
  });

  it('automatically refreshes daily edition and history when midnight rollover timer hits zero', async () => {
    let dailyCalls = 0;
    const baseFetch = vi.mocked(fetch);
    const originalImpl = baseFetch.getMockImplementation()!;
    baseFetch.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/daily.json') {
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

  it('uses next_rollover_at when next_rollover_in_sec is stale from CDN cache', async () => {
    let dailyCalls = 0;
    const baseFetch = vi.mocked(fetch);
    const originalImpl = baseFetch.getMockImplementation()!;
    baseFetch.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/v1/daily.json') {
        dailyCalls += 1;
        const rolloverAt = new Date(Date.now() + (dailyCalls === 1 ? 2000 : 86_400_000)).toISOString();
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
              next_rollover_in_sec: dailyCalls === 1 ? 7202 : 86400,
              next_rollover_at: rolloverAt,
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
      if (String(input).startsWith('/api/v1/daily.json') && !String(input).includes('history')) {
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
      if (String(input).startsWith('/api/v1/meta.json')) {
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
      fetchMock.mock.calls.some(([u]) => String(u) === '/api/v1/dictionary/Polish.json'),
    ).toBe(true);

    await input.setValue('random');
    await wrapper.find('.search-form').trigger('submit');
    await flushPromises();
    expect(
      fetchMock.mock.calls.some(([u]) => String(u) === '/api/v1/dictionary/random.json'),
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
      if (url === '/api/v1/dictionary/slow.json') {
        return new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        });
      }
      if (url === '/api/v1/dictionary/bad.json') {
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
    await wrapper3.find('#top-calendar-btn').trigger('click');
    await flushPromises();
    const stamp = wrapper3
      .findAll('.cal-cell.has-edition button')
      .find((b) => b.text().includes('pragmatic'))!;
    await stamp.trigger('click');
    await flushPromises();
    // Selecting a date inside the calendar previews it on the right without mutating the background URL or showing "回今日"
    expect(window.location.search).toBe('?ref=nav');
    expect(wrapper3.find('.edition-today-pill').exists()).toBe(false);
    expect(wrapper3.find('main .headword').text()).toBe('serendipity');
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
    expect(wrapper.find('#top-calendar-btn').attributes('aria-label')).toBe('Open edition calendar');
    expect(wrapper.find('.locale-toggle-btn').text().trim()).toBe('中');

    await wrapper.find('.locale-toggle-btn').trigger('click');
    await flushPromises();
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('zh-CN');
    expect(wrapper.find('.primary-nav').text()).toContain('今日');
    expect(wrapper.find('#top-calendar-btn').attributes('aria-label')).toBe('打开日历归档');
    expect(wrapper.find('.locale-toggle-btn').text().trim()).toBe('EN');

    wrapper.unmount();
  });

  it('omits topbar search icon and triggers live fuzzy search only when typing 3+ letters in Explore', async () => {
    vi.useFakeTimers();
    try {
      const wrapper = mount(App);
      await flushPromises();

      // Topbar actions hold only Calendar, Locale, and Theme buttons (no search magnifying glass)
      expect(wrapper.findAll('.topbar-actions .icon-btn')).toHaveLength(3);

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
      await wrapper.find('.search-suggestion-row').trigger('click');
      await flushPromises();
      expect(wrapper.find('.search-suggestions').exists()).toBe(false);
      expect(wrapper.text()).toContain('serendipity');

      wrapper.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  describe('Edition calendar modal (Top Capsule Dock)', () => {
    it('opens from #top-calendar-btn, lists stored editions, previews Almanac without closing, and opens a picked day', async () => {
      const wrapper = mount(App);
      await flushPromises();

      // Calendar modal is closed until triggered from the Top Capsule Dock
      expect(wrapper.find('.edition-calendar').exists()).toBe(false);
      await wrapper.find('#top-calendar-btn').trigger('click');
      await flushPromises();

      const calendar = wrapper.find('.edition-calendar');
      expect(calendar.exists()).toBe(true);
      expect(calendar.find('.cal-title').text()).toBe('2026年11月');
      expect(calendar.findAll('.cal-cell.has-edition .cal-word').map((w) => w.text())).toEqual([
        'pragmatic',
        'serendipity',
      ]);
      // Bottom centered A1-C2 jewel-dot legend is shown without clutter buttons
      expect(calendar.findAll('.cal-jewel-dot')).toHaveLength(6);
      expect(calendar.text()).not.toContain('漫游');
      expect(calendar.text()).not.toContain('回到最新');
      expect(calendar.text()).not.toContain('日历归档快照');

      const todayCell = calendar.find('.cal-cell.is-today');
      expect(todayCell.classes()).toContain('is-selected');
      expect(todayCell.find('.cal-word').text()).toBe('serendipity');

      const pragmaticBtn = calendar
        .findAll('.cal-cell.has-edition button')
        .find((b) => b.text().includes('pragmatic'))!;
      await pragmaticBtn.trigger('click');
      await flushPromises();
      // Background Today view remains untouched on serendipity; right card shows pragmatic details
      expect(wrapper.find('main .headword').text()).toBe('serendipity');
      expect(window.location.search).toBe('');
      expect(calendar.find('.cal-cell.is-selected .cal-word').text()).toBe('pragmatic');
      expect(calendar.find('.tearoff-word').text()).toBe('pragmatic');
      expect(calendar.find('.tearoff-ipa-row').exists()).toBe(true);
      expect(wrapper.find('.edition-today-pill').exists()).toBe(false);

      // Clicking dates in the calendar never triggers /api/v1/daily?date=...
      expect(fetchedUrls().filter((u) => u.startsWith('/api/v1/daily.json?'))).toHaveLength(0);

      // Clicking "查看详情" closes the calendar and switches to Explore exact lookup
      await calendar.find('.tearoff-open-btn').trigger('click');
      await flushPromises();
      expect(wrapper.find('.cal-modal-backdrop').exists()).toBe(false);
      expect(window.location.search).toBe('?view=explore&word=pragmatic');
      expect(wrapper.find('main .headword').text()).toBe('pragmatic');
      wrapper.unmount();
    });

    it('moves to the month of a deep-linked date when opened and walks between stored months', async () => {
      window.history.replaceState(null, '', '/?date=2026-10-20');
      const wrapper = mount(App);
      await flushPromises();

      await wrapper.find('#top-calendar-btn').trigger('click');
      await flushPromises();

      expect(fetchedUrls()).toContain('/api/v1/daily/calendar.json?month=2026-10');
      expect(wrapper.find('.cal-title').text()).toBe('2026年10月');
      expect(wrapper.find('.cal-cell.is-selected .cal-word').text()).toBe('nostalgia');
      const [prev, , next] = wrapper.findAll('.cal-nav button');
      expect(prev!.attributes('disabled')).toBeDefined();
      await next!.trigger('click');
      await flushPromises();
      expect(wrapper.find('.cal-title').text()).toBe('2026年11月');
      expect(next!.attributes('disabled')).toBeDefined();
      wrapper.unmount();
    });

    it('focuses calendar heading on open and restores focus to #top-calendar-btn on Escape', async () => {
      const wrapper = mount(App, {attachTo: document.body});
      await flushPromises();
      const trigger = wrapper.find('#top-calendar-btn');
      await trigger.trigger('click');
      await flushPromises();
      expect(document.activeElement?.id).toBe('edition-calendar-heading');

      window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', cancelable: true}));
      await flushPromises();
      expect(wrapper.find('.cal-modal-backdrop').exists()).toBe(false);
      expect(document.activeElement).toBe(trigger.element);
      wrapper.unmount();
    });

    it('keeps the word card usable when the calendar request fails', async () => {
      overrideFetch((url) =>
        url.startsWith('/api/v1/daily/calendar.json') ? jsonResponse({detail: 'calendar offline'}, 503) : undefined,
      );
      const wrapper = mount(App);
      await flushPromises();
      expect(wrapper.find('.headword').text()).toBe('serendipity');

      await wrapper.find('#top-calendar-btn').trigger('click');
      await flushPromises();
      expect(wrapper.find('.edition-calendar [role="alert"]').text()).toContain('calendar offline');
      expect(wrapper.find('main .alert-banner').exists()).toBe(false);
      wrapper.unmount();
    });

    it('does not abort or duplicate /api/v1/daily/calendar when /api/v1/meta resolves after opening the modal', async () => {
      let resolveMeta!: (resp: Response) => void;
      let resolveCalendar!: (resp: Response) => void;
      const calendarSignals: Array<AbortSignal | null | undefined> = [];
      overrideFetch((url, init) => {
        if (url.startsWith('/api/v1/meta.json')) {
          return new Promise<Response>((resolve) => {
            resolveMeta = resolve;
          });
        }
        if (url.startsWith('/api/v1/daily.json') && !url.startsWith('/api/v1/daily/')) {
          return new Promise<Response>(() => {});
        }
        if (url.startsWith('/api/v1/daily/calendar.json')) {
          calendarSignals.push(init?.signal);
          return new Promise<Response>((resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
            resolveCalendar = resolve;
          });
        }
        return undefined;
      });

      const wrapper = mount(App);
      await wrapper.find('#top-calendar-btn').trigger('click');
      await flushPromises();

      expect(fetchedUrls().filter((u) => u.startsWith('/api/v1/daily/calendar.json'))).toEqual([
        '/api/v1/daily/calendar.json',
      ]);
      expect(calendarSignals).toHaveLength(1);
      expect(calendarSignals[0]?.aborted).toBe(false);

      resolveMeta(jsonResponse(MOCK_META));
      await flushPromises();
      expect(calendarSignals[0]?.aborted).toBe(false);

      resolveCalendar(jsonResponse({data: MOCK_CALENDAR_MONTHS['2026-11'], meta: MOCK_DAILY.meta}));
      await flushPromises();
      expect(wrapper.find('.edition-calendar .cal-title').text()).toBe('2026年11月');
      wrapper.unmount();
    });
  });

  describe('Today edition navigation and midnight rollover', () => {
    it('shows a fallback notice on history gaps and clears stale cards on failed date selection with retry', async () => {
      let fail28 = true;
      overrideFetch((url) => {
        if (url.includes('date=2026-10-01')) {
          return jsonResponse({
            data: {...MOCK_DAILY.data, date: '2026-09-28'},
            meta: {...MOCK_DAILY.meta, fallback_from_date: '2026-10-01'},
          });
        }
        if (url.includes('date=2026-11-28') && fail28) {
          fail28 = false;
          return new Response('upstream down', {status: 502});
        }
        return undefined;
      });
      window.history.replaceState(null, '', '/?date=2026-10-01');
      const wGap = mount(App);
      await flushPromises();
      expect(wGap.find('.notice-banner').text()).toContain('2026-10-01');
      expect(wGap.find('.notice-banner').text()).toContain('2026-09-28');
      wGap.unmount();

      window.history.replaceState(null, '', '/?date=2026-11-28');
      const wrapper = mount(App);
      await flushPromises();

      expect(wrapper.find('.alert-banner').text()).toContain('加载失败 (HTTP 502)');
      expect(wrapper.find('.headword').exists()).toBe(false);
      expect(window.location.search).toBe('?date=2026-11-28');

      await wrapper.find('.alert-retry').trigger('click');
      await flushPromises();
      expect(wrapper.find('.headword').text()).toBe('pragmatic');
      expect(wrapper.find('.alert-banner').exists()).toBe(false);
      wrapper.unmount();
    });

    it('retries the requested deep-link date when the first load failed before the server date was known', async () => {
      let down = true;
      overrideFetch((url) => (down && !url.startsWith('/api/v1/words') ? new Response('down', {status: 503}) : undefined));
      window.history.replaceState(null, '', '/?date=2026-11-28');
      const wrapper = mount(App);
      await flushPromises();
      expect(wrapper.find('.alert-banner').exists()).toBe(true);

      down = false;
      await wrapper.find('.alert-retry').trigger('click');
      await flushPromises();
      expect(fetchedUrls()).toContain('/api/v1/daily.json?date=2026-11-28');
      expect(wrapper.find('.headword').text()).toBe('pragmatic');
      expect(window.location.search).toBe('?date=2026-11-28');
      wrapper.unmount();
    });

    it('keeps a reader on a history date across midnight while advancing the server clock and revalidating history', async () => {
      let todayCalls = 0;
      let historyCalls = 0;
      overrideFetch((url) => {
        if (url.startsWith('/api/v1/daily/history.json')) {
          historyCalls += 1;
          return undefined;
        }
        if (url.includes('date=2026-11-28')) {
          return jsonResponse({
            data: {
              ...MOCK_DAILY.data,
              date: '2026-11-28',
              word: {...MOCK_DAILY.data.word, id: 102, word: 'pragmatic'},
            },
            meta: {...MOCK_DAILY.meta, next_rollover_in_sec: 50_000},
          });
        }
        if (url === '/api/v1/daily.json') {
          todayCalls += 1;
          return todayCalls === 1
            ? jsonResponse({...MOCK_DAILY, meta: {...MOCK_DAILY.meta, next_rollover_in_sec: 2}})
            : jsonResponse({
              data: {...MOCK_DAILY.data, date: '2026-11-30'},
              meta: {...MOCK_DAILY.meta, server_date: '2026-11-30', next_rollover_in_sec: 86400},
            });
        }
        return undefined;
      });
      window.history.replaceState(null, '', '/?date=2026-11-28');
      const wrapper = mount(App);
      await flushPromises();
      expect(wrapper.find('.headword').text()).toBe('pragmatic');
      expect(historyCalls).toBe(1);
      expect(todayCalls).toBe(1);
      expect(vi.mocked(fetch).mock.calls.find(([u]) => String(u) === '/api/v1/daily.json')?.[1]?.cache).toBe('no-cache');

      await vi.advanceTimersByTimeAsync(2500);
      await flushPromises();
      expect(todayCalls).toBe(2);
      expect(historyCalls).toBe(2);
      const historyCallsList = vi.mocked(fetch).mock.calls.filter(([u]) => String(u).startsWith('/api/v1/daily/history'));
      expect(historyCallsList[1]![1]?.cache).toBe('no-cache');
      expect(wrapper.find('.headword').text()).toBe('pragmatic');
      expect(window.location.search).toBe('?date=2026-11-28');
      wrapper.unmount();
    });

    it('keeps a historical date across midnight while another view is active and retries failed clock refresh on visibilitychange', async () => {
      let todayCalls = 0;
      overrideFetch((url) => {
        if (url === '/api/v1/daily.json') {
          todayCalls += 1;
          return todayCalls === 1
            ? jsonResponse({...MOCK_DAILY, meta: {...MOCK_DAILY.meta, next_rollover_in_sec: 2}})
            : jsonResponse({
              data: {...MOCK_DAILY.data, date: '2026-11-30', word: {...MOCK_DAILY.data.word, word: 'ephemeral'}},
              meta: {...MOCK_DAILY.meta, server_date: '2026-11-30', next_rollover_in_sec: 86400},
            });
        }
        return undefined;
      });
      window.history.replaceState(null, '', '/?date=2026-11-28');
      const wrapper = mount(App);
      await settle();
      expect(wrapper.find('.headword').text()).toBe('pragmatic');

      await switchView(wrapper, '统计');
      expect(window.location.search).toBe('?view=stats');

      await vi.advanceTimersByTimeAsync(2500);
      await flushPromises();
      expect(window.location.search).toBe('?view=stats');
      const historyCalls = vi.mocked(fetch).mock.calls.filter(([u]) => String(u).startsWith('/api/v1/daily/history'));
      expect(historyCalls).toHaveLength(2);
      expect(historyCalls[1]![1]?.cache).toBe('no-cache');

      await switchView(wrapper, '今日');
      expect(window.location.search).toBe('?date=2026-11-28');
      expect(wrapper.find('.headword').text()).toBe('pragmatic');
      wrapper.unmount();
    });

    it('retries the card on visibilitychange after both the deep-link clock and back-to-today request fail', async () => {
      const visibilitySpy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      let todayCalls = 0;
      overrideFetch((url) => {
        if (url === '/api/v1/daily.json' && ++todayCalls <= 2) {
          return jsonResponse({detail: 'Temporary outage'}, 503);
        }
        return undefined;
      });
      window.history.replaceState(null, '', '/?date=2026-11-28');
      const wrapper = mount(App);
      try {
        await flushPromises();
        expect(wrapper.get('.headword').text()).toBe('pragmatic');
        window.history.pushState(null, '', '/');
        window.dispatchEvent(new PopStateEvent('popstate'));
        await flushPromises();
        expect(wrapper.get('.alert-banner').text()).toContain('Temporary outage');
        expect(wrapper.find('.headword').exists()).toBe(false);
        document.dispatchEvent(new Event('visibilitychange'));
        await flushPromises();
        expect(todayCalls).toBe(3);
        expect(wrapper.find('.alert-banner').exists()).toBe(false);
        expect(wrapper.get('.headword').text()).toBe('serendipity');
        expect(window.location.search).toBe('');
      } finally {
        wrapper.unmount();
        visibilitySpy.mockRestore();
      }
    });

    it('uses the live today fetch path on popstate back to root and aborts superseded historical fetches', async () => {
      let resolveSlowDaily: ((resp: Response) => void) | null = null;
      let slowSignal: AbortSignal | null | undefined;
      let defer28 = false;
      overrideFetch((url, init) => {
        if (url.includes('date=2026-11-28') && defer28) {
          slowSignal = init?.signal;
          return new Promise<Response>((resolve) => {
            resolveSlowDaily = resolve;
          });
        }
        return undefined;
      });
      window.history.replaceState(null, '', '/?date=2026-11-28');
      const wrapper = mount(App);
      await flushPromises();
      expect(wrapper.find('.headword').text()).toBe('pragmatic');

      vi.mocked(fetch).mockClear();
      window.history.pushState(null, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate'));
      await flushPromises();
      expect(window.location.search).toBe('');
      expect(wrapper.find('.headword').text()).toBe('serendipity');
      const calDailyCalls = vi.mocked(fetch).mock.calls.filter(
        ([u]) => String(u) === '/api/v1/daily.json' || String(u).startsWith('/api/v1/daily.json?'),
      );
      expect(calDailyCalls).toHaveLength(1);
      expect(String(calDailyCalls[0]![0])).toBe('/api/v1/daily.json');
      expect(calDailyCalls[0]![1]?.cache).toBe('no-cache');

      // Now defer 2026-11-28 via popstate and abort it by navigating back to today
      defer28 = true;
      window.history.pushState(null, '', '/?date=2026-11-28');
      window.dispatchEvent(new PopStateEvent('popstate'));
      expect(slowSignal?.aborted).toBe(false);

      window.history.pushState(null, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate'));
      expect(slowSignal?.aborted).toBe(true);
      await flushPromises();
      (resolveSlowDaily as unknown as (resp: Response) => void)(
        jsonResponse({
          data: {...MOCK_DAILY.data, date: '2026-11-28', word: {...MOCK_DAILY.data.word, word: 'pragmatic'}},
          meta: MOCK_DAILY.meta,
        }),
      );
      await flushPromises();
      expect(wrapper.find('.headword').text()).toBe('serendipity');
      wrapper.unmount();
    });

    it('strips ?date= on non-Today views, keeps in-memory selected date across view switches and pending loads, and normalizes cold load/popstate', async () => {
      window.history.replaceState(null, '', '/?view=stats&date=2026-11-28&range=30d&ref=nav#top');
      const wStats = mount(App);
      await settle();
      expect(window.location.search).toBe('?view=stats&range=30d&ref=nav');
      expect(window.location.hash).toBe('#top');
      await switchView(wStats, '今日');
      expect(window.location.search).toBe('?ref=nav');
      expect(window.location.hash).toBe('#top');
      expect(wStats.find('.headword').text()).toBe('serendipity');
      wStats.unmount();

      window.history.replaceState(null, '', '/stats?date=2026-11-28&range=30d&ref=nav#top');
      const wStatsPath = mount(App);
      await settle();
      expect(window.location.pathname).toBe('/');
      expect(window.location.search).toBe('?view=stats&range=30d&ref=nav');
      expect(window.location.hash).toBe('#top');
      wStatsPath.unmount();

      window.history.replaceState(null, '', '/?view=docs&date=2026-11-28&ref=nav#ep-daily');
      const wDocs = mount(App);
      await settle();
      expect(window.location.search).toBe('?view=docs&ref=nav');
      expect(window.location.hash).toBe('#ep-daily');
      wDocs.unmount();

      let resolvePending28: ((resp: Response) => void) | null = null;
      let pending28Signal: AbortSignal | null | undefined;
      let defer28 = true;
      overrideFetch((url, init) => {
        if (url.includes('date=2026-11-28') && defer28) {
          pending28Signal = init?.signal;
          return new Promise<Response>((resolve) => {
            resolvePending28 = resolve;
          });
        }
        return undefined;
      });

      window.history.replaceState(null, '', '/?ref=nav&date=2026-11-28#top');
      const wrapper = mount(App);
      await flushPromises();
      expect(window.location.search).toBe('?ref=nav&date=2026-11-28');

      await switchView(wrapper, '统计');
      expect(window.location.search).toBe('?ref=nav&view=stats');
      expect(pending28Signal?.aborted).toBe(false);

      const daily28CountBefore = fetchedUrls().filter((u) => u.includes('date=2026-11-28')).length;
      await switchView(wrapper, '今日');
      expect(window.location.search).toBe('?ref=nav&date=2026-11-28');
      expect(fetchedUrls().filter((u) => u.includes('date=2026-11-28'))).toHaveLength(daily28CountBefore);

      await switchView(wrapper, '统计');
      (resolvePending28 as unknown as (resp: Response) => void)(
        jsonResponse({
          data: {...MOCK_DAILY.data, date: '2026-11-28', word: {...MOCK_DAILY.data.word, id: 102, word: 'pragmatic'}},
          meta: MOCK_DAILY.meta,
        }),
      );
      await flushPromises();
      expect(window.location.search).toBe('?ref=nav&view=stats');

      defer28 = false;
      await switchView(wrapper, '今日');
      expect(window.location.search).toBe('?ref=nav&date=2026-11-28');
      expect(wrapper.find('.headword').text()).toBe('pragmatic');
      wrapper.unmount();
    });

    it('strips invalid or future ?date= params on load while keeping other params and the hash', async () => {
      window.history.replaceState(null, '', '/?lang=zh&date=2026-02-30#top');
      const wrapper1 = mount(App);
      await flushPromises();
      expect(wrapper1.find('.headword').text()).toBe('serendipity');
      expect(window.location.search).toBe('?lang=zh');
      expect(window.location.hash).toBe('#top');
      wrapper1.unmount();

      overrideFetch((url) =>
        url.includes('date=2099-01-01')
          ? new Response(
            JSON.stringify({title: 'Future Date Forbidden', status: 400, detail: 'requested date exceeds server local date'}),
            {status: 400, headers: {'content-type': 'application/problem+json'}},
          )
          : undefined,
      );
      window.history.replaceState(null, '', '/?keep=1&date=2099-01-01#section');
      const wrapper2 = mount(App);
      await flushPromises();
      expect(wrapper2.find('.headword').text()).toBe('serendipity');
      expect(wrapper2.find('.alert-banner').exists()).toBe(false);
      expect(window.location.search).toBe('?keep=1');
      expect(window.location.hash).toBe('#section');
      wrapper2.unmount();
    });

    it('reloads once on cross-midnight visibilitychange, deduplicates in-flight ticks, and removes listeners on unmount', async () => {
      let dailyFetchCount = 0;
      let historyFetchCount = 0;
      const visibilitySpy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      overrideFetch((url) => {
        if (url.startsWith('/api/v1/daily/history.json')) {
          historyFetchCount += 1;
          return undefined;
        }
        if (url !== '/api/v1/daily.json') {
          return undefined;
        }
        dailyFetchCount += 1;
        if (dailyFetchCount === 1) {
          return jsonResponse({...MOCK_DAILY, meta: {...MOCK_DAILY.meta, next_rollover_in_sec: 60}});
        }
        if (dailyFetchCount === 2) {
          return new Response(JSON.stringify({detail: 'Temporary outage'}), {
            status: 503,
            headers: {'content-type': 'application/problem+json'},
          });
        }
        return jsonResponse({
          ...MOCK_DAILY,
          data: {...MOCK_DAILY.data, word: {...MOCK_DAILY.data.word, word: 'ephemeral'}},
          meta: {...MOCK_DAILY.meta, next_rollover_in_sec: 86400},
        });
      });

      const wrapper = mount(App);
      await flushPromises();
      expect(dailyFetchCount).toBe(1);
      expect(historyFetchCount).toBe(1);

      vi.setSystemTime(Date.now() + 90_000);
      document.dispatchEvent(new Event('visibilitychange'));
      await flushPromises();
      expect(dailyFetchCount).toBe(2);
      expect(wrapper.find('.alert-banner').text()).toContain('Temporary outage');
      expect(wrapper.find('.headword').text()).toBe('serendipity');

      // Interval ticks do not hammer retry while rolloverRefreshPending waits for visibilitychange
      vi.advanceTimersByTime(5000);
      await flushPromises();
      expect(dailyFetchCount).toBe(2);

      document.dispatchEvent(new Event('visibilitychange'));
      await flushPromises();
      expect(dailyFetchCount).toBe(3);
      expect(wrapper.find('.headword').text()).toBe('ephemeral');

      wrapper.unmount();
      vi.advanceTimersByTime(100_000);
      document.dispatchEvent(new Event('visibilitychange'));
      await flushPromises();
      expect(dailyFetchCount).toBe(3);
      visibilitySpy.mockRestore();
    });

    it('shows the localized past-edition date and Back to today action with history, focus, and live announcement', async () => {
      // Today's edition renders no past-edition notice.
      const wToday = mount(App);
      await flushPromises();
      expect(wToday.find('.notice-banner').exists()).toBe(false);
      expect(wToday.find('.today-return-btn').exists()).toBe(false);
      wToday.unmount();

      window.history.replaceState(null, '', '/?date=2026-11-28');
      const pushSpy = vi.spyOn(window.history, 'pushState');
      const wrapper = mount(App, {attachTo: document.body});
      try {
        await flushPromises();
        expect(wrapper.find('.headword').text()).toBe('pragmatic');
        expect(wrapper.findAll('.notice-banner')).toHaveLength(1);
        expect(wrapper.find('.notice-banner').text()).toContain('2026年11月28日');
        expect(wrapper.find('.today-return-btn').text()).toBe('回到今天');

        // Switching language updates the formatted date and action label in place.
        await wrapper.find('.locale-toggle-btn').trigger('click');
        await flushPromises();
        expect(wrapper.find('.notice-banner').text()).toContain('November 28, 2026');
        expect(wrapper.find('.today-return-btn').text()).toBe('Back to today');

        const returnBtn = wrapper.find('.today-return-btn');
        (returnBtn.element as HTMLButtonElement).focus();
        expect(document.activeElement).toBe(returnBtn.element);

        pushSpy.mockClear();
        await returnBtn.trigger('click');
        await flushPromises();

        expect(pushSpy).toHaveBeenCalledWith(null, '', '/');
        expect(window.location.search).toBe('');
        expect(wrapper.find('.headword').text()).toBe('serendipity');
        expect(wrapper.find('.notice-banner').exists()).toBe(false);
        expect(wrapper.find('.today-return-btn').exists()).toBe(false);
        // Focus moves from the removed button to the page heading rather than body.
        expect(document.activeElement).not.toBe(document.body);
        expect(document.activeElement?.tagName).toBe('H1');
        expect(wrapper.find('.today-live-region').text()).toContain('serendipity');

        // Browser Back returns to the past edition without flashing today's date while loading.
        let resolveBack!: (resp: Response) => void;
        overrideFetch((url) =>
          url.includes('date=2026-11-28')
            ? new Promise<Response>((resolve) => {
              resolveBack = resolve;
            })
            : undefined,
        );
        window.history.replaceState(null, '', '/?date=2026-11-28');
        window.dispatchEvent(new PopStateEvent('popstate'));
        await flushPromises();
        expect(wrapper.find('.notice-banner').exists()).toBe(false);
        resolveBack(
          jsonResponse({
            data: {
              ...MOCK_DAILY.data,
              date: '2026-11-28',
              word: {...MOCK_DAILY.data.word, id: 102, word: 'pragmatic'},
            },
            meta: MOCK_DAILY.meta,
          }),
        );
        await flushPromises();
        expect(wrapper.find('.headword').text()).toBe('pragmatic');
        expect(wrapper.find('.notice-banner').text()).toContain('November 28, 2026');

        // Browser Forward returns to today without the notice.
        overrideFetch(() => undefined);
        window.history.replaceState(null, '', '/');
        window.dispatchEvent(new PopStateEvent('popstate'));
        await flushPromises();
        expect(wrapper.find('.headword').text()).toBe('serendipity');
        expect(wrapper.find('.notice-banner').exists()).toBe(false);
      } finally {
        pushSpy.mockRestore();
        wrapper.unmount();
      }
    });

    it('keeps a single notice with a way back on fallback and failed past editions', async () => {
      window.history.replaceState(null, '', '/?date=2026-10-01');
      const wGap = mount(App);
      await flushPromises();
      expect(wGap.findAll('.notice-banner')).toHaveLength(1);
      expect(wGap.find('.notice-banner').text()).toContain('2026-10-01');
      expect(wGap.find('.notice-banner').text()).toContain('2026-09-28');
      expect(wGap.find('.today-return-btn').exists()).toBe(true);

      await wGap.find('.today-return-btn').trigger('click');
      await flushPromises();
      expect(window.location.search).toBe('');
      expect(wGap.find('.headword').text()).toBe('serendipity');
      expect(wGap.find('.notice-banner').exists()).toBe(false);
      wGap.unmount();

      // Today itself falling back shows the fallback notice without a Back to today button.
      overrideFetch((url) =>
        url === '/api/v1/daily.json'
          ? jsonResponse({
            data: {...MOCK_DAILY.data, date: '2026-11-28'},
            meta: {...MOCK_DAILY.meta, fallback_from_date: '2026-11-29'},
          })
          : undefined,
      );
      window.history.replaceState(null, '', '/');
      const wTodayGap = mount(App);
      await flushPromises();
      expect(wTodayGap.findAll('.notice-banner')).toHaveLength(1);
      expect(wTodayGap.find('.today-return-btn').exists()).toBe(false);
      wTodayGap.unmount();

      // Failed past edition (including before server date is known) offers both Retry and Back to today in one alert.
      let down = true;
      overrideFetch((url) => {
        if (url.includes('date=2026-11-28') || (down && url !== '/api/v1/daily.json')) {
          return new Response('down', {status: 503});
        }
        return undefined;
      });
      window.history.replaceState(null, '', '/?date=2026-11-28');
      const wErr = mount(App, {attachTo: document.body});
      try {
        await flushPromises();
        expect(wErr.findAll('.alert-banner')).toHaveLength(1);
        expect(wErr.find('.notice-banner').exists()).toBe(false);
        expect(wErr.find('.alert-banner .alert-retry').exists()).toBe(true);
        const errReturnBtn = wErr.find('.alert-banner .today-return-btn');
        expect(errReturnBtn.exists()).toBe(true);

        down = false;
        (errReturnBtn.element as HTMLButtonElement).focus();
        await errReturnBtn.trigger('click');
        await flushPromises();
        expect(window.location.search).toBe('');
        expect(wErr.find('.alert-banner').exists()).toBe(false);
        expect(wErr.find('.headword').text()).toBe('serendipity');
        expect(document.activeElement?.tagName).toBe('H1');
      } finally {
        wErr.unmount();
      }
    });

    it('returns to today when clicking the site name from any view while Today nav keeps the selected date', async () => {
      window.history.replaceState(null, '', '/?date=2026-11-28');
      const wrapper = mount(App);
      try {
        await settle();
        expect(wrapper.find('.headword').text()).toBe('pragmatic');

        // Leaving Today and returning via the Today nav button keeps the selected past date.
        await switchView(wrapper, '词库');
        await switchView(wrapper, '今日');
        expect(window.location.search).toBe('?date=2026-11-28');
        expect(wrapper.find('.headword').text()).toBe('pragmatic');

        // Clicking the site name on Today goes back to today with a history entry.
        const pushSpy = vi.spyOn(window.history, 'pushState');
        await wrapper.find('.brand-mark').trigger('click');
        await flushPromises();
        expect(pushSpy).toHaveBeenCalledWith(null, '', '/');
        expect(window.location.search).toBe('');
        expect(wrapper.find('.headword').text()).toBe('serendipity');
        expect(wrapper.find('.notice-banner').exists()).toBe(false);
        pushSpy.mockRestore();

        // Selecting a past date again, moving to another view, then clicking the site name resets to today.
        window.history.replaceState(null, '', '/?date=2026-11-28');
        window.dispatchEvent(new PopStateEvent('popstate'));
        await flushPromises();
        expect(wrapper.find('.headword').text()).toBe('pragmatic');

        for (const tabLabel of ['词库', '测验', '统计', '文档'] as const) {
          await switchView(wrapper, tabLabel);
          expect(window.location.search).not.toContain('date=');

          await wrapper.find('.brand-mark').trigger('click');
          await flushPromises();
          expect(window.location.search).toBe('');
          expect(wrapper.find('.headword').text()).toBe('serendipity');
          expect(wrapper.find('.notice-banner').exists()).toBe(false);

          // Re-select past edition before testing the next view.
          window.history.replaceState(null, '', '/?date=2026-11-28');
          window.dispatchEvent(new PopStateEvent('popstate'));
          await flushPromises();
          expect(wrapper.find('.headword').text()).toBe('pragmatic');
        }
      } finally {
        wrapper.unmount();
      }
    });

    it('clears the past-edition card into the loading skeleton while returning to today via Back to today or site name and ignores duplicate presses', async () => {
      let deferToday = false;
      let todayRequests = 0;
      let resolveToday: ((resp: Response) => void) | null = null;
      overrideFetch((url) => {
        if (url === '/api/v1/daily.json' && deferToday) {
          todayRequests += 1;
          return new Promise<Response>((resolve) => {
            resolveToday = resolve;
          });
        }
        return undefined;
      });

      window.history.replaceState(null, '', '/?date=2026-11-28');
      const wrapper = mount(App);
      try {
        await settle();
        for (const trigger of ['return-btn', 'brand'] as const) {
          if (window.location.search !== '?date=2026-11-28') {
            window.history.replaceState(null, '', '/?date=2026-11-28');
            window.dispatchEvent(new PopStateEvent('popstate'));
            await flushPromises();
          }
          expect(wrapper.find('.headword').text()).toBe('pragmatic');
          expect(wrapper.find('.notice-banner').exists()).toBe(true);

          deferToday = true;
          todayRequests = 0;
          resolveToday = null;
          if (trigger === 'return-btn') {
            await wrapper.find('.today-return-btn').trigger('click');
          } else {
            await wrapper.find('.brand-mark').trigger('click');
          }
          await flushPromises();

          // Old past card is cleared into the usual loading state; reader cannot start it twice.
          expect(window.location.search).toBe('');
          expect(wrapper.find('.notice-banner').exists()).toBe(false);
          expect(wrapper.find('.today-return-btn').exists()).toBe(false);
          expect(wrapper.find('.headword').exists()).toBe(false);
          expect(wrapper.find('.skeleton-word').exists()).toBe(true);
          expect(todayRequests).toBe(1);

          await wrapper.find('.brand-mark').trigger('click');
          await flushPromises();
          expect(todayRequests).toBe(1);

          deferToday = false;
          resolveToday!(jsonResponse(MOCK_DAILY));
          resolveToday = null;
          await flushPromises();
          expect(wrapper.find('.headword').text()).toBe('serendipity');
          expect(wrapper.find('.skeleton-word').exists()).toBe(false);
        }
      } finally {
        wrapper.unmount();
      }
    });

    it('clears the past-edition card into the loading skeleton when browser Back returns from a past date to today', async () => {
      let deferToday = false;
      let todayRequests = 0;
      let resolveToday: ((resp: Response) => void) | null = null;
      overrideFetch((url) => {
        if (url === '/api/v1/daily.json' && deferToday) {
          todayRequests += 1;
          return new Promise<Response>((resolve) => {
            resolveToday = resolve;
          });
        }
        return undefined;
      });

      window.history.replaceState(null, '', '/');
      const wrapper = mount(App);
      try {
        await settle();
        expect(wrapper.find('.headword').text()).toBe('serendipity');

        // Navigate to a past edition, then simulate browser Back to today while /api/v1/daily is slow.
        window.history.pushState(null, '', '/?date=2026-11-28');
        window.dispatchEvent(new PopStateEvent('popstate'));
        await settle();
        expect(wrapper.find('.headword').text()).toBe('pragmatic');
        expect(wrapper.find('.notice-banner').exists()).toBe(true);

        deferToday = true;
        todayRequests = 0;
        resolveToday = null;
        window.history.replaceState(null, '', '/');
        window.dispatchEvent(new PopStateEvent('popstate'));
        await flushPromises();

        expect(window.location.search).toBe('');
        expect(wrapper.find('.notice-banner').exists()).toBe(false);
        expect(wrapper.find('.headword').exists()).toBe(false);
        expect(wrapper.find('.skeleton-word').exists()).toBe(true);
        expect(todayRequests).toBe(1);

        // Pressing the site brand while Back-to-today is in flight must not fire a second request.
        await wrapper.find('.brand-mark').trigger('click');
        await flushPromises();
        expect(todayRequests).toBe(1);

        deferToday = false;
        resolveToday!(jsonResponse(MOCK_DAILY));
        resolveToday = null;
        await flushPromises();
        expect(wrapper.find('.headword').text()).toBe('serendipity');
        expect(wrapper.find('.skeleton-word').exists()).toBe(false);
        expect(wrapper.find('.today-live-region').text()).toContain('serendipity');
      } finally {
        wrapper.unmount();
      }
    });

    it('uses server date across midnight so readers following today never see the past-edition notice during rollover', async () => {
      let resolveRolloverDaily!: (resp: Response) => void;
      let dailyCalls = 0;
      let historyCalls = 0;
      overrideFetch((url) => {
        if (url.startsWith('/api/v1/daily/history.json')) {
          historyCalls += 1;
          return jsonResponse({
            data: [{...MOCK_DAILY.data, date: historyCalls === 1 ? '2026-11-29' : '2026-11-30'}],
            meta: {
              ...MOCK_DAILY.meta,
              server_date: historyCalls === 1 ? '2026-11-29' : '2026-11-30',
            },
          });
        }
        if (url === '/api/v1/daily.json') {
          dailyCalls += 1;
          if (dailyCalls === 1) {
            return jsonResponse({...MOCK_DAILY, meta: {...MOCK_DAILY.meta, next_rollover_in_sec: 2}});
          }
          return new Promise<Response>((resolve) => {
            resolveRolloverDaily = resolve;
          });
        }
        return undefined;
      });

      const wrapper = mount(App);
      await flushPromises();
      expect(wrapper.find('.headword').text()).toBe('serendipity');
      expect(wrapper.find('.notice-banner').exists()).toBe(false);

      // Midnight fires: history already advances server_date to 2026-11-30 while /api/v1/daily is still pending.
      await vi.advanceTimersByTimeAsync(2500);
      await flushPromises();
      expect(historyCalls).toBe(2);
      expect(wrapper.find('.notice-banner').exists()).toBe(false);
      expect(wrapper.find('.today-return-btn').exists()).toBe(false);

      // Even if the rollover daily request fails (keeping the old card), no past-edition return button appears.
      resolveRolloverDaily(jsonResponse({detail: 'Rollover outage'}, 503));
      await flushPromises();
      expect(wrapper.find('.alert-banner').exists()).toBe(true);
      expect(wrapper.find('.alert-banner .today-return-btn').exists()).toBe(false);
      expect(wrapper.find('.notice-banner').exists()).toBe(false);
      wrapper.unmount();

      // Conversely, a cached dated edition whose stale meta matches its date becomes a past edition once the live clock advances server_date.
      overrideFetch((url) => {
        if (url.includes('date=2026-11-29')) {
          return jsonResponse({
            data: {...MOCK_DAILY.data, date: '2026-11-29'},
            meta: {...MOCK_DAILY.meta, server_date: '2026-11-29'},
          });
        }
        if (url === '/api/v1/daily.json') {
          return jsonResponse({
            data: {...MOCK_DAILY.data, date: '2026-11-30'},
            meta: {...MOCK_DAILY.meta, server_date: '2026-11-30', next_rollover_in_sec: 86400},
          });
        }
        if (url.startsWith('/api/v1/meta.json')) {
          return jsonResponse({
            ...MOCK_META,
            data: {...MOCK_META.data, server_date: '2026-11-29'},
          });
        }
        return undefined;
      });
      window.history.replaceState(null, '', '/?date=2026-11-29');
      const wCached = mount(App);
      await flushPromises();
      expect(wCached.find('.notice-banner').text()).toContain('2026年11月29日');
      expect(wCached.find('.today-return-btn').exists()).toBe(true);
      wCached.unmount();
    });

    it('isolates Top-Nav glider during Explore Lookup/Flashcards toggles, flips 3D flashcards in place, and syncs QueueToggleButton to Quiz badge', async () => {
      const wrapper = mount(App);
      await flushPromises();

      // QueueToggleButton adds active word to practice queue and updates Top-Nav Quiz badge
      const queueBtn = wrapper.find('.btn-queue-morph');
      expect(queueBtn.text()).toBe('待练');
      expect(wrapper.find('.nav-badge-count').exists()).toBe(false);

      await queueBtn.trigger('click');
      await flushPromises();
      expect(queueBtn.text()).toBe('已待练');
      expect(wrapper.find('.nav-badge-count').text()).toBe('1');
      // Manually queued entry has 0 misses and no miss dates.
      const queuedStorage = JSON.parse(
        window.localStorage.getItem('ode-quiz-wrongbook') || 'null',
      )?.data?.entries;
      const queuedWord = Object.keys(queuedStorage)[0]!;
      expect(queuedStorage[queuedWord].wrongCount).toBe(0);
      expect(queuedStorage[queuedWord].firstWrongAt).toBeUndefined();

      await queueBtn.trigger('click');
      await flushPromises();
      expect(queueBtn.text()).toBe('待练');
      expect(wrapper.find('.nav-badge-count').exists()).toBe(false);
      // Never-answered entry was deleted outright.
      const afterUnqueue = JSON.parse(
        window.localStorage.getItem('ode-quiz-wrongbook') || 'null',
      )?.data?.entries;
      expect(afterUnqueue[queuedWord]).toBeUndefined();

      // If the word has real quiz history, clicking Queued pauses it (preserves history, drops badge) and clicking again restores it with history intact.
      const sharedStore = (await import('./composables/quiz_storage')).useQuizStorage();
      sharedStore.recordWrong({
        word: queuedWord,
        id: 1,
        datasetVersion: 42,
        diff: 3,
        senses: [{pos: 'n', zh: '释义'}],
      });
      sharedStore.recordCorrect(queuedWord);
      await flushPromises();
      expect(queueBtn.text()).toBe('已待练');
      expect(wrapper.find('.nav-badge-count').text()).toBe('1');

      await queueBtn.trigger('click');
      await flushPromises();
      expect(queueBtn.text()).toBe('待练');
      expect(wrapper.find('.nav-badge-count').exists()).toBe(false);
      expect(sharedStore.wrongBook.value.entries[queuedWord]?.paused).toBe(true);
      expect(sharedStore.wrongBook.value.entries[queuedWord]?.wrongCount).toBe(1);
      expect(sharedStore.wrongBook.value.entries[queuedWord]?.correctStreak).toBe(1);

      await queueBtn.trigger('click');
      await flushPromises();
      expect(queueBtn.text()).toBe('已待练');
      expect(wrapper.find('.nav-badge-count').text()).toBe('1');
      expect(sharedStore.wrongBook.value.entries[queuedWord]?.paused).toBeUndefined();
      expect(sharedStore.wrongBook.value.entries[queuedWord]?.wrongCount).toBe(1);
      expect(sharedStore.wrongBook.value.entries[queuedWord]?.correctStreak).toBe(1);
      // Clean up so subsequent assertions start cleanly.
      sharedStore.deleteWrongWord(queuedWord);
      await flushPromises();

      // Switch to Explore view and verify Top-Nav glider stays strictly isolated when toggling Lookup <-> Flashcards
      await switchView(wrapper, '词库');
      await flushPromises();
      const topGlider = wrapper.find('#desktop-primary-nav .fx-glider');
      const topTransformBefore = topGlider.attributes('style');

      const flashModeBtn = wrapper.findAll('.explore-mode-seg .seg-btn')[1]!;
      await flashModeBtn.trigger('click');
      await flushPromises();
      expect(topGlider.attributes('style')).toBe(topTransformBefore);

      // True two-sided 3D Flashcard flips in-place via card surface and semantic flip button
      const flashBody = wrapper.find('.flashcard-3d-body');
      expect(flashBody.exists()).toBe(true);
      expect(flashBody.classes()).not.toContain('is-flipped');

      await flashBody.trigger('click');
      expect(flashBody.classes()).toContain('is-flipped');

      await wrapper.find('.flashcard-face-back .flashcard-hint-pill').trigger('click');
      expect(flashBody.classes()).not.toContain('is-flipped');

      wrapper.unmount();
    });
  });

  describe('Explore search and lookup', () => {
    it('releases the lookup button when an in-flight lookup is superseded, and clearing does not resurrect it', async () => {
      const pending: Array<{resolve: (resp: Response) => void; signal?: AbortSignal | null}> = [];
      overrideFetch((url, init) => {
        if (url.startsWith('/api/v1/dictionary/slow')) {
          return new Promise<Response>((resolve) => {
            pending.push({resolve, signal: init?.signal});
          });
        }
        return undefined;
      });
      const wrapper = mount(App);
      await flushPromises();
      await switchView(wrapper, '词库');
      const submitBtn = () => wrapper.find('.search-form button[type="submit"]');
      const slowWord = () =>
        jsonResponse({data: {...MOCK_DAILY.data.word, id: 999, word: 'slow'}, meta: MOCK_DAILY.meta});

      await wrapper.find('.search-input').setValue('slow');
      await wrapper.find('.search-form').trigger('submit');
      await flushPromises();
      expect(submitBtn().attributes('aria-busy')).toBe('true');
      expect(submitBtn().attributes('disabled')).toBeUndefined();

      await findButton(wrapper, '换一词').trigger('click');
      await flushPromises();
      expect(submitBtn().attributes('aria-busy')).toBe('false');
      expect(submitBtn().text()).toBe('查询');
      expect(pending[0]!.signal?.aborted).toBe(true);
      pending[0]!.resolve(slowWord());
      await flushPromises();
      expect(wrapper.find('.headword').text()).not.toBe('slow');

      await wrapper.find('.search-input').setValue('slow');
      await wrapper.find('.search-form').trigger('submit');
      await flushPromises();
      await wrapper.find('.search-clear-btn').trigger('click');
      await flushPromises();
      expect(submitBtn().attributes('aria-busy')).toBe('false');
      pending[1]!.resolve(slowWord());
      await flushPromises();
      expect(wrapper.find('.headword').text()).not.toBe('slow');
      expect(wrapper.find('.notice-banner-inline').exists()).toBe(false);
      wrapper.unmount();
    });

    it('lets a corrected query be submitted while an earlier lookup is still running', async () => {
      const pending: Array<{resolve: (resp: Response) => void; signal?: AbortSignal | null}> = [];
      overrideFetch((url, init) => {
        if (url.startsWith('/api/v1/dictionary/slow')) {
          return new Promise<Response>((resolve) => {
            pending.push({resolve, signal: init?.signal});
          });
        }
        if (url.startsWith('/api/v1/dictionary/sloth')) {
          return jsonResponse({data: {...MOCK_DAILY.data.word, id: 998, word: 'sloth'}, meta: MOCK_DAILY.meta});
        }
        return undefined;
      });
      const wrapper = mount(App);
      await flushPromises();
      await switchView(wrapper, '词库');
      const input = wrapper.find('.search-input');

      await input.setValue('slow');
      await wrapper.find('.search-form').trigger('submit');
      await flushPromises();
      // Editing the query abandons the lookup it no longer matches.
      await input.setValue('sloth');
      await input.trigger('input');
      expect(pending[0]!.signal?.aborted).toBe(true);
      await wrapper.find('.search-form').trigger('submit');
      await flushPromises();
      expect(wrapper.find('.headword').text()).toBe('sloth');

      pending[0]!.resolve(jsonResponse({data: {...MOCK_DAILY.data.word, id: 999, word: 'slow'}, meta: MOCK_DAILY.meta}));
      await flushPromises();
      expect(wrapper.find('.headword').text()).toBe('sloth');
      wrapper.unmount();
    });

    it('drops pending and in-flight suggestion searches on submit and when leaving the view', async () => {
      const suggestSignals: Array<AbortSignal | null | undefined> = [];
      overrideFetch((url, init) => {
        if (url.startsWith('/api/v1/dictionary?')) {
          suggestSignals.push(init?.signal);
          return new Promise<Response>(() => {});
        }
        return undefined;
      });
      const wrapper = mount(App);
      await flushPromises();
      await switchView(wrapper, '词库');
      const input = wrapper.find('.search-input');

      // Submitting inside the debounce window cancels the pending suggestion search.
      await input.setValue('ser');
      await wrapper.find('.search-form').trigger('submit');
      vi.advanceTimersByTime(250);
      await flushPromises();
      expect(suggestSignals).toHaveLength(0);
      expect(wrapper.find('.search-suggestions').exists()).toBe(false);

      // A slow request shows the "searching" row, and leaving the view aborts it.
      await input.setValue('sere');
      vi.advanceTimersByTime(250);
      await flushPromises();
      expect(suggestSignals).toHaveLength(1);
      expect(wrapper.find('.search-suggestion-status').text()).toBe('查询中…');
      await switchView(wrapper, '今日');
      expect(suggestSignals[0]?.aborted).toBe(true);
      wrapper.unmount();
    });

    it('exposes the highlighted suggestion via aria-activedescendant and selects it with Enter', async () => {
      const wrapper = mount(App);
      await flushPromises();
      await switchView(wrapper, '词库');
      const input = wrapper.find('.search-input');
      await input.setValue('ser');
      vi.advanceTimersByTime(250);
      await flushPromises();

      expect(input.attributes('aria-expanded')).toBe('true');
      expect(input.attributes('aria-activedescendant')).toBeUndefined();
      await input.trigger('keydown', {key: 'ArrowDown'});
      expect(input.attributes('aria-activedescendant')).toBe('explore-suggestion-0');
      expect(wrapper.find('#explore-suggestion-0').attributes('aria-selected')).toBe('true');
      expect(wrapper.find('#explore-suggestion-0').attributes('tabindex')).toBe('-1');

      await input.trigger('keydown', {key: 'Enter'});
      await flushPromises();
      expect(wrapper.find('.search-suggestions').exists()).toBe(false);
      expect(input.attributes('aria-activedescendant')).toBeUndefined();
      expect(wrapper.find('.headword').text()).toBe('serendipity');
      wrapper.unmount();
    });

    it('invalidates a highlighted suggestion when the query changes so Enter looks up the typed word', async () => {
      overrideFetch((url) => {
        if (url === '/api/v1/dictionary/seriously.json') {
          return jsonResponse({
            data: {...MOCK_DAILY.data.word, id: 910, word: 'seriously'},
            meta: MOCK_DAILY.meta,
          });
        }
        if (url === '/api/v1/dictionary/apple.json') {
          return jsonResponse({
            data: {...MOCK_DAILY.data.word, id: 911, word: 'apple'},
            meta: MOCK_DAILY.meta,
          });
        }
        return undefined;
      });
      const wrapper = mount(App);
      await flushPromises();
      await switchView(wrapper, '词库');
      const input = wrapper.find('.search-input');

      // Highlight "serendipity" for "ser", then append to "seriously" and submit before debounce settles.
      await input.setValue('ser');
      vi.advanceTimersByTime(250);
      await flushPromises();
      await input.trigger('keydown', {key: 'ArrowDown'});
      expect(input.attributes('aria-activedescendant')).toBe('explore-suggestion-0');

      await input.setValue('seriously');
      expect(input.attributes('aria-activedescendant')).toBeUndefined();
      const enterAppend = new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true});
      input.element.dispatchEvent(enterAppend);
      expect(enterAppend.defaultPrevented).toBe(false);
      await wrapper.find('.search-form').trigger('submit');
      await flushPromises();
      expect(wrapper.find('.headword').text()).toBe('seriously');
      expect(window.location.search).toBe('?view=explore&word=seriously');

      // Repeat with direct replacement (paste) from "ser" to "apple".
      await input.setValue('ser');
      vi.advanceTimersByTime(250);
      await flushPromises();
      await input.trigger('keydown', {key: 'ArrowDown'});
      expect(input.attributes('aria-activedescendant')).toBe('explore-suggestion-0');

      await input.setValue('apple');
      expect(input.attributes('aria-activedescendant')).toBeUndefined();
      const enterPaste = new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true});
      input.element.dispatchEvent(enterPaste);
      expect(enterPaste.defaultPrevented).toBe(false);
      await wrapper.find('.search-form').trigger('submit');
      await flushPromises();
      expect(wrapper.find('.headword').text()).toBe('apple');
      expect(window.location.search).toBe('?view=explore&word=apple');
      wrapper.unmount();
    });

    it('keeps dismissed suggestions closed on late responses, closes on focusout and Escape while loading, wraps first ArrowUp to the last entry, ignores IME composition keys, and keeps click/touch selection working', async () => {
      const suggestionWords = [
        {...MOCK_DAILY.data.word, id: 920, word: 'serendipity'},
        {...MOCK_DAILY.data.word, id: 921, word: 'serene'},
        {...MOCK_DAILY.data.word, id: 922, word: 'serious'},
      ];
      let resolveSlowSuggest: ((resp: Response) => void) | null = null;
      let holdNextSuggest = true;
      overrideFetch((url) => {
        if (url.startsWith('/api/v1/dictionary?')) {
          if (holdNextSuggest) {
            holdNextSuggest = false;
            return new Promise<Response>((resolve) => {
              resolveSlowSuggest = resolve;
            });
          }
          return jsonResponse({data: suggestionWords, meta: {count: suggestionWords.length}});
        }
        if (url === '/api/v1/dictionary/serious.json') {
          return jsonResponse({data: suggestionWords[2], meta: MOCK_DAILY.meta});
        }
        if (url === '/api/v1/dictionary/serene.json') {
          return jsonResponse({data: suggestionWords[1], meta: MOCK_DAILY.meta});
        }
        return undefined;
      });

      const wrapper = mount(App, {attachTo: document.body});
      await flushPromises();
      await switchView(wrapper, '词库');
      const input = wrapper.find('.search-input');

      // 1. Escape closes the loading popover, and the late response must not reopen it.
      await input.setValue('ser');
      vi.advanceTimersByTime(250);
      await flushPromises();
      expect(wrapper.find('.search-suggestion-status').exists()).toBe(true);

      const escWhileLoading = new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true});
      input.element.dispatchEvent(escWhileLoading);
      await flushPromises();
      expect(escWhileLoading.defaultPrevented).toBe(true);
      expect(wrapper.find('.search-suggestions').exists()).toBe(false);

      resolveSlowSuggest!(jsonResponse({data: suggestionWords, meta: {count: suggestionWords.length}}));
      await flushPromises();
      expect(wrapper.find('.search-suggestions').exists()).toBe(false);

      // 2. Re-focusing shows matching suggestions; first ArrowUp selects the last entry (index 2).
      await input.trigger('focus');
      await flushPromises();
      expect(wrapper.findAll('.search-suggestion-row')).toHaveLength(3);
      await input.trigger('keydown', {key: 'ArrowUp'});
      expect(input.attributes('aria-activedescendant')).toBe('explore-suggestion-2');

      // 3. IME composition keys (isComposing / keyCode 229 / compositionstart) must not act on the list.
      for (const key of ['ArrowDown', 'ArrowUp', 'Escape', 'Enter']) {
        const ev = new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true});
        Object.defineProperty(ev, 'isComposing', {value: true});
        input.element.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(false);
      }
      expect(wrapper.find('.search-suggestions').exists()).toBe(true);
      expect(input.attributes('aria-activedescendant')).toBe('explore-suggestion-2');

      const ime229Enter = new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true});
      Object.defineProperty(ime229Enter, 'keyCode', {value: 229});
      input.element.dispatchEvent(ime229Enter);
      expect(ime229Enter.defaultPrevented).toBe(false);
      expect(wrapper.find('.search-suggestions').exists()).toBe(true);

      // 4. Moving focus outside the field (e.g. Tab to submit button) closes the list.
      const submitBtn = wrapper.find('.search-form button[type="submit"]').element as HTMLButtonElement;
      await input.trigger('focusout', {relatedTarget: submitBtn});
      await flushPromises();
      expect(wrapper.find('.search-suggestions').exists()).toBe(false);

      // 5. Touch/pointer selection (focusout to a suggestion row followed by click) still selects the entry.
      await input.trigger('focus');
      await flushPromises();
      const secondRow = wrapper.findAll('.search-suggestion-row')[1]!;
      await input.trigger('focusout', {relatedTarget: secondRow.element});
      await flushPromises();
      expect(wrapper.find('.search-suggestions').exists()).toBe(true);
      await secondRow.trigger('click');
      await flushPromises();
      expect(wrapper.find('.headword').text()).toBe('serene');
      expect(wrapper.find('.search-suggestions').exists()).toBe(false);

      wrapper.unmount();
    });

    it('shows a retry action when the Explore quote fails and retries automatically on return to Explore', async () => {
      let blockQuote = true;
      let quoteCalls = 0;
      overrideFetch((url) => {
        if (url.startsWith('/api/v1/quotes/random')) {
          quoteCalls += 1;
          if (blockQuote) {
            return Promise.reject(new TypeError('network down'));
          }
          return jsonResponse({data: [MOCK_DAILY.data.quote], meta: MOCK_DAILY.meta});
        }
        return undefined;
      });

      const wrapper = mount(App);
      await flushPromises();
      await switchView(wrapper, '词库');
      await flushPromises();

      // Failed first load renders a compact retry card in the companion slot.
      expect(quoteCalls).toBe(1);
      expect(wrapper.find('.spread-companion .bookplate').exists()).toBe(true);
      expect(wrapper.find('.spread-companion .quote-en').exists()).toBe(false);
      expect(wrapper.find('.spread-companion .quote-refresh-btn').text()).toContain('重试');

      // Leaving Explore and returning retries the missing quote automatically.
      blockQuote = false;
      await switchView(wrapper, '今日');
      await flushPromises();
      await switchView(wrapper, '词库');
      await flushPromises();

      expect(quoteCalls).toBe(2);
      expect(wrapper.find('.spread-companion .quote-en').text()).toContain('Fortune favors the prepared mind.');
      expect(wrapper.find('.spread-companion .quote-refresh-btn').exists()).toBe(true);
      wrapper.unmount();

      // Clicking the inline retry action directly also recovers the quote.
      window.history.replaceState(null, '', '/');
      blockQuote = true;
      quoteCalls = 0;
      const wRetry = mount(App);
      await flushPromises();
      await switchView(wRetry, '词库');
      await flushPromises();
      expect(wRetry.find('.spread-companion .quote-refresh-btn').exists()).toBe(true);

      blockQuote = false;
      await wRetry.find('.spread-companion .quote-refresh-btn').trigger('click');
      await flushPromises();
      expect(quoteCalls).toBe(2);
      expect(wRetry.find('.spread-companion .quote-en').text()).toContain('Fortune favors the prepared mind.');
      wRetry.unmount();
    });

    it('guards fuzzy suggestions at 64 trimmed Unicode code points while preserving exact submit', async () => {
      const suggestQueries: string[] = [];
      overrideFetch((url) => {
        if (url.startsWith('/api/v1/dictionary?')) {
          const parsedUrl = new URL(url, 'http://localhost');
          suggestQueries.push(parsedUrl.searchParams.get('q') ?? '');
          return jsonResponse({data: [MOCK_DAILY.data.word], meta: {count: 1}});
        }
        return undefined;
      });

      const query64 = `ser${'😀'.repeat(61)}`;
      const query65 = `ser${'😀'.repeat(62)}`;
      expect(Array.from(query64)).toHaveLength(64);
      expect(query64.length).toBe(125);
      expect(Array.from(query65)).toHaveLength(65);

      const wrapper = mount(App);
      await flushPromises();
      await switchView(wrapper, '词库');
      const input = wrapper.find('.search-input');

      // 64 trimmed Unicode code points (with astral chars & outer spaces) fires fuzzy search.
      await input.setValue(`  ${query64}  `);
      vi.advanceTimersByTime(250);
      await flushPromises();
      expect(suggestQueries).toEqual([query64]);
      expect(wrapper.find('.search-suggestions').exists()).toBe(true);

      // 65 trimmed Unicode code points suppresses fuzzy search and closes prior suggestions.
      await input.setValue(`  ${query65}  `);
      vi.advanceTimersByTime(250);
      await flushPromises();
      expect(suggestQueries).toEqual([query64]);
      expect(wrapper.find('.search-suggestions').exists()).toBe(false);

      // Re-focusing does not reopen suggestions while over the 64-code-point limit.
      await input.trigger('focus');
      await flushPromises();
      expect(wrapper.find('.search-suggestions').exists()).toBe(false);

      // Exact word lookup on submit still works when suggestions are suppressed.
      await wrapper.find('.search-form').trigger('submit');
      await flushPromises();
      expect(fetchedUrls()).toContain(`/api/v1/dictionary/${encodeURIComponent(query65)}.json`);
      expect(wrapper.find('.headword').text()).toBe(query65);
      expect(suggestQueries).toEqual([query64]);

      // Exceeding 64 code points during the debounce window cancels the pending fuzzy search.
      await input.setValue(query64);
      vi.advanceTimersByTime(100);
      await input.setValue(query65);
      vi.advanceTimersByTime(250);
      await flushPromises();
      expect(suggestQueries).toEqual([query64]);

      wrapper.unmount();
    });

    it('passes the IPA variant filter to exact lookups', async () => {
      const wrapper = mount(App);
      await flushPromises();
      await switchView(wrapper, '词库');
      await wrapper.find('.filter-toggle-btn').trigger('click');
      await wrapper.find('#filter-ipa').setValue('us');
      await flushPromises();

      await wrapper.find('.search-input').setValue('Polish');
      await wrapper.find('.search-form').trigger('submit');
      await flushPromises();
      expect(fetchedUrls()).toContain('/api/v1/dictionary/Polish.json?ipa_variant=us');
      wrapper.unmount();
    });

    it('shows an empty filter result once as a status and disables Next; failures get a retry card', async () => {
      let failRandom = false;
      overrideFetch((url) => {
        if (url.startsWith('/api/v1/words/random') && url.includes('cefr=C2')) {
          return jsonResponse({data: [], meta: MOCK_RANDOM_WORDS.meta});
        }
        if (url.startsWith('/api/v1/words/random') && failRandom) {
          return new Response('boom', {status: 500});
        }
        return undefined;
      });
      const wrapper = mount(App);
      await flushPromises();
      await switchView(wrapper, '词库');

      await wrapper.find('.cefr-pill[data-cefr="C2"]').trigger('click');
      await flushPromises();
      expect(wrapper.find('.alert-banner').exists()).toBe(false);
      expect(wrapper.findAll('.empty-state-text')).toHaveLength(1);
      expect(wrapper.find('.empty-state-card').attributes('role')).toBe('status');
      expect(findButton(wrapper, '换一词').attributes('disabled')).toBeDefined();

      const randomCalls = fetchedUrls().filter((u) => u.startsWith('/api/v1/words/random')).length;
      window.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', cancelable: true}));
      await flushPromises();
      expect(fetchedUrls().filter((u) => u.startsWith('/api/v1/words/random'))).toHaveLength(randomCalls);

      failRandom = true;
      await wrapper.find('.cefr-pill[data-cefr="B1"]').trigger('click');
      await flushPromises();
      expect(wrapper.find('.alert-banner').exists()).toBe(false);
      expect(wrapper.find('.empty-state-card').attributes('role')).toBe('alert');
      expect(wrapper.find('.empty-state-text').text()).toBe('加载随机词卡失败 (HTTP 500)');

      failRandom = false;
      await findButton(wrapper, '重试').trigger('click');
      await flushPromises();
      expect(wrapper.find('.headword').text()).toBe('resilience');

      // A failed filter change followed by "Next" on a filter that matches nothing
      // ends in the empty state, not an error.
      failRandom = true;
      await wrapper.find('.cefr-pill[data-cefr="C2"]').trigger('click');
      await flushPromises();
      expect(wrapper.find('.empty-state-card').attributes('role')).toBe('status');
      await wrapper.find('.cefr-pill[data-cefr="B1"]').trigger('click');
      await flushPromises();
      expect(wrapper.find('.empty-state-card').attributes('role')).toBe('alert');
      failRandom = false;
      overrideFetch((url) =>
        url.startsWith('/api/v1/words/random') ? jsonResponse({data: [], meta: MOCK_RANDOM_WORDS.meta}) : undefined,
      );
      await findButton(wrapper, '换一词').trigger('click');
      await flushPromises();
      expect(wrapper.find('.empty-state-card').attributes('role')).toBe('status');
      expect(findButton(wrapper, '换一词').attributes('disabled')).toBeDefined();
      wrapper.unmount();
    });

    it('re-renders lookup and load errors in the new language after switching locale', async () => {
      overrideFetch((url) =>
        url === '/api/v1/daily.json' ? new Response('down', {status: 503}) : undefined,
      );
      const wrapper = mount(App);
      await flushPromises();
      expect(wrapper.find('.alert-banner').text()).toContain('加载失败 (HTTP 503)');

      await switchView(wrapper, '词库');
      await wrapper.find('.search-input').setValue('unknownword');
      await wrapper.find('.search-form').trigger('submit');
      await flushPromises();
      expect(wrapper.find('.notice-banner-inline').text()).toContain('未找到 “unknownword”');

      await wrapper.find('.locale-toggle-btn').trigger('click');
      await flushPromises();
      expect(wrapper.find('.notice-banner-inline').text()).toContain('Word “unknownword” not found');

      await wrapper.findAll('.primary-nav .nav-link')[0]!.trigger('click');
      await settle();
      expect(wrapper.find('.alert-banner').text()).toContain('Failed to load (HTTP 503)');

      wrapper.unmount();
    });
  });

  describe('views and focus', () => {
    it('renders a ?view= deep link directly without mounting Today first', async () => {
      window.history.replaceState(null, '', '/?view=explore');
      const wrapper = mount(App);
      expect(wrapper.find('.edition-bar').exists()).toBe(false);
      expect(wrapper.find('.explorer-toolbar').exists()).toBe(true);
      expect(wrapper.find('h1').text()).toBe('Open Daily English · 词库');
      await flushPromises();
      wrapper.unmount();
    });

    it('focuses the search box when "/" switches views through the real out-in transition', async () => {
      const wrapper = mount(App, {attachTo: document.body, global: {stubs: {transition: false}}});
      await flushPromises();
      window.dispatchEvent(new KeyboardEvent('keydown', {key: '/', cancelable: true}));
      await flushPromises();
      await vi.advanceTimersByTimeAsync(200);
      await flushPromises();
      expect(window.location.search).toBe('?view=explore');
      expect(document.activeElement).toBe(wrapper.find('.search-input').element);
      wrapper.unmount();
    });

    it('applies a stored theme on startup and survives localStorage access errors', async () => {
      window.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
      expect(initThemePreference()).toBe('dark');
      const wrapper1 = mount(App);
      await flushPromises();
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
      expect(wrapper1.find('.theme-toggle-btn').attributes('aria-label')).toContain('浅色');
      wrapper1.unmount();

      document.documentElement.removeAttribute('data-theme');
      const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new DOMException('Blocked', 'SecurityError');
      });
      const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('Blocked', 'SecurityError');
      });
      try {
        expect(initThemePreference()).toBe('system');
        const wrapper2 = mount(App);
        await flushPromises();
        await wrapper2.find('.theme-toggle-btn').trigger('click');
        expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
        wrapper2.unmount();
      } finally {
        getSpy.mockRestore();
        setSpy.mockRestore();
      }
    });
  });

  describe('stats view integration', () => {
    it('lists all 5 views in order and does not fetch /api/v1/stats on initial Today render', async () => {
      const wrapper = mount(App);
      await settle();

      const navLabels = wrapper.findAll('.primary-nav .nav-link').map((btn) => btn.text().trim());
      expect(navLabels).toEqual(['今日', '词库', '测验', '统计', '文档']);
      expect(fetchedUrls().some((u) => u.startsWith('/api/v1/stats'))).toBe(false);

      await switchView(wrapper, '统计');
      expect(window.location.search).toBe('?view=stats');
      expect(fetchedUrls()).toContain('/api/v1/stats.json?range=7d');
      expect(wrapper.find('.stats-stage').exists()).toBe(true);

      // Changing the range in StatsView updates the URL via replaceState.
      await wrapper.find('button.stats-range-pill[data-range="30d"]').trigger('click');
      await settle();
      expect(window.location.search).toBe('?view=stats&range=30d');
      expect(fetchedUrls()).toContain('/api/v1/stats.json?range=30d');

      // Leaving stats drops `range` from the URL.
      await switchView(wrapper, '文档');
      expect(window.location.search).toBe('?view=docs');
      wrapper.unmount();
    });

    it('supports ?view=stats, ?view=stats&range=30d, invalid range fallback, /stats normalization, and drops range on exit', async () => {
      // 1. ?view=stats deep link keeps default 7d without writing range=7d into URL.
      window.history.replaceState(null, '', '/?view=stats');
      const wDefault = mount(App);
      await settle();
      expect(fetchedUrls()).toContain('/api/v1/stats.json?range=7d');
      expect(window.location.search).toBe('?view=stats');
      wDefault.unmount();

      // 2. ?view=stats&range=30d fetches 30d and keeps URL intact; leaving stats drops range.
      vi.mocked(fetch).mockClear();
      clearStatsCache();
      window.history.replaceState(null, '', '/?view=stats&range=30d');
      const w30 = mount(App);
      await settle();
      expect(fetchedUrls()).toContain('/api/v1/stats.json?range=30d');
      expect(window.location.search).toBe('?view=stats&range=30d');
      expect(w30.find('.stats-kpi-value').text()).toBe('42,000');

      await switchView(w30, '今日');
      expect(window.location.search).toBe('');
      w30.unmount();

      // 3. Invalid range falls back to 7d and drops range from URL.
      vi.mocked(fetch).mockClear();
      clearStatsCache();
      window.history.replaceState(null, '', '/?view=stats&range=bogus');
      const wInvalid = mount(App);
      await settle();
      expect(fetchedUrls()).toContain('/api/v1/stats.json?range=7d');
      expect(window.location.search).toBe('?view=stats');
      wInvalid.unmount();

      // 4. /stats pathname normalizes to /?view=stats (and keeps valid range).
      vi.mocked(fetch).mockClear();
      clearStatsCache();
      window.history.replaceState(null, '', '/stats?range=30d');
      const wPath = mount(App);
      await settle();
      expect(window.location.pathname).toBe('/');
      expect(window.location.search).toBe('?view=stats&range=30d');
      expect(fetchedUrls()).toContain('/api/v1/stats.json?range=30d');
      wPath.unmount();

      vi.mocked(fetch).mockClear();
      clearStatsCache();
      window.history.replaceState(null, '', '/stats');
      const wBarePath = mount(App);
      await settle();
      expect(window.location.pathname).toBe('/');
      expect(window.location.search).toBe('?view=stats');
      wBarePath.unmount();
    });

    it('routes hot word and explore-filter events from StatsView to Explore', async () => {
      window.history.replaceState(null, '', '/?view=stats&range=30d');
      const wrapper = mount(App);
      await settle();

      // 1. Hot word link -> has deep-link href, lets Ctrl/Cmd/middle clicks fall through,
      // and plain primary click switches to Explore, drops range, fetches /api/v1/dictionary/<word>.json, and skips /words/random.
      vi.mocked(fetch).mockClear();
      const hotWordLink = wrapper
        .find('#stats-popular')
        .findAll('a.ranked-row-btn')
        .find((a) => a.text().includes('serendipity'));
      expect(hotWordLink).toBeDefined();
      expect(hotWordLink!.attributes('href')).toBe('/?view=explore&word=serendipity');

      const ctrlEv = new MouseEvent('click', {bubbles: true, cancelable: true, button: 0, ctrlKey: true});
      hotWordLink!.element.dispatchEvent(ctrlEv);
      await settle();
      expect(ctrlEv.defaultPrevented).toBe(false);
      expect(window.location.search).toBe('?view=stats&range=30d');

      const plainEv = new MouseEvent('click', {bubbles: true, cancelable: true, button: 0});
      hotWordLink!.element.dispatchEvent(plainEv);
      await settle();
      expect(plainEv.defaultPrevented).toBe(true);
      expect(window.location.search).toBe('?view=explore&word=serendipity');
      expect(fetchedUrls()).toContain('/api/v1/dictionary/serendipity.json');
      expect(fetchedUrls().some((u) => u.startsWith('/api/v1/words/random'))).toBe(false);
      expect(wrapper.find('.headword').text()).toBe('serendipity');

      // 2. CEFR segment click -> switches to Explore, drops range and word, clears stale search box, and requests random words with cefr=B1.
      expect((wrapper.find('.search-input').element as HTMLInputElement).value).toBe('serendipity');
      await switchView(wrapper, '统计');
      vi.mocked(fetch).mockClear();
      const cefrBtn = wrapper
        .find('#stats-corpus')
        .findAll('button.segbar-segment')
        .find((b) => b.attributes('data-tone') === 'cefr-b1');
      expect(cefrBtn).toBeDefined();
      await cefrBtn!.trigger('click');
      await settle();
      const exploreParams = new URLSearchParams(window.location.search);
      expect(exploreParams.get('view')).toBe('explore');
      expect(exploreParams.get('range')).toBeNull();
      expect(exploreParams.get('word')).toBeNull();
      expect((wrapper.find('.search-input').element as HTMLInputElement).value).toBe('');
      expect(wrapper.find('.search-clear-btn').exists()).toBe(false);
      expect(wrapper.find('.headword').text()).toBe('resilience');
      expect(
        fetchedUrls().some((u) => u.startsWith('/api/v1/words/random') && u.includes('cefr=B1')),
      ).toBe(true);

      wrapper.unmount();
    });

    it('reverts URL range and selector when a stats range switch fails and restores URL on retry', async () => {
      let fail30d = true;
      overrideFetch((url) => {
        if (url === '/api/v1/stats.json?range=30d' && fail30d) {
          fail30d = false;
          return new Response(JSON.stringify({detail: 'upstream busy'}), {
            status: 503,
            headers: DEFAULT_HEADERS,
          });
        }
        return undefined;
      });
      window.history.replaceState(null, '', '/?view=stats');
      const wrapper = mount(App);
      await settle();

      await wrapper.find('button.stats-range-pill[data-range="30d"]').trigger('click');
      await settle();

      // Failed switch reverts URL range, selector, and keeps 7d labels/data.
      expect(window.location.search).toBe('?view=stats');
      expect(wrapper.find('button.stats-range-pill[data-range="7d"]').attributes('aria-pressed')).toBe('true');
      expect(wrapper.find('.stats-kpi-range-tag').text()).toBe('近 7 天');
      expect(wrapper.find('.alert-banner').text()).toContain('近 30 天');

      // Retry recovers 30d and updates URL.
      await wrapper.find('.alert-banner .alert-retry').trigger('click');
      await settle();
      expect(window.location.search).toBe('?view=stats&range=30d');
      expect(wrapper.find('button.stats-range-pill[data-range="30d"]').attributes('aria-pressed')).toBe('true');
      expect(wrapper.find('.stats-kpi-range-tag').text()).toBe('近 30 天');
      expect(wrapper.find('.stats-kpi-value').text()).toBe('42,000');

      wrapper.unmount();
    });
  });

  describe('browser history and per-view data loading', () => {
    it('uses pushState for view switches/cross-view jumps and replaceState for in-view syncs, and restores state on popstate', async () => {
      const pushSpy = vi.spyOn(window.history, 'pushState');
      const replaceSpy = vi.spyOn(window.history, 'replaceState');
      try {
        window.history.replaceState(null, '', '/');
        pushSpy.mockClear();
        replaceSpy.mockClear();

        const wrapper = mount(App);
        await settle();

        // 1. Date preview click inside Top-Dock Calendar does not mutate history or Today;
        //    clicking "查看详情" uses pushState to jump to Explore word lookup.
        await wrapper.find('#top-calendar-btn').trigger('click');
        await flushPromises();
        const pragmaticBtn = wrapper
          .findAll('.cal-cell.has-edition button')
          .find((b) => b.text().includes('pragmatic'))!;
        await pragmaticBtn.trigger('click');
        await flushPromises();
        expect(window.location.search).toBe('');
        expect(pushSpy).not.toHaveBeenCalled();
        expect(replaceSpy).not.toHaveBeenCalled();

        await wrapper.find('.tearoff-open-btn').trigger('click');
        await settle();
        expect(window.location.search).toBe('?view=explore&word=pragmatic');
        expect(pushSpy).toHaveBeenCalledTimes(1);

        // 2. Top-nav view switch to Stats uses pushState.
        pushSpy.mockClear();
        replaceSpy.mockClear();
        await switchView(wrapper, '统计');
        expect(window.location.search).toBe('?view=stats');
        expect(pushSpy).toHaveBeenCalledTimes(1);

        // 3. Range switch inside Stats uses replaceState (not pushState).
        pushSpy.mockClear();
        replaceSpy.mockClear();
        await wrapper.find('button.stats-range-pill[data-range="30d"]').trigger('click');
        await settle();
        expect(window.location.search).toBe('?view=stats&range=30d');
        expect(pushSpy).not.toHaveBeenCalled();
        expect(replaceSpy).toHaveBeenCalledTimes(1);

        // 4. Cross-view hot-word jump uses pushState.
        pushSpy.mockClear();
        const hotWordLink = wrapper
          .find('#stats-popular')
          .findAll('a.ranked-row-btn')
          .find((a) => a.text().includes('serendipity'))!;
        await hotWordLink.trigger('click');
        await settle();
        expect(window.location.search).toBe('?view=explore&word=serendipity');
        expect(pushSpy).toHaveBeenCalledTimes(1);

        // 5. Browser Back (popstate) restores Stats view and 30d range without pushing new history.
        pushSpy.mockClear();
        window.history.replaceState(null, '', '/?view=stats&range=30d');
        window.dispatchEvent(new PopStateEvent('popstate'));
        await settle();
        expect(pushSpy).not.toHaveBeenCalled();
        expect(wrapper.find('.stats-stage').exists()).toBe(true);
        expect(wrapper.find('button.stats-range-pill[data-range="30d"]').attributes('aria-pressed')).toBe('true');
        expect(wrapper.find('.stats-kpi-value').text()).toBe('42,000');

        // 6. Browser Back to Today (root), then Forward back to Stats 30d.
        pushSpy.mockClear();
        window.history.replaceState(null, '', '/');
        window.dispatchEvent(new PopStateEvent('popstate'));
        await settle();
        expect(wrapper.find('.headword').text()).toBe('serendipity');
        expect(pushSpy).not.toHaveBeenCalled();

        // 8. Invalid range on popstate falls back to 7d and cleans URL via replaceState.
        pushSpy.mockClear();
        replaceSpy.mockClear();
        window.history.replaceState(null, '', '/?view=stats&range=bogus');
        replaceSpy.mockClear();
        window.dispatchEvent(new PopStateEvent('popstate'));
        await settle();
        expect(pushSpy).not.toHaveBeenCalled();
        expect(replaceSpy).toHaveBeenCalled();
        expect(window.location.search).toBe('?view=stats');
        expect(wrapper.find('button.stats-range-pill[data-range="7d"]').attributes('aria-pressed')).toBe('true');

        // 9. Cross-view filter click from Stats pushes Explore.
        pushSpy.mockClear();
        const cefrBtn = wrapper
          .find('#stats-corpus')
          .findAll('button.segbar-segment')
          .find((b) => b.attributes('data-tone') === 'cefr-b1')!;
        await cefrBtn.trigger('click');
        await settle();
        expect(pushSpy).toHaveBeenCalledTimes(1);
        expect(new URLSearchParams(window.location.search).get('view')).toBe('explore');

        wrapper.unmount();

        // 10. Initial /stats normalization uses replaceState, not pushState.
        pushSpy.mockClear();
        replaceSpy.mockClear();
        window.history.replaceState(null, '', '/stats?range=bogus');
        replaceSpy.mockClear();
        const wNorm = mount(App);
        await settle();
        expect(pushSpy).not.toHaveBeenCalled();
        expect(replaceSpy).toHaveBeenCalled();
        expect(window.location.pathname).toBe('/');
        expect(window.location.search).toBe('?view=stats');
        wNorm.unmount();
      } finally {
        pushSpy.mockRestore();
        replaceSpy.mockRestore();
      }
    });

    it('loads each view data lazily on first activation without prefetching other views on stats/docs direct open', async () => {
      // 1. Direct open at /?view=stats: only /api/v1/meta and /api/v1/stats are fetched.
      window.history.replaceState(null, '', '/?view=stats');
      const wStats = mount(App);
      await settle();

      const statsUrls = fetchedUrls();
      expect(statsUrls).toContain('/api/v1/meta.json');
      expect(statsUrls).toContain('/api/v1/stats.json?range=7d');
      expect(statsUrls.some((u) => u.startsWith('/api/v1/daily'))).toBe(false);
      expect(statsUrls.some((u) => u.startsWith('/api/v1/words/random'))).toBe(false);
      expect(statsUrls.some((u) => u.startsWith('/api/v1/quotes/random'))).toBe(false);

      // Switching to Today loads daily + history once, and countdown/rollover still works.
      let dailyCalls = 0;
      overrideFetch((url) => {
        if (url === '/api/v1/daily.json') {
          dailyCalls += 1;
          return jsonResponse({
            ...MOCK_DAILY,
            data: {
              ...MOCK_DAILY.data,
              word: {...MOCK_DAILY.data.word, word: dailyCalls === 1 ? 'serendipity' : 'ephemeral'},
            },
            meta: {...MOCK_DAILY.meta, next_rollover_in_sec: dailyCalls === 1 ? 2 : 86400},
          });
        }
        return undefined;
      });

      await switchView(wStats, '今日');
      expect(fetchedUrls()).toContain('/api/v1/daily.json');
      expect(fetchedUrls()).toContain('/api/v1/daily/history.json?days=5');
      expect(fetchedUrls().some((u) => u.startsWith('/api/v1/words/random'))).toBe(false);
      expect(wStats.find('.headword').text()).toBe('serendipity');

      // Leaving Today and returning does NOT re-fetch daily or history.
      const beforeReturnDaily = fetchedUrls().filter((u) => u === '/api/v1/daily.json').length;
      const beforeReturnHistory = fetchedUrls().filter((u) => u.startsWith('/api/v1/daily/history')).length;
      await switchView(wStats, '文档');
      await switchView(wStats, '今日');
      expect(fetchedUrls().filter((u) => u === '/api/v1/daily.json')).toHaveLength(beforeReturnDaily);
      expect(fetchedUrls().filter((u) => u.startsWith('/api/v1/daily/history'))).toHaveLength(beforeReturnHistory);

      // Midnight rollover works after late switch to Today.
      await vi.advanceTimersByTimeAsync(2500);
      await flushPromises();
      expect(wStats.find('.headword').text()).toBe('ephemeral');

      // Switching to Explore triggers random words + random quote once.
      await switchView(wStats, '词库');
      const randomWordCalls = fetchedUrls().filter((u) => u.startsWith('/api/v1/words/random')).length;
      const randomQuoteCalls = fetchedUrls().filter((u) => u.startsWith('/api/v1/quotes/random')).length;
      expect(randomWordCalls).toBe(1);
      expect(randomQuoteCalls).toBe(1);

      // Leaving Explore and returning does NOT re-fetch random words or quote.
      await switchView(wStats, '统计');
      await switchView(wStats, '词库');
      expect(fetchedUrls().filter((u) => u.startsWith('/api/v1/words/random'))).toHaveLength(1);
      expect(fetchedUrls().filter((u) => u.startsWith('/api/v1/quotes/random'))).toHaveLength(1);
      wStats.unmount();

      // 2. Direct open at /?view=docs: only /api/v1/meta is fetched.
      vi.mocked(fetch).mockClear();
      window.history.replaceState(null, '', '/?view=docs');
      const wDocs = mount(App);
      await settle();
      expect(fetchedUrls()).toEqual(['/api/v1/meta.json']);
      wDocs.unmount();

      // 3. Direct open at /stats: only /api/v1/meta and /api/v1/stats.
      vi.mocked(fetch).mockClear();
      clearStatsCache();
      window.history.replaceState(null, '', '/stats');
      const wStatsPath = mount(App);
      await settle();
      expect(fetchedUrls().some((u) => u.startsWith('/api/v1/daily'))).toBe(false);
      expect(fetchedUrls().some((u) => u.startsWith('/api/v1/words/random'))).toBe(false);
      expect(fetchedUrls().some((u) => u.startsWith('/api/v1/quotes/random'))).toBe(false);
      wStatsPath.unmount();
    });
  });

  describe('async view loading, error recovery, and vite:preloadError', () => {
    const originalLoadStats = asyncViewRuntime.loadStatsView;
    const originalLoadDocs = asyncViewRuntime.loadDocsView;
    let reloadSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      reloadSpy = vi.spyOn(asyncViewRuntime, 'reloadPage').mockImplementation(() => {});
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    function dispatchPreloadError(err = new Error('Failed to fetch dynamically imported module')): Event {
      const ev = new Event('vite:preloadError', {cancelable: true}) as Event & {payload?: Error};
      ev.payload = err;
      window.dispatchEvent(ev);
      return ev;
    }

    /** Mirrors Vite's `handlePreloadError`: dispatches `vite:preloadError` and rethrows unless prevented. */
    function throwVitePreloadError(message: string): never {
      const err = new Error(message);
      const ev = dispatchPreloadError(err);
      expect(ev.defaultPrevented).toBe(false);
      throw err;
    }

    it('renders loading skeletons after the delay without leaking attrs, then mounts the resolved views', async () => {
      let resolveStats!: (mod: unknown) => void;
      let resolveDocs!: (mod: unknown) => void;
      vi.spyOn(asyncViewRuntime, 'loadStatsView').mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveStats = resolve;
          }),
      );
      vi.spyOn(asyncViewRuntime, 'loadDocsView').mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveDocs = resolve;
          }),
      );

      const wrapper = mount(App);
      await settle();

      // Switch to Stats: skeleton is delayed (no flash before 150ms), then renders cleanly.
      const statsNav = wrapper
        .findAll('.primary-nav .nav-link')
        .find((b) => b.text().trim() === '统计')!;
      await statsNav.trigger('click');
      await flushPromises();
      expect(wrapper.find('.stats-skeleton').exists()).toBe(false);

      await vi.advanceTimersByTimeAsync(160);
      await flushPromises();
      const statsSkeleton = wrapper.find('.stats-skeleton');
      expect(statsSkeleton.exists()).toBe(true);
      expect(statsSkeleton.attributes('aria-busy')).toBe('true');
      expect(statsSkeleton.attributes('initial-range')).toBeUndefined();

      resolveStats(await originalLoadStats());
      await settle();
      expect(wrapper.find('.stats-stage').exists()).toBe(true);
      expect(wrapper.find('.stats-kpi-value').text()).toBe('12,840');

      // Switch to Docs: DocsSkeleton renders after delay, then resolves to real DocsView.
      const docsNav = wrapper
        .findAll('.primary-nav .nav-link')
        .find((b) => b.text().trim() === '文档')!;
      await docsNav.trigger('click');
      await flushPromises();
      expect(wrapper.find('.docs-skeleton').exists()).toBe(false);

      await vi.advanceTimersByTimeAsync(160);
      await flushPromises();
      const docsSkeleton = wrapper.find('.docs-skeleton');
      expect(docsSkeleton.exists()).toBe(true);
      expect(docsSkeleton.attributes('aria-busy')).toBe('true');
      expect(docsSkeleton.attributes('aria-label')).toBe('正在加载接口文档');

      resolveDocs(await originalLoadDocs());
      await settle();
      expect(wrapper.find('.docs-layout').exists()).toBe(true);
      expect(wrapper.find('.docs-skeleton').exists()).toBe(false);

      wrapper.unmount();
    });

    it('recovers StatsView and DocsView via Retry re-import, offers Reload, and updates locale live', async () => {
      let statsAttempts = 0;
      const statsSpy = vi.spyOn(asyncViewRuntime, 'loadStatsView').mockImplementation(async () => {
        statsAttempts += 1;
        if (statsAttempts === 1) {
          throw new TypeError('Failed to fetch dynamically imported module');
        }
        return originalLoadStats();
      });

      let docsAttempts = 0;
      const docsSpy = vi.spyOn(asyncViewRuntime, 'loadDocsView').mockImplementation(async () => {
        docsAttempts += 1;
        if (docsAttempts <= 2) {
          throw new TypeError(`Offline attempt ${docsAttempts}`);
        }
        return originalLoadDocs();
      });

      const wrapper = mount(App);
      await settle();

      // Stats chunk fails on attempt 1.
      await switchView(wrapper, '统计');
      expect(statsSpy).toHaveBeenCalledTimes(1);
      expect(reloadSpy).not.toHaveBeenCalled();

      const errorCard = wrapper.find('.async-view-error[role="alert"]');
      expect(errorCard.exists()).toBe(true);
      expect(errorCard.attributes('error')).toBeUndefined();
      expect(errorCard.text()).toContain('统计');
      expect(errorCard.text()).toContain('重试');
      expect(errorCard.text()).toContain('刷新页面');

      // Toggling locale live-updates the error card copy and action buttons.
      await wrapper.find('.locale-toggle-btn').trigger('click');
      await flushPromises();
      expect(wrapper.find('.async-view-error').text()).toContain('Stats');
      expect(wrapper.find('.async-view-error').text()).toContain('Retry');
      expect(wrapper.find('.async-view-error').text()).toContain('Reload page');

      // Reload button calls location.reload wrapper.
      await findButton(wrapper, 'Reload page').trigger('click');
      expect(reloadSpy).toHaveBeenCalledTimes(1);

      // Retry button triggers a fresh re-import and mounts the real StatsView.
      await findButton(wrapper, 'Retry').trigger('click');
      await settle();
      expect(statsSpy).toHaveBeenCalledTimes(2);
      expect(wrapper.find('.async-view-error').exists()).toBe(false);
      expect(wrapper.find('.stats-stage').exists()).toBe(true);
      expect(wrapper.find('.stats-kpi-value').text()).toBe('12,840');

      // Switch back to zh-CN and test multi-retry recovery on DocsView.
      await wrapper.find('.locale-toggle-btn').trigger('click');
      await switchView(wrapper, '文档');
      expect(docsSpy).toHaveBeenCalledTimes(1);
      expect(wrapper.find('.async-view-error[role="alert"]').text()).toContain('文档');

      // First Retry still fails (attempt 2).
      await findButton(wrapper, '重试').trigger('click');
      await settle();
      expect(docsSpy).toHaveBeenCalledTimes(2);
      expect(wrapper.find('.async-view-error[role="alert"]').exists()).toBe(true);

      // Second Retry succeeds (attempt 3) and mounts real DocsView.
      await findButton(wrapper, '重试').trigger('click');
      await settle();
      expect(docsSpy).toHaveBeenCalledTimes(3);
      expect(wrapper.find('.async-view-error').exists()).toBe(false);
      expect(wrapper.find('.docs-layout').exists()).toBe(true);

      wrapper.unmount();
    });

    it('leaves vite:preloadError uncancelled so Vite rejects into AsyncViewError and recovers via Retry or Reload', async () => {
      let attempt = 0;
      const statsSpy = vi.spyOn(asyncViewRuntime, 'loadStatsView').mockImplementation(async () => {
        attempt += 1;
        if (attempt === 1) {
          throwVitePreloadError('Failed to fetch /assets/StatsView-stale.js');
        }
        if (attempt === 2) {
          throwVitePreloadError('Unable to preload CSS for /assets/StatsView-stale.css');
        }
        return originalLoadStats();
      });

      const wrapper = mount(App);
      await settle();

      await switchView(wrapper, '统计');
      expect(statsSpy).toHaveBeenCalledTimes(1);
      expect(reloadSpy).not.toHaveBeenCalled();

      // Renders stale-preload error card without a duplicate top banner.
      expect(wrapper.find('.preload-error-banner').exists()).toBe(false);
      const errorCard = wrapper.find('.async-view-error[role="alert"]');
      expect(errorCard.exists()).toBe(true);
      expect(errorCard.text()).toContain('资源已更新或失效');

      // Reload remains offered and invokes reloadPage when clicked.
      await findButton(wrapper, '刷新页面').trigger('click');
      expect(reloadSpy).toHaveBeenCalledTimes(1);

      // Retry #1 hits a CSS preload rejection: stays on stale-preload error state.
      await findButton(wrapper, '重试').trigger('click');
      await settle();
      expect(statsSpy).toHaveBeenCalledTimes(2);
      expect(wrapper.find('.stats-stage').exists()).toBe(false);
      expect(wrapper.find('.async-view-error[role="alert"]').text()).toContain('资源已更新或失效');

      // Retry #2 succeeds and mounts the real StatsView.
      await findButton(wrapper, '重试').trigger('click');
      await settle();
      expect(statsSpy).toHaveBeenCalledTimes(3);
      expect(wrapper.find('.async-view-error').exists()).toBe(false);
      expect(wrapper.find('.stats-stage').exists()).toBe(true);
      expect(wrapper.find('.stats-kpi-value').text()).toBe('12,840');

      wrapper.unmount();
    });

    it('does not permanently poison async views after navigating away from a failed or in-flight load', async () => {
      let statsAttempts = 0;
      const statsSpy = vi.spyOn(asyncViewRuntime, 'loadStatsView').mockImplementation(async () => {
        statsAttempts += 1;
        if (statsAttempts === 1) {
          throwVitePreloadError('Failed to fetch /assets/StatsView-stale.js');
        }
        return originalLoadStats();
      });

      let docsAttempts = 0;
      let rejectFirstDocs!: (err: Error) => void;
      const docsSpy = vi.spyOn(asyncViewRuntime, 'loadDocsView').mockImplementation(() => {
        docsAttempts += 1;
        if (docsAttempts === 1) {
          return new Promise((resolve, reject) => {
            void resolve;
            rejectFirstDocs = reject;
          });
        }
        return originalLoadDocs();
      });

      const wrapper = mount(App);
      await settle();

      // 1. Navigate away after Stats fails via vite:preloadError, then return.
      await switchView(wrapper, '统计');
      expect(statsSpy).toHaveBeenCalledTimes(1);
      expect(wrapper.find('.async-view-error[role="alert"]').exists()).toBe(true);

      await switchView(wrapper, '今日');
      expect(wrapper.find('.async-view-error').exists()).toBe(false);
      expect(wrapper.find('.preload-error-banner').exists()).toBe(false);
      expect(wrapper.find('.headword').text()).toBe('serendipity');

      // Returning to Stats must re-invoke loader and recover cleanly.
      await switchView(wrapper, '统计');
      expect(statsSpy).toHaveBeenCalledTimes(2);
      expect(wrapper.find('.async-view-error').exists()).toBe(false);
      expect(wrapper.find('.stats-stage').exists()).toBe(true);

      // 2. Navigate away while Docs load is still in flight; reject via vite:preloadError while unmounted; then return.
      const docsNav = wrapper
        .findAll('.primary-nav .nav-link')
        .find((b) => b.text().trim() === '文档')!;
      await docsNav.trigger('click');
      await flushPromises();
      expect(docsSpy).toHaveBeenCalledTimes(1);

      await switchView(wrapper, '今日');
      const docsErr = new Error('Failed to fetch /assets/DocsView-stale.js');
      const ev = dispatchPreloadError(docsErr);
      expect(ev.defaultPrevented).toBe(false);
      rejectFirstDocs(docsErr);
      await settle();
      expect(wrapper.find('.preload-error-banner').exists()).toBe(false);
      expect(wrapper.find('.headword').text()).toBe('serendipity');

      // Returning to Docs must start a fresh attempt (not poisoned by the unmounted failure).
      await switchView(wrapper, '文档');
      expect(docsSpy).toHaveBeenCalledTimes(2);
      expect(wrapper.find('.async-view-error').exists()).toBe(false);
      expect(wrapper.find('.docs-layout').exists()).toBe(true);
      expect(reloadSpy).not.toHaveBeenCalled();

      wrapper.unmount();
    });

    it('offers reload-only banner on standalone vite:preloadError (including already-resolved views) and recovers deep links', async () => {
      // 1. Standalone vite:preloadError while on Today offers Reload without auto-reload.
      const wrapper = mount(App);
      await settle();

      const todayEvent = dispatchPreloadError(new Error('Stale chunk preload'));
      await flushPromises();
      expect(todayEvent.defaultPrevented).toBe(false);
      expect(reloadSpy).not.toHaveBeenCalled();

      const banner = wrapper.find('.preload-error-banner[role="alert"]');
      expect(banner.exists()).toBe(true);
      expect(banner.text()).toContain('刷新页面');
      expect(banner.text()).not.toContain('重试');
      await findButton(wrapper, '刷新页面').trigger('click');
      expect(reloadSpy).toHaveBeenCalledTimes(1);

      // Loading an async view cleanly clears the stale-preload banner.
      await switchView(wrapper, '统计');
      expect(wrapper.find('.stats-stage').exists()).toBe(true);
      expect(wrapper.find('.preload-error-banner').exists()).toBe(false);

      // Standalone vite:preloadError on an already-resolved Stats view must NOT claim Retry.
      dispatchPreloadError(new Error('Stale chunk on already-resolved stats'));
      await flushPromises();
      const statsBanner = wrapper.find('.preload-error-banner[role="alert"]');
      expect(statsBanner.exists()).toBe(true);
      expect(statsBanner.text()).toContain('刷新页面');
      expect(statsBanner.text()).not.toContain('重试');
      await statsBanner.find('button').trigger('click');
      expect(reloadSpy).toHaveBeenCalledTimes(2);
      wrapper.unmount();

      // 2. Deep-link /?view=stats&range=30d catches initial-mount preload failure and preserves range on Retry.
      clearStatsCache();
      let deepLinkAttempt = 0;
      const statsSpy = vi.spyOn(asyncViewRuntime, 'loadStatsView').mockImplementation(async () => {
        deepLinkAttempt += 1;
        if (deepLinkAttempt === 1) {
          throwVitePreloadError('Initial deep-link chunk 404');
        }
        return originalLoadStats();
      });

      window.history.replaceState(null, '', '/?view=stats&range=30d');
      const deepWrapper = mount(App);
      await settle();

      expect(statsSpy).toHaveBeenCalledTimes(1);
      expect(deepWrapper.find('.async-view-error[role="alert"]').text()).toContain('资源已更新或失效');
      expect(reloadSpy).toHaveBeenCalledTimes(2); // Still only the manual clicks above.

      await findButton(deepWrapper, '重试').trigger('click');
      await settle();
      expect(statsSpy).toHaveBeenCalledTimes(2);
      expect(deepWrapper.find('.stats-stage').exists()).toBe(true);
      expect(deepWrapper.find('.stats-kpi-value').text()).toBe('42,000');
      expect(window.location.search).toBe('?view=stats&range=30d');
      deepWrapper.unmount();
    });

    it('keeps an unrelated generic view error unchanged and shows the independent reload prompt on standalone vite:preloadError', async () => {
      vi.spyOn(asyncViewRuntime, 'loadStatsView').mockRejectedValueOnce(
        new TypeError('Failed to fetch dynamically imported module'),
      );

      const wrapper = mount(App);
      await settle();

      await switchView(wrapper, '统计');
      const errorCard = wrapper.find('.async-view-error[role="alert"]');
      expect(errorCard.exists()).toBe(true);
      expect(errorCard.find('.async-view-error-title').text()).toContain('无法加载');
      expect(wrapper.find('.preload-error-banner').exists()).toBe(false);

      // A separate standalone vite:preloadError must not rewrite the unrelated view error copy,
      // and must surface the independent reload-only prompt.
      const standaloneEvent = dispatchPreloadError(new Error('Unrelated preload failure'));
      await flushPromises();
      expect(standaloneEvent.defaultPrevented).toBe(false);
      expect(reloadSpy).not.toHaveBeenCalled();

      expect(wrapper.find('.async-view-error-title').text()).toContain('无法加载');
      expect(wrapper.find('.async-view-error-title').text()).not.toContain('资源已更新或失效');

      const banner = wrapper.find('.preload-error-banner[role="alert"]');
      expect(banner.exists()).toBe(true);
      expect(banner.text()).toContain('刷新页面');
      expect(banner.text()).not.toContain('重试');

      await banner.find('button').trigger('click');
      expect(reloadSpy).toHaveBeenCalledTimes(1);
      wrapper.unmount();
    });
  });

  describe('explore word deep-link (?view=explore&word=)', () => {
    it('opens /?view=explore&word=X directly without fetching /words/random and loads random words on clearLookup', async () => {
      const pushSpy = vi.spyOn(window.history, 'pushState');
      const replaceSpy = vi.spyOn(window.history, 'replaceState');
      try {
        window.history.replaceState(null, '', '/?view=explore&word=serendipity');
        pushSpy.mockClear();
        replaceSpy.mockClear();

        const wrapper = mount(App);
        await settle();

        expect(window.location.search).toBe('?view=explore&word=serendipity');
        expect(pushSpy).not.toHaveBeenCalled();
        expect(replaceSpy).not.toHaveBeenCalled();
        expect(fetchedUrls()).toContain('/api/v1/dictionary/serendipity.json');
        expect(fetchedUrls().some((u) => u.startsWith('/api/v1/words/random'))).toBe(false);
        expect(wrapper.find('.headword').text()).toBe('serendipity');
        expect((wrapper.find('.search-input').element as HTMLInputElement).value).toBe('serendipity');

        // Clearing lookup removes ?word= via replaceState and loads random words instead of an empty state.
        vi.mocked(fetch).mockClear();
        pushSpy.mockClear();
        replaceSpy.mockClear();
        await wrapper.find('.search-clear-btn').trigger('click');
        await settle();

        expect(window.location.search).toBe('?view=explore');
        expect(pushSpy).not.toHaveBeenCalled();
        expect(replaceSpy).toHaveBeenCalledTimes(1);
        expect(fetchedUrls().some((u) => u.startsWith('/api/v1/words/random'))).toBe(true);
        expect(wrapper.find('.headword').text()).toBe('resilience');
        expect(wrapper.find('.empty-state-card').exists()).toBe(false);
        wrapper.unmount();
      } finally {
        pushSpy.mockRestore();
        replaceSpy.mockRestore();
      }
    });

    it('appends outer .json and encodes headwords containing .json/.md or special characters', async () => {
      // 1. Direct deep-link with a headword ending in `.json`.
      window.history.replaceState(null, '', '/?view=explore&word=node.json');
      const wrapper = mount(App);
      await settle();

      expect(window.location.search).toBe('?view=explore&word=node.json');
      expect(fetchedUrls()).toContain('/api/v1/dictionary/node.json.json');
      expect(fetchedUrls().some((u) => u.startsWith('/api/v1/words/random'))).toBe(false);
      expect(wrapper.find('.headword').text()).toBe('node.json');

      // 2. Interactive lookup with `.md`, slash, and `+`, plus ipa_variant query param.
      await wrapper.find('.filter-toggle-btn').trigger('click');
      await wrapper.find('#filter-ipa').setValue('us');
      await settle();
      expect(window.location.search).toBe('?view=explore');

      vi.mocked(fetch).mockClear();
      await wrapper.find('.search-input').setValue('foo/bar.md');
      await wrapper.find('.search-form').trigger('submit');
      await settle();
      expect(fetchedUrls()).toContain('/api/v1/dictionary/foo%2Fbar.md.json?ipa_variant=us');
      expect(new URLSearchParams(window.location.search).get('word')).toBe('foo/bar.md');
      expect(wrapper.find('.headword').text()).toBe('foo/bar.md');

      vi.mocked(fetch).mockClear();
      await wrapper.find('.search-input').setValue('node.json');
      await wrapper.find('.search-form').trigger('submit');
      await settle();
      expect(fetchedUrls()).toContain('/api/v1/dictionary/node.json.json?ipa_variant=us');
      expect(new URLSearchParams(window.location.search).get('word')).toBe('node.json');
      expect(wrapper.find('.headword').text()).toBe('node.json');

      wrapper.unmount();
    });

    it('pushes ?word= on submit/suggestion select and syncs popstate across word=a, word=b, and no word', async () => {
      const pushSpy = vi.spyOn(window.history, 'pushState');
      try {
        window.history.replaceState(null, '', '/?view=explore&word=alpha');
        const wrapper = mount(App);
        await settle();
        expect(wrapper.find('.headword').text()).toBe('alpha');
        expect(fetchedUrls().some((u) => u.startsWith('/api/v1/words/random'))).toBe(false);

        // Active exact submit pushes ?word=beta.
        pushSpy.mockClear();
        await wrapper.find('.search-input').setValue('beta');
        await wrapper.find('.search-form').trigger('submit');
        await settle();
        expect(window.location.search).toBe('?view=explore&word=beta');
        expect(pushSpy).toHaveBeenCalledTimes(1);
        expect(fetchedUrls()).toContain('/api/v1/dictionary/beta.json');
        expect(wrapper.find('.headword').text()).toBe('beta');

        // Selecting a fuzzy suggestion also pushes ?word=serendipity.
        pushSpy.mockClear();
        const input = wrapper.find('.search-input');
        await input.setValue('ser');
        await input.trigger('input');
        vi.advanceTimersByTime(250);
        await flushPromises();
        await wrapper.find('#explore-suggestion-0').trigger('click');
        await settle();
        expect(window.location.search).toBe('?view=explore&word=serendipity');
        expect(pushSpy).toHaveBeenCalledTimes(1);
        expect(fetchedUrls()).toContain('/api/v1/dictionary/serendipity.json');
        expect(wrapper.find('.headword').text()).toBe('serendipity');

        // popstate: word=serendipity -> word=alpha (same Explore view, no pushState, no /words/random).
        vi.mocked(fetch).mockClear();
        pushSpy.mockClear();
        window.history.replaceState(null, '', '/?view=explore&word=alpha');
        window.dispatchEvent(new PopStateEvent('popstate'));
        await settle();
        expect(pushSpy).not.toHaveBeenCalled();
        expect(fetchedUrls()).toContain('/api/v1/dictionary/alpha.json');
        expect(fetchedUrls().some((u) => u.startsWith('/api/v1/words/random'))).toBe(false);
        expect(wrapper.find('.headword').text()).toBe('alpha');
        expect((input.element as HTMLInputElement).value).toBe('alpha');

        // popstate: word=alpha -> no word (prefetch.currentWord was null, so random words load).
        vi.mocked(fetch).mockClear();
        pushSpy.mockClear();
        window.history.replaceState(null, '', '/?view=explore');
        window.dispatchEvent(new PopStateEvent('popstate'));
        await settle();
        expect(pushSpy).not.toHaveBeenCalled();
        expect(fetchedUrls().some((u) => u.startsWith('/api/v1/words/random'))).toBe(true);
        expect(wrapper.find('.headword').text()).toBe('resilience');
        expect((input.element as HTMLInputElement).value).toBe('');

        // popstate: no word -> word=beta.
        vi.mocked(fetch).mockClear();
        pushSpy.mockClear();
        window.history.replaceState(null, '', '/?view=explore&word=beta');
        window.dispatchEvent(new PopStateEvent('popstate'));
        await settle();
        expect(pushSpy).not.toHaveBeenCalled();
        expect(fetchedUrls()).toContain('/api/v1/dictionary/beta.json');
        expect(fetchedUrls().some((u) => u.startsWith('/api/v1/words/random'))).toBe(false);
        expect(wrapper.find('.headword').text()).toBe('beta');

        // popstate: word=beta -> no word (prefetch.currentWord already exists, reuses without re-fetching random).
        vi.mocked(fetch).mockClear();
        pushSpy.mockClear();
        window.history.replaceState(null, '', '/?view=explore');
        window.dispatchEvent(new PopStateEvent('popstate'));
        await settle();
        expect(pushSpy).not.toHaveBeenCalled();
        expect(fetchedUrls().some((u) => u.startsWith('/api/v1/words/random'))).toBe(false);
        expect(wrapper.find('.headword').text()).toBe('resilience');

        wrapper.unmount();

        // Cold start on Today -> popstate directly to /?view=explore&word=Polish skips /words/random.
        vi.mocked(fetch).mockClear();
        window.history.replaceState(null, '', '/');
        const wCold = mount(App);
        await settle();
        vi.mocked(fetch).mockClear();
        pushSpy.mockClear();
        window.history.replaceState(null, '', '/?view=explore&word=Polish');
        window.dispatchEvent(new PopStateEvent('popstate'));
        await settle();
        expect(pushSpy).not.toHaveBeenCalled();
        expect(fetchedUrls()).toContain('/api/v1/dictionary/Polish.json');
        expect(fetchedUrls().some((u) => u.startsWith('/api/v1/words/random'))).toBe(false);
        expect(wCold.find('.headword').text()).toBe('Polish');
        wCold.unmount();
      } finally {
        pushSpy.mockRestore();
      }
    });

    it('preserves exact requested word in URL on 404/failure and recovers via clearLookup', async () => {
      // 1. Direct deep-link 404 keeps ?word=UnknownWord and shows notice without empty-filter card.
      window.history.replaceState(null, '', '/?view=explore&word=UnknownWord');
      const w404 = mount(App);
      await settle();

      expect(window.location.search).toBe('?view=explore&word=UnknownWord');
      expect(fetchedUrls()).toContain('/api/v1/dictionary/UnknownWord.json');
      expect(fetchedUrls().some((u) => u.startsWith('/api/v1/words/random'))).toBe(false);
      expect(w404.find('.notice-banner-inline').text()).toContain('未找到 “UnknownWord”');
      expect(w404.find('.empty-state-card').exists()).toBe(false);

      // Clicking "返回随机词" clears ?word= and loads random words.
      vi.mocked(fetch).mockClear();
      await w404.find('.notice-banner-inline button').trigger('click');
      await settle();
      expect(window.location.search).toBe('?view=explore');
      expect(fetchedUrls().some((u) => u.startsWith('/api/v1/words/random'))).toBe(true);
      expect(w404.find('.notice-banner-inline').exists()).toBe(false);
      expect(w404.find('.headword').text()).toBe('resilience');
      w404.unmount();

      // 2. Direct deep-link 500 keeps ?word=BrokenWord and shows alert without empty-filter card.
      vi.mocked(fetch).mockClear();
      overrideFetch((url) => {
        if (url === '/api/v1/dictionary/BrokenWord.json') {
          return new Response(JSON.stringify({detail: 'database offline'}), {
            status: 500,
            headers: DEFAULT_HEADERS,
          });
        }
        return undefined;
      });
      window.history.replaceState(null, '', '/?view=explore&word=BrokenWord');
      const w500 = mount(App);
      await settle();
      expect(window.location.search).toBe('?view=explore&word=BrokenWord');
      expect(w500.find('.alert-banner').text()).toContain('database offline');
      expect(w500.find('.empty-state-card').exists()).toBe(false);
      w500.unmount();
    });

    it('strips ?word= on non-Explore views, clears it on view exit/random stepping, and restores it on return to Explore', async () => {
      // 1. Cold load strips ?word= on Today, Stats, /stats, Docs, and empty ?view=explore&word=.
      window.history.replaceState(null, '', '/?word=serendipity&ref=nav#top');
      const wToday = mount(App);
      await settle();
      expect(window.location.search).toBe('?ref=nav');
      expect(window.location.hash).toBe('#top');
      wToday.unmount();

      window.history.replaceState(null, '', '/stats?word=serendipity&range=30d&ref=nav#top');
      const wStatsPath = mount(App);
      await settle();
      expect(window.location.pathname).toBe('/');
      expect(window.location.search).toBe('?view=stats&range=30d&ref=nav');
      expect(window.location.hash).toBe('#top');
      wStatsPath.unmount();

      window.history.replaceState(null, '', '/?view=docs&word=serendipity&ref=nav#ep-daily');
      const wDocs = mount(App);
      await settle();
      expect(window.location.search).toBe('?view=docs&ref=nav');
      expect(window.location.hash).toBe('#ep-daily');
      wDocs.unmount();

      window.history.replaceState(null, '', '/?view=explore&word=%20%20&ref=nav');
      const wEmpty = mount(App);
      await settle();
      expect(window.location.search).toBe('?view=explore&ref=nav');
      expect(wEmpty.find('.headword').text()).toBe('resilience');
      wEmpty.unmount();

      // 2. Leaving Explore drops ?word=; returning restores it; stepping random clears it.
      window.history.replaceState(null, '', '/?view=explore&word=serendipity&ref=nav');
      const wrapper = mount(App);
      await settle();
      expect(wrapper.find('.headword').text()).toBe('serendipity');

      await switchView(wrapper, '文档');
      expect(window.location.search).toBe('?view=docs&ref=nav');

      vi.mocked(fetch).mockClear();
      await switchView(wrapper, '词库');
      expect(window.location.search).toBe('?view=explore&ref=nav&word=serendipity');
      expect(wrapper.find('.headword').text()).toBe('serendipity');
      expect(fetchedUrls().some((u) => u.startsWith('/api/v1/dictionary/'))).toBe(false);

      // Stepping to next random word clears ?word= via replaceState and fetches random words.
      await findButton(wrapper, '换一词').trigger('click');
      await settle();
      expect(window.location.search).toBe('?view=explore&ref=nav');
      expect(wrapper.find('.headword').text()).toBe('resilience');
      wrapper.unmount();
    });

    it('re-fetches ?word=beta on navigation back after an in-flight beta lookup was cancelled by editing the search input', async () => {
      let betaCalls = 0;
      let firstBetaSignal: AbortSignal | null | undefined;
      overrideFetch((url, init) => {
        if (url === '/api/v1/dictionary/beta.json') {
          betaCalls += 1;
          if (betaCalls === 1) {
            firstBetaSignal = init?.signal;
            return new Promise<Response>(() => {});
          }
          return jsonResponse({
            data: {...MOCK_DAILY.data.word, id: 302, word: 'beta'},
            meta: MOCK_DAILY.meta,
          });
        }
        return undefined;
      });

      // 1. Load alpha.
      window.history.replaceState(null, '', '/?view=explore&word=alpha');
      const wrapper = mount(App);
      await settle();
      expect(wrapper.find('.headword').text()).toBe('alpha');

      // 2. Submit slow lookup for beta, then edit input before beta resolves.
      const input = wrapper.find('.search-input');
      await input.setValue('beta');
      await wrapper.find('.search-form').trigger('submit');
      await flushPromises();
      // Pending lookups do not push history until they resolve.
      expect(window.location.search).toBe('?view=explore&word=alpha');
      expect(betaCalls).toBe(1);
      expect(firstBetaSignal?.aborted).toBe(false);

      await input.setValue('be');
      await input.trigger('input');
      await flushPromises();
      expect(firstBetaSignal?.aborted).toBe(true);
      expect(wrapper.find('.headword').text()).toBe('alpha');

      // 3. Navigate away and back to ?view=explore&word=beta -> must fetch beta, not reuse alpha.
      await switchView(wrapper, '文档');
      expect(window.location.search).toBe('?view=docs');

      window.history.replaceState(null, '', '/?view=explore&word=beta');
      window.dispatchEvent(new PopStateEvent('popstate'));
      await settle();
      expect(betaCalls).toBe(2);
      expect(wrapper.find('.headword').text()).toBe('beta');
      wrapper.unmount();
    });

    it('keeps the URL in step with the shown card without adding history entries when an in-flight lookup is cancelled by typing', async () => {
      let resolveApril: ((resp: Response) => void) | null = null;
      overrideFetch((url) => {
        if (url === '/api/v1/dictionary/april.json') {
          return new Promise<Response>((resolve) => {
            resolveApril = resolve;
          });
        }
        return undefined;
      });

      const pushSpy = vi.spyOn(window.history, 'pushState');
      try {
        // 1. Deep-linked word on screen: cancelling slow "april" never pushes a duplicate history stop.
        window.history.replaceState(null, '', '/?view=explore&word=alpha');
        const wWord = mount(App);
        await settle();
        expect(wWord.find('.headword').text()).toBe('alpha');

        pushSpy.mockClear();
        const input1 = wWord.find('.search-input');
        await input1.setValue('april');
        await wWord.find('.search-form').trigger('submit');
        await flushPromises();
        expect(window.location.search).toBe('?view=explore&word=alpha');
        expect(pushSpy).not.toHaveBeenCalled();

        await input1.setValue('aprilx');
        await input1.trigger('input');
        await flushPromises();
        expect(wWord.find('.headword').text()).toBe('alpha');
        expect(window.location.search).toBe('?view=explore&word=alpha');
        expect(pushSpy).not.toHaveBeenCalled();

        // A finished lookup still pushes its ?word= entry cleanly.
        await input1.setValue('april');
        await wWord.find('.search-form').trigger('submit');
        await flushPromises();
        expect(pushSpy).not.toHaveBeenCalled();
        resolveApril!(
          jsonResponse({
            data: {...MOCK_DAILY.data.word, id: 404, word: 'april'},
            meta: MOCK_DAILY.meta,
          }),
        );
        resolveApril = null;
        await flushPromises();
        expect(wWord.find('.headword').text()).toBe('april');
        expect(window.location.search).toBe('?view=explore&word=april');
        expect(pushSpy).toHaveBeenCalledTimes(1);
        wWord.unmount();

        // 2. Random word on screen: cancelling slow "april" leaves ?view=explore untouched with no push.
        window.history.replaceState(null, '', '/?view=explore');
        const wRandom = mount(App);
        await settle();
        expect(wRandom.find('.headword').text()).toBe('resilience');

        pushSpy.mockClear();
        const input2 = wRandom.find('.search-input');
        await input2.setValue('april');
        await wRandom.find('.search-form').trigger('submit');
        await flushPromises();
        expect(window.location.search).toBe('?view=explore');
        expect(pushSpy).not.toHaveBeenCalled();

        await input2.setValue('ap');
        await input2.trigger('input');
        await flushPromises();
        expect(wRandom.find('.headword').text()).toBe('resilience');
        expect(window.location.search).toBe('?view=explore');
        expect(pushSpy).not.toHaveBeenCalled();
        wRandom.unmount();
      } finally {
        pushSpy.mockRestore();
      }
    });

    it('preserves URL and history integrity on submitted 404/500 lookups and when leaving and returning to Explore with an in-flight lookup', async () => {
      let resolveApril: ((resp: Response) => void) | null = null;
      let resolveAugust: ((resp: Response) => void) | null = null;
      overrideFetch((url) => {
        if (url === '/api/v1/dictionary/alpha.json') {
          return jsonResponse({
            data: {...MOCK_DAILY.data.word, id: 401, word: 'alpha'},
            meta: MOCK_DAILY.meta,
          });
        }
        if (url === '/api/v1/dictionary/missing.json') {
          return new Response(JSON.stringify({detail: 'not found'}), {
            status: 404,
            headers: DEFAULT_HEADERS,
          });
        }
        if (url === '/api/v1/dictionary/broken.json') {
          return new Response(JSON.stringify({detail: 'database offline'}), {
            status: 500,
            headers: DEFAULT_HEADERS,
          });
        }
        if (url === '/api/v1/dictionary/april.json') {
          return new Promise<Response>((resolve) => {
            resolveApril = resolve;
          });
        }
        if (url === '/api/v1/dictionary/august.json') {
          return new Promise<Response>((resolve) => {
            resolveAugust = resolve;
          });
        }
        return undefined;
      });

      const pushSpy = vi.spyOn(window.history, 'pushState');
      window.history.replaceState(null, '', '/?view=explore&word=alpha');
      const wrapper = mount(App);
      try {
        await settle();
        expect(wrapper.find('.headword').text()).toBe('alpha');

        // 1. Submitted 404 keeps ?word=alpha with no extra pushState, and stays consistent across leaving/returning.
        pushSpy.mockClear();
        const input = wrapper.find('.search-input');
        await input.setValue('missing');
        await wrapper.find('.search-form').trigger('submit');
        await settle();
        expect(pushSpy).not.toHaveBeenCalled();
        expect(window.location.search).toBe('?view=explore&word=alpha');
        expect(wrapper.find('.notice-banner-inline').text()).toContain('missing');
        expect(wrapper.find('.headword').text()).toBe('alpha');

        await switchView(wrapper, '文档');
        expect(window.location.search).toBe('?view=docs');
        await switchView(wrapper, '词库');
        await settle();
        expect(window.location.search).toBe('?view=explore&word=alpha');
        expect(wrapper.find('.notice-banner-inline').text()).toContain('missing');
        expect(wrapper.find('.headword').text()).toBe('alpha');

        // 2. Submitted 500 keeps ?word=alpha with no extra pushState, and stays consistent across leaving/returning.
        pushSpy.mockClear();
        await wrapper.find('.search-input').setValue('broken');
        await wrapper.find('.search-form').trigger('submit');
        await settle();
        expect(pushSpy).not.toHaveBeenCalled();
        expect(window.location.search).toBe('?view=explore&word=alpha');
        expect(wrapper.find('.alert-banner').text()).toContain('database offline');

        await switchView(wrapper, '文档');
        await switchView(wrapper, '词库');
        await settle();
        expect(window.location.search).toBe('?view=explore&word=alpha');
        expect(wrapper.find('.alert-banner').text()).toContain('database offline');

        // 3a. In-flight lookup still running when leaving Explore and returning -> keeps loading state, then pushes on resolve.
        await wrapper.find('.search-input').setValue('april');
        await wrapper.find('.search-form').trigger('submit');
        await flushPromises();
        expect(window.location.search).toBe('?view=explore&word=alpha');

        await switchView(wrapper, '文档');
        expect(window.location.search).toBe('?view=docs');
        await switchView(wrapper, '词库');
        await flushPromises();
        expect(window.location.search).toBe('?view=explore&word=alpha');
        expect(wrapper.find('.search-form button[type="submit"]').attributes('aria-busy')).toBe(
          'true',
        );

        pushSpy.mockClear();
        resolveApril!(
          jsonResponse({
            data: {...MOCK_DAILY.data.word, id: 404, word: 'april'},
            meta: MOCK_DAILY.meta,
          }),
        );
        resolveApril = null;
        await flushPromises();
        expect(wrapper.find('.headword').text()).toBe('april');
        expect(window.location.search).toBe('?view=explore&word=april');
        expect(pushSpy).toHaveBeenCalledTimes(1);

        // 3b. In-flight lookup resolves while reader is on Docs -> Docs URL is untouched, and returning to Explore syncs ?word=august.
        await wrapper.find('.search-input').setValue('august');
        await wrapper.find('.search-form').trigger('submit');
        await flushPromises();
        await switchView(wrapper, '文档');
        expect(window.location.search).toBe('?view=docs');

        pushSpy.mockClear();
        resolveAugust!(
          jsonResponse({
            data: {...MOCK_DAILY.data.word, id: 408, word: 'august'},
            meta: MOCK_DAILY.meta,
          }),
        );
        resolveAugust = null;
        await flushPromises();
        expect(window.location.search).toBe('?view=docs');
        expect(pushSpy).not.toHaveBeenCalled();

        await switchView(wrapper, '词库');
        await settle();
        expect(window.location.search).toBe('?view=explore&word=august');
        expect(wrapper.find('.headword').text()).toBe('august');

        // 3c. In-flight lookup fails with 500 while reader is on Docs -> Docs URL untouched, return shows alert with ?word=august.
        let resolveSlowFail: ((resp: Response) => void) | null = null;
        overrideFetch((url) => {
          if (url === '/api/v1/dictionary/slowfail.json') {
            return new Promise<Response>((resolve) => {
              resolveSlowFail = resolve;
            });
          }
          return undefined;
        });
        await wrapper.find('.search-input').setValue('slowfail');
        await wrapper.find('.search-form').trigger('submit');
        await flushPromises();
        await switchView(wrapper, '文档');
        expect(window.location.search).toBe('?view=docs');

        resolveSlowFail!(
          new Response(JSON.stringify({detail: 'upstream timeout'}), {
            status: 500,
            headers: DEFAULT_HEADERS,
          }),
        );
        resolveSlowFail = null;
        await flushPromises();
        expect(window.location.search).toBe('?view=docs');

        await switchView(wrapper, '词库');
        await settle();
        expect(window.location.search).toBe('?view=explore&word=august');
        expect(wrapper.find('.headword').text()).toBe('august');
        expect(wrapper.find('.alert-banner').text()).toContain('upstream timeout');
      } finally {
        wrapper.unmount();
        pushSpy.mockRestore();
      }
    });
  });

  describe('quiz view skeleton, routing, and async loading', () => {
    const originalLoadQuiz = asyncViewRuntime.loadQuizView;

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('lazily mounts QuizView on /?view=quiz without firing /api/v1/quiz or other view APIs', async () => {
      window.history.replaceState(null, '', '/?view=quiz');
      const wrapper = mount(App);
      await settle();

      expect(window.location.search).toBe('?view=quiz');
      expect(wrapper.find('h1').text()).toBe('Open Daily English · 测验');
      expect(wrapper.find('.quiz-stage').exists()).toBe(true);
      expect(wrapper.find('.quiz-page-title').text()).toBe('词汇测验');

      const tabButtons = wrapper.findAll('.quiz-subtab');
      expect(tabButtons.map((b) => b.text().trim())).toEqual(['开始测验', '错题本', '成绩历史']);
      expect(wrapper.find('.quiz-subtab[data-quiz-tab="start"]').attributes('aria-pressed')).toBe('true');
      expect(wrapper.find('.quiz-setup-panel').exists()).toBe(true);
      expect(wrapper.find('.quiz-start-btn').text()).toBe('开始测验');

      expect(fetchedUrls()).toEqual(['/api/v1/meta.json']);
      expect(fetchedUrls().some((u) => u.startsWith('/api/v1/quiz'))).toBe(false);

      // Wrong-book and history sub-tabs render their real panels (empty states on fresh storage).
      await wrapper.find('.quiz-subtab[data-quiz-tab="wrongbook"]').trigger('click');
      await flushPromises();
      expect(wrapper.find('.quiz-placeholder-card').exists()).toBe(false);
      expect(wrapper.find('.quiz-wrongbook-empty').text()).toContain('错题本还是空的');

      await wrapper.find('.quiz-subtab[data-quiz-tab="history"]').trigger('click');
      await flushPromises();
      expect(wrapper.find('.quiz-history-empty').text()).toContain('还没有测验记录');

      // Locale toggle updates QuizView copy live.
      await wrapper.find('.locale-toggle-btn').trigger('click');
      await flushPromises();
      expect(wrapper.find('.quiz-page-title').text()).toBe('Vocabulary Quiz');
      expect(wrapper.findAll('.quiz-subtab').map((b) => b.text().trim())).toEqual([
        'Start Quiz',
        'Wrong Book',
        'History',
      ]);
      wrapper.unmount();
    });

    it('opens Explore with a localized return-to-quiz banner from option details, preserves quiz state on return, and clears banner when leaving Explore', async () => {
      window.history.replaceState(null, '', '/?view=quiz');
      const wrapper = mount(App);
      await settle();

      // 1. Start a round and answer Q1 wrong, then expand a 3rd option ('corridor').
      await wrapper.find('.quiz-start-btn').trigger('click');
      await settle();
      expect(wrapper.find('.quiz-prompt-word').text()).toBe('harbor');

      await wrapper.findAll('.quiz-option-btn')[0]!.trigger('click'); // pick meadow (wrong)
      await flushPromises();
      await wrapper.findAll('.quiz-option-btn')[2]!.trigger('click'); // expand corridor
      await flushPromises();
      expect(wrapper.findAll('.quiz-option-card')[2]!.find('.quiz-option-detail').exists()).toBe(true);

      // Modified click on "查看完整词条" must NOT leave QuizView.
      const meadowLink = wrapper.findAll('.quiz-option-entry-link')[0]!;
      expect(meadowLink.attributes('href')).toBe('/?view=explore&word=meadow');
      const ctrlClick = new MouseEvent('click', {bubbles: true, cancelable: true, button: 0, ctrlKey: true});
      meadowLink.element.dispatchEvent(ctrlClick);
      await settle();
      expect(ctrlClick.defaultPrevented).toBe(false);
      expect(window.location.search).toBe('?view=quiz');

      // 2. Plain primary click opens Explore deep link and shows the return banner above ExploreView.
      vi.mocked(fetch).mockClear();
      const plainClick = new MouseEvent('click', {bubbles: true, cancelable: true, button: 0});
      meadowLink.element.dispatchEvent(plainClick);
      await settle();
      expect(plainClick.defaultPrevented).toBe(true);
      expect(window.location.search).toBe('?view=explore&word=meadow');
      expect(fetchedUrls()).toContain('/api/v1/dictionary/meadow.json');
      expect(wrapper.find('.headword').text()).toBe('meadow');

      const banner = wrapper.find('.quiz-return-banner');
      expect(banner.exists()).toBe(true);
      expect(banner.text()).toContain('← 返回测验（第 1/2 题）');

      // Locale switch updates the banner copy live.
      await wrapper.find('.locale-toggle-btn').trigger('click');
      await flushPromises();
      expect(wrapper.find('.quiz-return-banner').text()).toContain('← Back to quiz (question 1 of 2)');

      // 3. Clicking the banner switches back to ?view=quiz, clears the banner, and preserves exact reveal state & expansions.
      vi.mocked(fetch).mockClear();
      await wrapper.find('.quiz-return-btn').trigger('click');
      await settle();
      expect(window.location.search).toBe('?view=quiz');
      expect(wrapper.find('.quiz-return-banner').exists()).toBe(false);
      expect(fetchedUrls().some((u) => u.startsWith('/api/v1/quiz'))).toBe(false);
      expect(wrapper.find('.quiz-prompt-word').text()).toBe('harbor');
      const cardsBack = wrapper.findAll('.quiz-option-card');
      expect(cardsBack[0]!.classes()).toContain('is-wrong');
      expect(cardsBack[1]!.classes()).toContain('is-correct');
      expect(cardsBack[2]!.find('.quiz-option-detail').exists()).toBe(true);

      // 4. Open word again -> switch to Docs (a view other than Explore) -> banner is cleared even upon returning to Explore.
      const againClick = new MouseEvent('click', {bubbles: true, cancelable: true, button: 0});
      wrapper.findAll('.quiz-option-entry-link')[0]!.element.dispatchEvent(againClick);
      await settle();
      expect(wrapper.find('.quiz-return-banner').exists()).toBe(true);

      const docsTab = wrapper
        .findAll('.primary-nav .nav-link')
        .find((btn) => btn.text().trim() === 'Docs')!;
      await docsTab.trigger('click');
      await settle();
      expect(wrapper.find('.quiz-return-banner').exists()).toBe(false);

      const exploreTab = wrapper
        .findAll('.primary-nav .nav-link')
        .find((btn) => btn.text().trim() === 'Explore')!;
      await exploreTab.trigger('click');
      await settle();
      expect(wrapper.find('.quiz-return-banner').exists()).toBe(false);

      wrapper.unmount();
    });

    it('generalizes the Explore return banner for QuizSummary (start tab) and QuizWrongBook (wrongbook tab)', async () => {
      window.history.replaceState(null, '', '/?view=quiz');
      const wrapper = mount(App);
      await settle();

      // Ensure we start a fresh 2-question round regardless of prior shared-engine state.
      if (wrapper.find('.quiz-abandon-btn').exists()) {
        await wrapper.find('.quiz-abandon-btn').trigger('click');
        await flushPromises();
      }
      if (wrapper.find('.quiz-summary-setup-btn').exists()) {
        await wrapper.find('.quiz-summary-setup-btn').trigger('click');
        await flushPromises();
      }

      // Complete a 2-question round: Q1 ('harbor') wrong -> recorded in wrong book; Q2 ('reluctant') right -> summary.
      await wrapper.find('.quiz-start-btn').trigger('click');
      await settle();
      await wrapper.findAll('.quiz-option-btn')[0]!.trigger('click'); // wrong pick on harbor
      await flushPromises();
      await wrapper.find('.quiz-next-btn').trigger('click');
      await settle();
      await wrapper.findAll('.quiz-option-btn')[3]!.trigger('click'); // correct pick on reluctant
      await flushPromises();
      await wrapper.find('.quiz-next-btn').trigger('click');
      await settle();

      expect(wrapper.find('.quiz-summary-card').exists()).toBe(true);

      // 1. Open 'harbor' from QuizSummary -> banner shows "← 返回测验" / "← Back to quiz" and returns to ?view=quiz.
      const summaryLink = wrapper.find('.quiz-summary-word-link');
      expect(summaryLink.attributes('href')).toBe('/?view=explore&word=harbor');
      summaryLink.element.dispatchEvent(
        new MouseEvent('click', {bubbles: true, cancelable: true, button: 0}),
      );
      await settle();
      expect(window.location.search).toBe('?view=explore&word=harbor');
      expect(wrapper.find('.quiz-return-banner').text()).toBe('← 返回测验');

      await wrapper.find('.locale-toggle-btn').trigger('click');
      await flushPromises();
      expect(wrapper.find('.quiz-return-banner').text()).toBe('← Back to quiz');

      await wrapper.find('.quiz-return-btn').trigger('click');
      await settle();
      expect(window.location.search).toBe('?view=quiz');
      expect(wrapper.find('.quiz-return-banner').exists()).toBe(false);
      expect(wrapper.find('.quiz-summary-card').exists()).toBe(true);

      // Switch back to zh-CN, open Wrong Book sub-tab -> 'harbor' is listed.
      await wrapper.find('.locale-toggle-btn').trigger('click');
      await flushPromises();
      await wrapper.find('.quiz-subtab[data-quiz-tab="wrongbook"]').trigger('click');
      await flushPromises();
      expect(window.location.search).toBe('?view=quiz&tab=wrongbook');
      expect(wrapper.find('.quiz-wrongbook-word').text()).toBe('harbor');

      // 2. Open 'harbor' from QuizWrongBook -> banner shows "← 返回错题本" / "← Back to wrong book" and returns to ?view=quiz&tab=wrongbook.
      const wbLink = wrapper.find('.quiz-wrongbook-word-link');
      expect(wbLink.attributes('href')).toBe('/?view=explore&word=harbor');
      wbLink.element.dispatchEvent(
        new MouseEvent('click', {bubbles: true, cancelable: true, button: 0}),
      );
      await settle();
      expect(window.location.search).toBe('?view=explore&word=harbor');
      expect(wrapper.find('.quiz-return-banner').text()).toBe('← 返回错题本');

      await wrapper.find('.locale-toggle-btn').trigger('click');
      await flushPromises();
      expect(wrapper.find('.quiz-return-banner').text()).toBe('← Back to wrong book');

      await wrapper.find('.quiz-return-btn').trigger('click');
      await settle();
      expect(window.location.search).toBe('?view=quiz&tab=wrongbook');
      expect(wrapper.find('.quiz-return-banner').exists()).toBe(false);
      expect(wrapper.find('.quiz-subtab[data-quiz-tab="wrongbook"]').attributes('aria-pressed')).toBe('true');
      expect(wrapper.find('.quiz-wrongbook').exists()).toBe(true);

      wrapper.unmount();
    });

    it('supports ?view=quiz&tab=wrongbook|history, normalizes invalid/foreign tab params, syncs popstate, and strips tab on exit', async () => {
      const pushSpy = vi.spyOn(window.history, 'pushState');
      const replaceSpy = vi.spyOn(window.history, 'replaceState');
      try {
        // 1. Direct open with ?view=quiz&tab=history activates history tab and keeps URL.
        window.history.replaceState(null, '', '/?view=quiz&tab=history');
        pushSpy.mockClear();
        replaceSpy.mockClear();
        const wHistory = mount(App);
        await settle();
        expect(window.location.search).toBe('?view=quiz&tab=history');
        expect(pushSpy).not.toHaveBeenCalled();
        expect(replaceSpy).not.toHaveBeenCalled();
        expect(wHistory.find('.quiz-subtab[data-quiz-tab="history"]').attributes('aria-pressed')).toBe('true');

        // Clicking sub-tabs updates ?tab= via replaceState; default start tab drops ?tab=.
        await wHistory.find('.quiz-subtab[data-quiz-tab="wrongbook"]').trigger('click');
        await flushPromises();
        expect(window.location.search).toBe('?view=quiz&tab=wrongbook');
        expect(pushSpy).not.toHaveBeenCalled();
        expect(replaceSpy).toHaveBeenCalledTimes(1);
        expect(wHistory.find('.quiz-subtab[data-quiz-tab="wrongbook"]').attributes('aria-pressed')).toBe('true');

        replaceSpy.mockClear();
        await wHistory.find('.quiz-subtab[data-quiz-tab="start"]').trigger('click');
        await flushPromises();
        expect(window.location.search).toBe('?view=quiz');
        expect(pushSpy).not.toHaveBeenCalled();
        expect(replaceSpy).toHaveBeenCalledTimes(1);

        // popstate switches across wrongbook -> history -> default start -> invalid tab without pushState.
        pushSpy.mockClear();
        window.history.replaceState(null, '', '/?view=quiz&tab=wrongbook');
        window.dispatchEvent(new PopStateEvent('popstate'));
        await settle();
        expect(pushSpy).not.toHaveBeenCalled();
        expect(wHistory.find('.quiz-subtab[data-quiz-tab="wrongbook"]').attributes('aria-pressed')).toBe('true');

        window.history.replaceState(null, '', '/?view=quiz&tab=history');
        window.dispatchEvent(new PopStateEvent('popstate'));
        await settle();
        expect(pushSpy).not.toHaveBeenCalled();
        expect(wHistory.find('.quiz-subtab[data-quiz-tab="history"]').attributes('aria-pressed')).toBe('true');

        window.history.replaceState(null, '', '/?view=quiz');
        window.dispatchEvent(new PopStateEvent('popstate'));
        await settle();
        expect(pushSpy).not.toHaveBeenCalled();
        expect(wHistory.find('.quiz-subtab[data-quiz-tab="start"]').attributes('aria-pressed')).toBe('true');

        replaceSpy.mockClear();
        window.history.replaceState(null, '', '/?view=quiz&tab=bogus');
        replaceSpy.mockClear();
        window.dispatchEvent(new PopStateEvent('popstate'));
        await settle();
        expect(pushSpy).not.toHaveBeenCalled();
        expect(replaceSpy).toHaveBeenCalled();
        expect(window.location.search).toBe('?view=quiz');
        expect(wHistory.find('.quiz-subtab[data-quiz-tab="start"]').attributes('aria-pressed')).toBe('true');

        // Leaving Quiz drops ?tab=; returning restores active tab.
        await wHistory.find('.quiz-subtab[data-quiz-tab="history"]').trigger('click');
        await flushPromises();
        expect(window.location.search).toBe('?view=quiz&tab=history');

        await switchView(wHistory, '文档');
        expect(window.location.search).toBe('?view=docs');

        await switchView(wHistory, '测验');
        expect(window.location.search).toBe('?view=quiz&tab=history');
        expect(wHistory.find('.quiz-subtab[data-quiz-tab="history"]').attributes('aria-pressed')).toBe('true');
        wHistory.unmount();

        // 2. Cold load normalizes invalid/default ?tab= on Quiz and strips ?tab= on other views.
        window.history.replaceState(null, '', '/?view=quiz&tab=bogus&ref=nav');
        const wInvalid = mount(App);
        await settle();
        expect(window.location.search).toBe('?view=quiz&ref=nav');
        expect(wInvalid.find('.quiz-subtab[data-quiz-tab="start"]').attributes('aria-pressed')).toBe('true');
        wInvalid.unmount();

        window.history.replaceState(null, '', '/?view=quiz&tab=start');
        const wStartParam = mount(App);
        await settle();
        expect(window.location.search).toBe('?view=quiz');
        wStartParam.unmount();

        window.history.replaceState(null, '', '/?tab=history&ref=nav#top');
        const wToday = mount(App);
        await settle();
        expect(window.location.search).toBe('?ref=nav');
        expect(window.location.hash).toBe('#top');
        wToday.unmount();

        window.history.replaceState(null, '', '/stats?tab=wrongbook&range=30d&ref=nav');
        const wStatsPath = mount(App);
        await settle();
        expect(window.location.pathname).toBe('/');
        expect(window.location.search).toBe('?view=stats&range=30d&ref=nav');
        wStatsPath.unmount();
      } finally {
        pushSpy.mockRestore();
        replaceSpy.mockRestore();
      }
    });

    it('opens the Quiz start tab from word-card Quiz buttons while top-nav Quiz keeps the last used tab', async () => {
      window.history.replaceState(null, '', '/?view=quiz&tab=history');
      const wrapper = mount(App);
      await settle();
      expect(wrapper.find('.quiz-subtab[data-quiz-tab="history"]').attributes('aria-pressed')).toBe('true');

      // Leaving Quiz and returning via top navigation keeps the last tab (history).
      await switchView(wrapper, '今日');
      await settle();
      await switchView(wrapper, '测验');
      await settle();
      expect(window.location.search).toBe('?view=quiz&tab=history');
      expect(wrapper.find('.quiz-subtab[data-quiz-tab="history"]').attributes('aria-pressed')).toBe('true');

      // Clicking the word-card Quiz button on Today opens the Start tab instead.
      await switchView(wrapper, '今日');
      await settle();
      await wrapper.find('.word-quiz-btn').trigger('click');
      await settle();
      expect(window.location.search).toBe('?view=quiz');
      expect(wrapper.find('.quiz-subtab[data-quiz-tab="start"]').attributes('aria-pressed')).toBe('true');

      // Same from Explore's word-card Quiz button after visiting wrongbook.
      await wrapper.find('.quiz-subtab[data-quiz-tab="wrongbook"]').trigger('click');
      await flushPromises();
      expect(window.location.search).toBe('?view=quiz&tab=wrongbook');

      await switchView(wrapper, '词库');
      await settle();
      await wrapper.find('.word-quiz-btn').trigger('click');
      await settle();
      expect(window.location.search).toBe('?view=quiz');
      expect(wrapper.find('.quiz-subtab[data-quiz-tab="start"]').attributes('aria-pressed')).toBe('true');

      wrapper.unmount();
    });

    it('renders QuizSkeleton after delay without leaking attrs, shows localized AsyncViewError on load failure, and recovers on Retry or revisit', async () => {
      const reloadSpy = vi.spyOn(asyncViewRuntime, 'reloadPage').mockImplementation(() => {});
      let resolveQuiz!: (mod: unknown) => void;
      let attempts = 0;
      const quizSpy = vi.spyOn(asyncViewRuntime, 'loadQuizView').mockImplementation(() => {
        attempts += 1;
        if (attempts === 1) {
          return Promise.reject(new TypeError('Failed to fetch QuizView chunk'));
        }
        if (attempts === 2) {
          return new Promise((resolve) => {
            resolveQuiz = resolve;
          });
        }
        return originalLoadQuiz();
      });

      const wrapper = mount(App);
      await settle();

      // 1. First load fails -> AsyncViewError displays Quiz view name in zh-CN and en.
      await switchView(wrapper, '测验');
      expect(quizSpy).toHaveBeenCalledTimes(1);
      expect(reloadSpy).not.toHaveBeenCalled();

      const errorCard = wrapper.find('.async-view-error[role="alert"]');
      expect(errorCard.exists()).toBe(true);
      expect(errorCard.find('.async-view-error-title').text()).toContain('测验');
      expect(errorCard.find('.async-view-error-title').text()).toContain('无法加载');

      await wrapper.find('.locale-toggle-btn').trigger('click');
      await flushPromises();
      expect(wrapper.find('.async-view-error-title').text()).toContain('Quiz');

      // Switch back to zh-CN, navigate away (clears quiz error state), then return -> shows QuizSkeleton after delay.
      await wrapper.find('.locale-toggle-btn').trigger('click');
      await switchView(wrapper, '今日');
      expect(wrapper.find('.async-view-error').exists()).toBe(false);

      const quizNav = wrapper
        .findAll('.primary-nav .nav-link')
        .find((b) => b.text().trim() === '测验')!;
      await quizNav.trigger('click');
      await flushPromises();
      expect(quizSpy).toHaveBeenCalledTimes(2);
      expect(wrapper.find('.quiz-skeleton').exists()).toBe(false);

      await vi.advanceTimersByTimeAsync(160);
      await flushPromises();
      const skeleton = wrapper.find('.quiz-skeleton');
      expect(skeleton.exists()).toBe(true);
      expect(skeleton.attributes('aria-busy')).toBe('true');
      expect(skeleton.attributes('aria-label')).toBe('正在加载词汇测验');
      expect(skeleton.attributes('tab')).toBeUndefined();

      resolveQuiz(await originalLoadQuiz());
      await settle();
      expect(wrapper.find('.quiz-stage').exists()).toBe(true);
      expect(wrapper.find('.quiz-skeleton').exists()).toBe(false);
      wrapper.unmount();
    });
  });

  describe('explore flashcard 3d flip targets', () => {
    it('flips on front headword and back headword clicks while keeping ipa and queue buttons isolated', async () => {
      const wrapper = mount(App);
      await settle();

      await switchView(wrapper, '词库');
      const modeBtns = wrapper.findAll('.explore-mode-seg .seg-btn');
      expect(modeBtns).toHaveLength(2);
      await modeBtns[1]!.trigger('click');
      await settle();

      const card = wrapper.find('.flashcard-3d-body');
      expect(card.exists()).toBe(true);
      expect(card.classes()).not.toContain('is-flipped');

      // Clicking IPA pronunciation button does NOT flip the card
      const ipaBtn = wrapper.find('.flashcard-face-front .ipa-btn');
      if (ipaBtn.exists()) {
        await ipaBtn.trigger('click');
        expect(card.classes()).not.toContain('is-flipped');
      }

      // Clicking front ipa-row container or headword flips to back
      await wrapper.find('.flashcard-face-front .flashcard-headword').trigger('click');
      expect(card.classes()).toContain('is-flipped');

      // Clicking QueueToggleButton on the back face does NOT flip back
      await wrapper.find('.flashcard-face-back .btn-queue-morph').trigger('click');
      expect(card.classes()).toContain('is-flipped');

      // Clicking back-face headword flips cleanly back to front
      await wrapper.find('.flashcard-face-back .headword').trigger('click');
      expect(card.classes()).not.toContain('is-flipped');

      wrapper.unmount();
    });
  });

  describe('calendar modal keyboard isolation and focus management', () => {
    it('blocks / and quiz 1-4/Enter behind the open calendar modal while preserving Escape and outside-quiz c', async () => {
      const wrapper = mount(App, {attachTo: document.body});
      await settle();

      // Today view: '/' must NOT leave for Explore while calendar modal is open; 'c' still closes it.
      await wrapper.find('#top-calendar-btn').trigger('click');
      await settle();
      expect(wrapper.find('.cal-modal-backdrop').exists()).toBe(true);

      window.dispatchEvent(new KeyboardEvent('keydown', {key: '/', cancelable: true}));
      await settle();
      expect(window.location.search).toBe('');
      expect(wrapper.find('.cal-modal-backdrop').exists()).toBe(true);

      window.dispatchEvent(new KeyboardEvent('keydown', {key: 'c', cancelable: true}));
      await settle();
      expect(wrapper.find('.cal-modal-backdrop').exists()).toBe(false);

      // Quiz view: '/' and 1-4/Enter must NOT act on the quiz behind the open calendar modal.
      await switchView(wrapper, '测验');
      await settle();
      await wrapper.find('.quiz-start-btn').trigger('click');
      await settle();
      expect(wrapper.find('.quiz-prompt-word').text()).toBe('harbor');
      expect(wrapper.find('.quiz-option-btn.is-revealed').exists()).toBe(false);

      await wrapper.find('#top-calendar-btn').trigger('click');
      await settle();
      expect(wrapper.find('.cal-modal-backdrop').exists()).toBe(true);

      window.dispatchEvent(new KeyboardEvent('keydown', {key: '/', cancelable: true}));
      await settle();
      expect(window.location.search).toBe('?view=quiz');
      expect(wrapper.find('.cal-modal-backdrop').exists()).toBe(true);

      // 'c' stays a no-op inside Quiz even when the dialog is open.
      window.dispatchEvent(new KeyboardEvent('keydown', {key: 'c', cancelable: true}));
      await settle();
      expect(wrapper.find('.cal-modal-backdrop').exists()).toBe(true);

      // Keys 1-4 must not answer the question behind the open dialog.
      window.dispatchEvent(new KeyboardEvent('keydown', {key: '1', cancelable: true}));
      await settle();
      expect(wrapper.find('.quiz-option-btn.is-revealed').exists()).toBe(false);

      // Closing with Escape re-enables quiz shortcuts.
      window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', cancelable: true}));
      await settle();
      expect(wrapper.find('.cal-modal-backdrop').exists()).toBe(false);

      window.dispatchEvent(new KeyboardEvent('keydown', {key: '1', cancelable: true}));
      await settle();
      expect(wrapper.find('.quiz-option-btn.is-revealed').exists()).toBe(true);

      // Open calendar modal again while revealed: Enter and 1-4 must NOT advance or toggle details.
      await wrapper.find('#top-calendar-btn').trigger('click');
      await settle();
      expect(document.activeElement?.id).toBe('edition-calendar-heading');

      window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', cancelable: true}));
      await settle();
      expect(wrapper.find('.quiz-prompt-word').text()).toBe('harbor');

      window.dispatchEvent(new KeyboardEvent('keydown', {key: '3', cancelable: true}));
      await settle();
      expect(wrapper.findAll('.quiz-option-card')[2]!.find('.quiz-option-detail').exists()).toBe(false);

      wrapper.unmount();
    });

    it('marks background chrome inert and aria-hidden and traps Tab / Shift+Tab inside the calendar dialog', async () => {
      const wrapper = mount(App, {attachTo: document.body});
      await settle();

      const header = wrapper.find('header.topbar');
      const main = wrapper.find('main.page-container');
      const footer = wrapper.find('footer.site-footer');

      expect(header.attributes('inert')).toBeUndefined();
      expect(main.attributes('inert')).toBeUndefined();
      expect(footer.attributes('inert')).toBeUndefined();

      await wrapper.find('#top-calendar-btn').trigger('click');
      await settle();

      expect(header.attributes('inert')).toBeDefined();
      expect(header.attributes('aria-hidden')).toBe('true');
      expect(main.attributes('inert')).toBeDefined();
      expect(main.attributes('aria-hidden')).toBe('true');
      expect(footer.attributes('inert')).toBeDefined();
      expect(footer.attributes('aria-hidden')).toBe('true');

      const firstTabbable = wrapper.find('.cal-mode-seg .seg-btn.is-active').element as HTMLElement;
      const lastTabbable = wrapper.find('.tearoff-open-btn').element as HTMLElement;
      expect(document.activeElement?.id).toBe('edition-calendar-heading');

      // Shift+Tab from heading wraps to last visible tabbable inside the dialog (not inert wordlist layer).
      const shiftFromHeading = new KeyboardEvent('keydown', {
        key: 'Tab',
        shiftKey: true,
        cancelable: true,
      });
      window.dispatchEvent(shiftFromHeading);
      expect(shiftFromHeading.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(lastTabbable);

      // Tab from last tabbable wraps to first tabbable inside the dialog.
      const tabFromLast = new KeyboardEvent('keydown', {key: 'Tab', cancelable: true});
      window.dispatchEvent(tabFromLast);
      expect(tabFromLast.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(firstTabbable);

      // Shift+Tab from first tabbable wraps back to last tabbable.
      const shiftFromFirst = new KeyboardEvent('keydown', {
        key: 'Tab',
        shiftKey: true,
        cancelable: true,
      });
      window.dispatchEvent(shiftFromFirst);
      expect(shiftFromFirst.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(lastTabbable);

      // Escape closes modal and removes inert / aria-hidden from background.
      window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', cancelable: true}));
      await settle();
      expect(header.attributes('inert')).toBeUndefined();
      expect(header.attributes('aria-hidden')).toBeUndefined();
      expect(main.attributes('inert')).toBeUndefined();
      expect(main.attributes('aria-hidden')).toBeUndefined();
      expect(footer.attributes('inert')).toBeUndefined();
      expect(footer.attributes('aria-hidden')).toBeUndefined();

      wrapper.unmount();
    });

    it('restores focus to the previously focused element when opened and closed with c/Escape', async () => {
      const wrapper = mount(App, {attachTo: document.body});
      await settle();

      const quizCta = wrapper.find('.word-quiz-btn').element as HTMLButtonElement;
      quizCta.focus();
      expect(document.activeElement).toBe(quizCta);

      window.dispatchEvent(new KeyboardEvent('keydown', {key: 'c', cancelable: true}));
      await settle();
      expect(document.activeElement?.id).toBe('edition-calendar-heading');

      window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', cancelable: true}));
      await settle();
      expect(document.activeElement).toBe(quizCta);

      wrapper.unmount();
    });

    it('moves focus to the new view heading instead of document.body when picking a word closes the dialog', async () => {
      const wrapper = mount(App, {attachTo: document.body});
      await settle();

      await wrapper.find('#top-calendar-btn').trigger('click');
      await settle();
      const openDetailsBtn = wrapper.find('.tearoff-open-btn');
      (openDetailsBtn.element as HTMLButtonElement).focus();
      await openDetailsBtn.trigger('click');
      await settle();

      expect(wrapper.find('.cal-modal-backdrop').exists()).toBe(false);
      expect(window.location.search).toBe('?view=explore&word=serendipity');
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).toBe(wrapper.find('main h1').element);

      wrapper.unmount();
    });

    it('closes open help tips when opening the calendar so Escape closes only the dialog without jumping focus to the tip', async () => {
      const wrapper = mount(App, {attachTo: document.body});
      await settle();

      const tipBtn = wrapper.find('.help-tip-btn');
      expect(tipBtn.exists()).toBe(true);
      // Closed tip has no dangling aria-controls.
      expect(tipBtn.attributes('aria-controls')).toBeUndefined();

      await tipBtn.trigger('click');
      await settle();
      expect(wrapper.find('.help-tip-popover').exists()).toBe(true);

      // Click the non-focusable popover (activeElement falls to body), then press 'c'.
      (tipBtn.element as HTMLButtonElement).blur();
      window.dispatchEvent(new KeyboardEvent('keydown', {key: 'c', cancelable: true}));
      await settle();

      expect(wrapper.find('.cal-modal-backdrop').exists()).toBe(true);
      expect(wrapper.find('.help-tip-popover').exists()).toBe(false);

      // Escape closes the calendar and restores focus to #top-calendar-btn (not .help-tip-btn).
      document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}));
      await settle();

      expect(wrapper.find('.cal-modal-backdrop').exists()).toBe(false);
      expect(document.activeElement).toBe(wrapper.find('#top-calendar-btn').element);

      wrapper.unmount();
    });

    it('restores focus on Today Retry (fail again, success to page heading, and respects opening calendar)', async () => {
      let dailyCall = 0;
      let resolveDaily: ((resp: Response) => void) | null = null;
      overrideFetch((url) => {
        if (url === '/api/v1/daily.json') {
          dailyCall += 1;
          if (dailyCall === 1) {
            return Promise.resolve(jsonResponse({detail: 'boom'}, 500));
          }
          return new Promise<Response>((resolve) => {
            resolveDaily = resolve;
          });
        }
        return undefined;
      });

      const wrapper = mount(App, {attachTo: document.body});
      try {
        await settle();

        // 1. Retry fails again -> focus lands on the new Retry button.
        const retry1 = wrapper.get<HTMLButtonElement>('.alert-retry');
        retry1.element.focus();
        await retry1.trigger('click');
        resolveDaily!(jsonResponse({detail: 'boom again'}, 500));
        resolveDaily = null;
        await settle();
        const retry2 = wrapper.get<HTMLButtonElement>('.alert-retry');
        expect(document.activeElement).toBe(retry2.element);

        // 2. Opening calendar while Retry is in flight keeps focus inside the calendar.
        await retry2.trigger('click');
        window.dispatchEvent(new KeyboardEvent('keydown', {key: 'c', cancelable: true}));
        await settle();
        expect(document.activeElement?.id).toBe('edition-calendar-heading');
        resolveDaily!(jsonResponse({detail: 'boom 3'}, 500));
        resolveDaily = null;
        await settle();
        expect(document.activeElement?.id).toBe('edition-calendar-heading');

        // Close calendar, then retry and succeed -> focus moves to main h1.
        window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', cancelable: true}));
        await settle();
        const retry3 = wrapper.get<HTMLButtonElement>('.alert-retry');
        retry3.element.focus();
        await retry3.trigger('click');
        resolveDaily!(jsonResponse(MOCK_DAILY));
        resolveDaily = null;
        await settle();
        expect(wrapper.find('.headword').text()).toBe('serendipity');
        expect(document.activeElement).toBe(wrapper.find('main h1').element);
      } finally {
        wrapper.unmount();
      }
    });

    it('restores focus on AsyncViewError Retry when a lazy tab fails again and when it recovers', async () => {
      const originalLoadDocs = asyncViewRuntime.loadDocsView;
      let docsAttempt = 0;
      const loadSpy = vi.spyOn(asyncViewRuntime, 'loadDocsView').mockImplementation(async () => {
        docsAttempt += 1;
        if (docsAttempt <= 2) {
          throw new Error('chunk failed');
        }
        return originalLoadDocs();
      });

      const wrapper = mount(App, {attachTo: document.body});
      try {
        await settle();
        await switchView(wrapper, '文档');
        await settle();

        // 1. Retry fails again -> focus moves to the new AsyncViewError Retry button.
        const retry1 = wrapper.get<HTMLButtonElement>('.async-view-error button.btn-primary');
        retry1.element.focus();
        await retry1.trigger('click');
        await settle();
        const retry2 = wrapper.get<HTMLButtonElement>('.async-view-error button.btn-primary');
        expect(document.activeElement).toBe(retry2.element);

        // 2. Retry succeeds -> focus moves to main h1.
        await retry2.trigger('click');
        await settle();
        expect(wrapper.find('.async-view-error').exists()).toBe(false);
        expect(document.activeElement).toBe(wrapper.find('main h1').element);
      } finally {
        wrapper.unmount();
        loadSpy.mockRestore();
      }
    });

    it('does not arm or keep focus restore on the sibling Reload button inside AsyncViewError', async () => {
      const originalLoadDocs = asyncViewRuntime.loadDocsView;
      let docsAttempt = 0;
      let rejectRetry: ((err: Error) => void) | null = null;
      const loadSpy = vi.spyOn(asyncViewRuntime, 'loadDocsView').mockImplementation(() => {
        docsAttempt += 1;
        if (docsAttempt === 1) {
          return Promise.reject(new Error('chunk failed'));
        }
        if (docsAttempt === 2) {
          return new Promise<Awaited<ReturnType<typeof originalLoadDocs>>>((_resolve, reject) => {
            rejectRetry = reject;
          });
        }
        return originalLoadDocs();
      });

      const wrapper = mount(App, {attachTo: document.body});
      try {
        await settle();
        await switchView(wrapper, '文档');
        await settle();

        const retryBtn = wrapper.get<HTMLButtonElement>('.async-view-error button.btn-primary');
        const reloadBtn = wrapper.get<HTMLButtonElement>('.async-view-error button.btn-secondary');
        retryBtn.element.focus();
        // Dispatch click synchronously so Reload is still mounted when focus moves to it.
        retryBtn.element.dispatchEvent(new MouseEvent('click', {bubbles: true}));
        reloadBtn.element.focus();
        expect(document.activeElement).toBe(reloadBtn.element);
        await flushPromises();

        rejectRetry!(new Error('chunk failed again'));
        rejectRetry = null;
        await settle();

        const retryBtn2 = wrapper.get<HTMLButtonElement>('.async-view-error button.btn-primary');
        // Focus must NOT have been pulled back onto the Retry button.
        expect(document.activeElement).not.toBe(retryBtn2.element);

        // Similarly, when focus sits on Reload and Retry is clicked without focusing Retry,
        // recovery must NOT arm on the error card and steal focus to h1.
        const reloadBtn2 = wrapper.get<HTMLButtonElement>('.async-view-error button.btn-secondary');
        reloadBtn2.element.focus();
        await retryBtn2.trigger('click');
        await settle();
        expect(wrapper.find('.async-view-error').exists()).toBe(false);
        expect(document.activeElement).not.toBe(wrapper.find('main h1').element);
      } finally {
        wrapper.unmount();
        loadSpy.mockRestore();
      }
    });

    it('moves focus to main h1 when an in-page CTA switches views while keeping focus on top nav clicks', async () => {
      const wrapper = mount(App, {attachTo: document.body});
      try {
        await settle();

        // 1. Clicking a top nav tab keeps focus on that nav button.
        const exploreNavBtn = wrapper
          .findAll('#desktop-primary-nav .nav-link')
          .find((btn) => btn.text().includes('词库'))!;
        (exploreNavBtn.element as HTMLButtonElement).focus();
        await exploreNavBtn.trigger('click');
        await settle();
        expect(document.activeElement).toBe(exploreNavBtn.element);

        // 2. Activating the WordCard Quiz button inside <main> moves focus to main h1 instead of body.
        const wordQuizBtn = wrapper.get<HTMLButtonElement>('.word-quiz-btn');
        wordQuizBtn.element.focus();
        await wordQuizBtn.trigger('click');
        await settle();
        expect(document.activeElement).toBe(wrapper.find('main h1').element);
      } finally {
        wrapper.unmount();
      }
    });
  });
});
