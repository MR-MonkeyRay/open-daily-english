/**
 * @fileoverview Unit tests for `DocsView.vue` and `CodeBlock.vue` covering
 * endpoint specs, syntax highlighting, ARIA tab keyboard navigation, clipboard
 * fallback / failure state, and TOC bottom-of-page activation.
 */

import {flushPromises, mount} from '@vue/test-utils';
import hljs from 'highlight.js/lib/core';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {initLocalePreference, LOCALE_STORAGE_KEY, setLocale} from '../composables/i18n';
import {isQuizQuestion} from '../composables/quiz_validation';
import CodeBlock from './CodeBlock.vue';
import DocsView from './DocsView.vue';

describe('DocsView.vue', () => {
  const originalClipboard = navigator.clipboard;
  const originalExecCommand = document.execCommand;

  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    Object.defineProperty(navigator, 'languages', {configurable: true, value: ['zh-CN']});
    Object.defineProperty(navigator, 'language', {configurable: true, value: 'zh-CN'});
    initLocalePreference();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: originalClipboard,
    });
    document.execCommand = originalExecCommand;
  });

  it('lists all 10 endpoints including quiz, fuzzy search, calendar, and stats and matches backend JSON fields', async () => {
    const wrapper = mount(DocsView);

    const cards = wrapper.findAll('.endpoint-card');
    expect(cards).toHaveLength(10);
    expect(cards.map((c) => c.attributes('id'))).toEqual([
      'ep-daily',
      'ep-history',
      'ep-calendar',
      'ep-words-random',
      'ep-quiz',
      'ep-quotes-random',
      'ep-dictionary-search',
      'ep-dictionary',
      'ep-meta',
      'ep-stats',
    ]);
    expect(wrapper.text()).toContain('10 个只读接口，点击查看参数和示例。');
    expect(wrapper.find('#ep-calendar').text()).toContain('/api/v1/daily/calendar');
    expect(wrapper.find('#ep-quiz').text()).toContain('/api/v1/quiz');
    expect(wrapper.find('#ep-stats').text()).toContain('/api/v1/stats');

    setLocale('en');
    await flushPromises();
    expect(wrapper.text()).toContain('10 read-only endpoints. Click one for parameters and examples.');

    // Expand fuzzy search endpoint
    const searchCard = wrapper.find('#ep-dictionary-search');
    expect(searchCard.exists()).toBe(true);
    await searchCard.find('.endpoint-card-trigger').trigger('click');
    await flushPromises();
    expect(searchCard.text()).toContain('q');
    expect(searchCard.text()).toContain('string (≥3 ASCII letters, ≤64 code points)');
    expect(searchCard.text()).toContain('at least 3 ASCII letters and at most 64 Unicode code points after trimming, otherwise 400');
    expect(searchCard.text()).toContain('limit');
    expect(searchCard.text()).toContain('ipa_variant');
    expect(searchCard.find('.code-viewer-sample code.hljs.language-bash').exists()).toBe(true);
    expect(searchCard.find('.code-viewer-sample').text()).toContain('/api/v1/dictionary?q=ser');

    // Expand /api/v1/meta and verify JSON response schema alignment
    const metaCard = wrapper.find('#ep-meta');
    await metaCard.find('.endpoint-card-trigger').trigger('click');
    await flushPromises();
    await metaCard.find('#ep-meta-tab-response').trigger('click');
    await flushPromises();

    const metaCode = metaCard.find('.code-viewer-sample code.hljs.language-json');
    expect(metaCode.exists()).toBe(true);
    const metaText = metaCode.text();
    expect(metaText).toContain('"formats"');
    expect(metaText).not.toContain('"supported_formats"');
    expect(metaText).toMatch(/"version": "v\d+\.\d+\.\d+"/);
    expect(metaText).toContain('"service": "open-daily-english"');
    expect(metaText).toContain('"cefr_levels"');
    expect(metaText).toContain('"attributions"');

    // Verify /api/v1/quotes/random request aligns with JSON response (no format=text)
    const quotesCard = wrapper.find('#ep-quotes-random');
    await quotesCard.find('.endpoint-card-trigger').trigger('click');
    await flushPromises();
    expect(quotesCard.find('.code-viewer-sample').text()).not.toContain('format=text');
    expect(quotesCard.find('.common-params-summary').text()).not.toContain('conditional');

    // Expand /api/v1/stats and verify params, cache note, and contract response in both locales
    const statsCard = wrapper.find('#ep-stats');
    expect(statsCard.exists()).toBe(true);
    await statsCard.find('.endpoint-card-trigger').trigger('click');
    await flushPromises();
    expect(statsCard.text()).toContain('range');
    expect(statsCard.text()).toContain('7d');
    expect(statsCard.text()).toContain('format');
    expect(statsCard.text()).toContain('cached 5 min');
    expect(statsCard.text()).toContain('ETag/304');
    expect(statsCard.text()).toContain('not counted itself');
    expect(statsCard.text()).toContain('/api/v1/quiz');
    expect(statsCard.find('.code-viewer-sample').text()).toContain('/api/v1/stats.yaml?range=30d');

    await statsCard.find('#ep-stats-tab-response').trigger('click');
    await flushPromises();
    const statsCode = statsCard.find('.code-viewer-sample code.hljs.language-json').text();
    expect(statsCode).toContain('"daily_pool_word_count"');
    expect(statsCode).toContain('"refresh_interval_seconds"');
    expect(statsCode).toContain('"hour_of_day"');
    expect(statsCode).toContain('"hot_words"');
    expect(statsCode).toContain('"previous_start"');
    expect(statsCode).toContain('"previous_end"');

    // Verify internal mathematical consistency and sorting invariants of the /api/v1/stats sample.
    const parsedStats = JSON.parse(statsCode) as {
      data: {
        corpus: Record<string, unknown>;
        usage: {
          today_requests: number;
          summary: {
            range: string;
            total_requests: number;
            previous_total_requests: number;
            previous_start: string;
            previous_end: string;
            series: Array<{t: string; count: number | null}>;
            hour_of_day: number[];
            by_endpoint: Array<{name: string; count: number}>;
            by_format: Array<{name: string; count: number}>;
            hot_filters: {
              cefr: Array<{name: string; count: number}>;
              tags: Array<{name: string; count: number}>;
            };
            hot_words: Array<{name: string; count: number; cefr: string | null}>;
          };
        };
      };
    };
    const {corpus, usage} = parsedStats.data;
    const {summary} = usage;
    expect(summary.range).toBe('7d');
    expect(summary.series).toHaveLength(7);
    expect(summary.series.every((pt) => pt.count !== null)).toBe(true);
    expect(summary.series.reduce((acc, pt) => acc + (pt.count ?? 0), 0)).toBe(summary.total_requests);
    expect(summary.series[summary.series.length - 1]!.count).toBe(usage.today_requests);
    expect(summary.hour_of_day).toHaveLength(24);
    expect(summary.hour_of_day.reduce((a, b) => a + b, 0)).toBe(summary.total_requests);
    expect(summary.by_endpoint.reduce((a, b) => a + b.count, 0)).toBe(summary.total_requests);
    expect(summary.by_format.reduce((a, b) => a + b.count, 0)).toBe(summary.total_requests);
    expect(summary.previous_start).toBe('2026-11-23T00:00:00+08:00');
    expect(summary.previous_end).toBe('2026-11-29T10:30:00+08:00');

    const assertSortedDesc = (items: Array<{name: string; count: number}>) => {
      for (let i = 1; i < items.length; i += 1) {
        const prev = items[i - 1]!;
        const curr = items[i]!;
        expect(prev.count > curr.count || (prev.count === curr.count && prev.name <= curr.name)).toBe(true);
      }
    };
    for (const key of [
      'cefr_levels',
      'pos_list',
      'tags',
      'quote_categories',
      'ngsl_tiers',
      'collins_stars',
      'word_length_buckets',
    ]) {
      assertSortedDesc(corpus[key] as Array<{name: string; count: number}>);
    }
    const sumCounts = (items: Array<{count: number}>) => items.reduce((a, b) => a + b.count, 0);
    expect(sumCounts(corpus['ngsl_tiers'] as Array<{count: number}>)).toBe(corpus['word_count']);
    expect(sumCounts(corpus['collins_stars'] as Array<{count: number}>)).toBe(corpus['word_count']);
    expect(sumCounts(corpus['word_length_buckets'] as Array<{count: number}>)).toBe(corpus['word_count']);
    expect(sumCounts(corpus['quote_categories'] as Array<{count: number}>)).toBe(corpus['quote_count']);
    assertSortedDesc(summary.by_endpoint);
    assertSortedDesc(summary.by_format);
    assertSortedDesc(summary.hot_filters.cefr);
    assertSortedDesc(summary.hot_filters.tags);
    assertSortedDesc(summary.hot_words);
    expect(summary.hot_words.every((w) => w.count >= 5)).toBe(true);
    expect(summary.hot_filters.cefr.every((c) => c.count >= 5)).toBe(true);
    expect(summary.hot_filters.tags.every((t) => t.count >= 5)).toBe(true);

    setLocale('zh-CN');
    await flushPromises();
    expect(searchCard.text()).toContain('去首尾空白后至少含 3 个 ASCII 字母、至多 64 个 Unicode 码点，否则返回 400');
    expect(statsCard.text()).toContain('公开统计（缓存 5 分钟）');
    expect(statsCard.text()).toContain('仅接受 range 与 format；缓存 5 分钟并支持 ETag/304，自身不计入统计。');
    expect(statsCard.text()).toContain('/api/v1/quiz');
    expect(quotesCard.find('.common-params-summary').text()).not.toContain('条件请求');

    wrapper.unmount();
  });

  it('documents GET /api/v1/quiz with all parameters, JSON-only cURL/Fetch/Python examples, privacy/caching notes, and the 409 error row', async () => {
    const wrapper = mount(DocsView);

    const quizCard = wrapper.find('#ep-quiz');
    expect(quizCard.exists()).toBe(true);
    expect(quizCard.text()).toContain('/api/v1/quiz');
    await quizCard.find('.endpoint-card-trigger').trigger('click');
    await flushPromises();

    // All 8 parameters from docs/api.md §4.11 are documented and format is JSON only.
    const paramNames = quizCard.findAll('.param-code').map((el) => el.text());
    expect(paramNames).toEqual(['seed', 'revision', 'diff', 'tag', 'offset', 'count', 'word', 'format']);
    expect(quizCard.find('.common-params-details').exists()).toBe(false);
    expect(quizCard.text()).toContain('no-store');
    expect(quizCard.text()).not.toContain('Cache-Control');
    expect(quizCard.text()).toContain('localStorage');
    expect(quizCard.text()).toContain('/api/v1/stats');
    expect(quizCard.text()).toContain('8 个参数');
    expect(quizCard.text()).toContain('zk,gk,cet4,cet6,ky,kaoyan,ielts,toefl,gre');
    expect(quizCard.text()).toContain('空项（如 cet4,）');
    expect(quizCard.text()).toContain('400 Invalid Query Parameter');
    expect(quizCard.text()).toContain('听音选义');
    expect(quizCard.text()).toContain('跳过已掌握错词');

    // Request tab provides JSON-only examples for both modes (random with diff/tag + review matching response words) in cURL, Fetch, and Python.
    const assertJsonOnlyBothModes = (sampleText: string) => {
      expect(sampleText).toContain('/api/v1/quiz');
      expect(sampleText).toContain('diff=3&tag=cet4,cet6&count=3');
      expect(sampleText).toContain('harbor');
      expect(sampleText).toContain('Xerox');
      expect(sampleText).toContain('zyzzyvas');
      expect(sampleText).toContain('the');
      expect(sampleText).not.toMatch(/\.(md|yaml|yml|csv|svg|txt|xml|js)\b/);
    };

    expect(quizCard.find('.code-viewer-sample code.hljs.language-bash').exists()).toBe(true);
    assertJsonOnlyBothModes(quizCard.find('.code-viewer-sample').text());

    await quizCard.find('[data-sample-lang="fetch"]').trigger('click');
    await flushPromises();
    expect(quizCard.find('.code-viewer-sample code.hljs.language-javascript').exists()).toBe(true);
    assertJsonOnlyBothModes(quizCard.find('.code-viewer-sample').text());

    await quizCard.find('[data-sample-lang="python"]').trigger('click');
    await flushPromises();
    expect(quizCard.find('.code-viewer-sample code.hljs.language-python').exists()).toBe(true);
    assertJsonOnlyBothModes(quizCard.find('.code-viewer-sample').text());

    // Response tab offers valid, internally consistent JSON for both random and review modes.
    await quizCard.find('#ep-quiz-tab-response').trigger('click');
    await flushPromises();
    const randomResp = JSON.parse(quizCard.find('.code-viewer-sample code.hljs.language-json').text()) as {
      data: {
        questions: unknown[];
        page: {offset: number; next_offset: number | null; candidate_total: number; skipped: number};
      };
      meta: {revision: string; count?: number};
    };
    expect(randomResp.data.questions.length).toBeGreaterThan(0);
    expect(randomResp.data.questions.every((q) => isQuizQuestion(q))).toBe(true);
    expect(randomResp.meta.count).toBe(randomResp.data.questions.length);
    const scanned = randomResp.data.questions.length + randomResp.data.page.skipped;
    expect(randomResp.data.page.offset + scanned).toBe(randomResp.data.page.next_offset);
    expect(randomResp.data.page.next_offset).toBe(3);
    expect(randomResp.meta.revision).toBe('q1.42');
    expect(quizCard.text()).toContain("Legge's Analects via Standard Ebooks");

    await quizCard.find('[data-response-variant="review"]').trigger('click');
    await flushPromises();
    const reviewResp = JSON.parse(quizCard.find('.code-viewer-sample code.hljs.language-json').text()) as {
      data: {
        questions: Array<{prompt: {word: string}}>;
        unavailable: Array<{word: string; reason: string}>;
      };
      meta: {revision: string; count?: number};
    };
    expect(reviewResp.data.questions.length).toBeGreaterThan(0);
    expect(reviewResp.data.questions.every((q) => isQuizQuestion(q))).toBe(true);
    expect(reviewResp.meta.count).toBe(reviewResp.data.questions.length);
    expect(quizCard.text()).toContain("Legge's Analects via Standard Ebooks");
    expect([
      ...reviewResp.data.questions.map((q) => q.prompt.word),
      ...reviewResp.data.unavailable.map((u) => u.word),
    ]).toEqual(['harbor', 'Xerox', 'zyzzyvas', 'the']);
    expect(reviewResp.data.unavailable.map((u) => u.reason)).toEqual([
      'not_in_core',
      'word_not_found',
      'not_enough_options',
    ]);
    expect(reviewResp.meta.revision).toBe('q1.42');

    // Error table includes 409 Quiz Revision Changed and quiz 400 titles in both locales.
    const row400 = wrapper.findAll('#errors tbody tr').find((row) => row.find('.http-code-badge').text() === '400');
    expect(row400).toBeDefined();
    expect(row400!.text()).toContain('Invalid Diff Parameter');
    expect(row400!.text()).toContain('Invalid Count Parameter');
    expect(row400!.text()).toContain('Unsupported Format');

    const row409 = wrapper.findAll('#errors tbody tr').find((row) => row.find('.http-code-badge').text() === '409');
    expect(row409).toBeDefined();
    expect(row409!.text()).toContain('Quiz Revision Changed');
    expect(row409!.text()).toContain('offset=0');
    expect(row409!.text()).toContain('revision');

    setLocale('en');
    await flushPromises();
    expect(quizCard.text()).toContain('8 params');
    expect(quizCard.text()).toContain('JSON only');
    expect(quizCard.text()).toContain('localStorage');
    expect(quizCard.text()).toContain('Exam word-list codes zk,gk,cet4,cet6,ky,kaoyan,ielts,toefl,gre');
    expect(quizCard.text()).toContain('empty items (as in cet4,)');
    expect(quizCard.text()).toContain('Listening');
    expect(quizCard.text()).toContain('Skip mastered words');
    expect(quizCard.text()).toContain('Replace all');
    expect(row409!.text()).toContain('Quiz Revision Changed');
    expect(row409!.text()).toContain('restart the deck with a new seed from offset=0 and no revision');
    expect(row409!.text()).toContain('resend the same words without revision');

    wrapper.unmount();
  });

  it('documents both gateway rate-limit tiers and RFC 9457 429 sample in zh-CN and en', async () => {
    const wrapper = mount(DocsView);
    const limits = wrapper.find('#limits');
    const cardPairs = () =>
      limits.findAll('.limit-metric').map((tile) => [tile.find('dt').text(), tile.find('dd').text()]);

    // zh-CN cards pair each label with its exact limit value
    expect(cardPairs()).toEqual([
      ['常规速率 · 突发', '25/s · 50'],
      ['搜索速率 · 突发', '5/s · 10'],
      ['超限状态码', 'HTTP 429'],
      ['重试等待头', 'Retry-After'],
    ]);
    const desc = limits.find('.limit-card-desc');
    expect(desc.text()).toBe('搜索限速只用于 /api/v1/dictionary；查词 /api/v1/dictionary/{word}、其他接口和探针按常规限速。超限返回 429，带 Retry-After 与 X-Request-ID。');

    // 429 sample remains RFC 9457 with Retry-After: 1
    const sample429 = limits.find('.limit-sample-details .code-viewer-card').text();
    expect(sample429).toContain('HTTP/1.1 429 Too Many Requests');
    expect(sample429).toContain('Content-Type: application/problem+json');
    expect(sample429).toContain('Retry-After: 1');
    expect(sample429).toContain('"status": 429');
    expect(sample429).toContain('"title": "Too Many Requests"');

    // en cards pair each label with its exact limit value
    setLocale('en');
    await flushPromises();
    expect(cardPairs()).toEqual([
      ['API rate · burst', '25/s · 50'],
      ['Search rate · burst', '5/s · 10'],
      ['Exceeded status', 'HTTP 429'],
      ['Backoff header', 'Retry-After'],
    ]);
    expect(desc.text()).toBe('The search limit applies only to /api/v1/dictionary; lookups (/api/v1/dictionary/{word}), other endpoints and probes use the standard limit. Over the limit you get 429 with Retry-After and X-Request-ID.');

    // Consumer-focused docs omit probe paths and server config keys
    expect(wrapper.text()).not.toContain('/livez');
    expect(wrapper.text()).not.toContain('/readyz');
    expect(wrapper.text()).not.toContain('server.host');
    expect(wrapper.text()).not.toContain('query_timeout');

    wrapper.unmount();
  });

  it('documents every 503 problem title and its localized trigger', async () => {
    const wrapper = mount(DocsView);
    const row503 = wrapper.findAll('#errors tbody tr').find((row) => row.find('.http-code-badge').text() === '503');

    expect(row503).toBeDefined();
    expect(row503!.text()).toContain('Database Unavailable / Dataset Not Ready / Snapshot Not Ready');
    expect(row503!.text()).toContain('数据库不可用、词库尚未就绪或快照尚未加载');

    setLocale('en');
    await flushPromises();
    expect(row503!.text()).toContain('Database Unavailable / Dataset Not Ready / Snapshot Not Ready');
    expect(row503!.text()).toContain('Database unavailable, dataset not ready, or snapshot not loaded');

    wrapper.unmount();
  });

  it('implements complete ARIA tabs with roving tabindex and keyboard navigation on endpoint samples', async () => {
    const wrapper = mount(DocsView, {attachTo: document.body});
    const dailyCard = wrapper.find('#ep-daily');

    await dailyCard.find('.endpoint-card-trigger').trigger('click');
    await flushPromises();

    const quickTablist = wrapper.find('.code-tabs[role="tablist"]');
    const quickCurlTab = quickTablist.find('#quickstart-tab-curl');
    expect(quickCurlTab.attributes('aria-controls')).toBe('quickstart-code-panel');
    const quickPanel = wrapper.find('#quickstart-code-panel');
    expect(quickPanel.element.tagName).toBe('PRE');
    expect(quickPanel.attributes('role')).toBe('tabpanel');
    expect(quickPanel.attributes('aria-labelledby')).toBe('quickstart-tab-curl');
    const sampleTablist = dailyCard.find('.sample-switch-bar[role="tablist"]');
    expect(sampleTablist.attributes('aria-label')).toBe('请求与响应样例');
    expect(sampleTablist.attributes('aria-label')).not.toBe(quickTablist.attributes('aria-label'));

    const reqTab = dailyCard.find('#ep-daily-tab-request');
    const respTab = dailyCard.find('#ep-daily-tab-response');
    const panel = dailyCard.find('#ep-daily-sample-panel');

    expect(reqTab.attributes('aria-selected')).toBe('true');
    expect(reqTab.attributes('tabindex')).toBe('0');
    expect(reqTab.attributes('aria-controls')).toBe('ep-daily-sample-panel');
    expect(respTab.attributes('aria-selected')).toBe('false');
    expect(respTab.attributes('tabindex')).toBe('-1');
    expect(panel.attributes('role')).toBe('tabpanel');
    expect(panel.attributes('aria-labelledby')).toBe('ep-daily-tab-request');

    // ArrowRight moves selection and focus to Response tab
    await reqTab.trigger('keydown', {key: 'ArrowRight'});
    await flushPromises();
    expect(respTab.attributes('aria-selected')).toBe('true');
    expect(respTab.attributes('tabindex')).toBe('0');
    expect(reqTab.attributes('tabindex')).toBe('-1');
    expect(panel.attributes('aria-labelledby')).toBe('ep-daily-tab-response');
    expect(document.activeElement).toBe(respTab.element);
    expect(panel.find('code.hljs.language-json').exists()).toBe(true);

    // Home returns to Request tab
    await respTab.trigger('keydown', {key: 'Home'});
    await flushPromises();
    expect(reqTab.attributes('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(reqTab.element);

    // End jumps to Response tab
    await reqTab.trigger('keydown', {key: 'End'});
    await flushPromises();
    expect(respTab.attributes('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(respTab.element);

    // ArrowLeft moves back to Request tab
    await respTab.trigger('keydown', {key: 'ArrowLeft'});
    await flushPromises();
    expect(reqTab.attributes('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(reqTab.element);

    wrapper.unmount();
  });

  it('falls back to execCommand when clipboard API fails and surfaces copy failure briefly', async () => {
    // 1. Clipboard rejected -> fallback execCommand succeeds
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {writeText: vi.fn().mockRejectedValue(new Error('denied'))},
    });
    const execSpy = vi.fn().mockReturnValue(true);
    document.execCommand = execSpy;

    const wrapper = mount(DocsView, {attachTo: document.body});
    const baseCopyBtn = wrapper.find('.copy-btn');

    await baseCopyBtn.trigger('click');
    await flushPromises();
    expect(execSpy).toHaveBeenCalledWith('copy');
    expect(baseCopyBtn.text()).toContain('已复制');

    await vi.advanceTimersByTimeAsync(1700);
    await flushPromises();
    expect(baseCopyBtn.text()).toContain('复制');

    // 2. Both clipboard unavailable and execCommand fails -> show brief copy failure state
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: undefined,
    });
    document.execCommand = vi.fn().mockReturnValue(false);

    await baseCopyBtn.trigger('click');
    await flushPromises();
    expect(baseCopyBtn.text()).toContain('复制失败');
    expect(baseCopyBtn.attributes('aria-label')).toContain('复制失败');

    await vi.advanceTimersByTimeAsync(1700);
    await flushPromises();
    expect(baseCopyBtn.text()).toContain('复制');
    expect(baseCopyBtn.text()).not.toContain('复制失败');

    wrapper.unmount();
  });

  it('marks active TOC link with aria-current="location" and activates last section at page bottom', async () => {
    // Capture the section observer so its (asynchronous in browsers) callback can
    // be fired after the scroll handler, as happens after a smooth scroll ends.
    let observerCallback: IntersectionObserverCallback | null = null;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: IntersectionObserverCallback) {
          observerCallback = cb;
        }
        observe(): void {}
        disconnect(): void {}
      },
    );
    const restoreProps = [
      [document.documentElement, 'scrollHeight'],
      [window, 'innerHeight'],
      [window, 'scrollY'],
    ] as const;
    const savedProps = restoreProps.map(([obj, key]) => Object.getOwnPropertyDescriptor(obj, key));
    let wrapper: ReturnType<typeof mount> | null = null;
    try {
      wrapper = mount(DocsView, {attachTo: document.body});

      const links = wrapper.findAll('.toc-link');
      expect(links[0]?.attributes('aria-current')).toBe('location');
      expect(links[links.length - 1]?.attributes('aria-current')).toBeUndefined();

      // Simulate scrolling to the bottom of the page
      Object.defineProperty(document.documentElement, 'scrollHeight', {
        configurable: true,
        value: 2000,
      });
      Object.defineProperty(window, 'innerHeight', {configurable: true, value: 800});
      Object.defineProperty(window, 'scrollY', {configurable: true, value: 1200});

      window.dispatchEvent(new Event('scroll'));
      await flushPromises();

      expect(links[0]?.attributes('aria-current')).toBeUndefined();
      expect(links[links.length - 1]?.attributes('aria-current')).toBe('location');
      expect(links[links.length - 1]?.classes()).toContain('toc-link-active');

      // The penultimate section entering the trigger band must not steal it back.
      const limits = document.getElementById('limits')!;
      (observerCallback as unknown as IntersectionObserverCallback)(
        [{isIntersecting: true, target: limits} as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
      await flushPromises();
      expect(links[links.length - 1]?.attributes('aria-current')).toBe('location');
    } finally {
      wrapper?.unmount();
      vi.unstubAllGlobals();
      restoreProps.forEach(([obj, key], i) => {
        const desc = savedProps[i];
        if (desc) {
          Object.defineProperty(obj, key, desc);
        } else {
          Reflect.deleteProperty(obj, key);
        }
      });
    }
  });

  it('registers highlight.js languages only at module load rather than per CodeBlock mount', () => {
    const registerSpy = vi.spyOn(hljs, 'registerLanguage');

    const w1 = mount(CodeBlock, {props: {code: '{"ok": true}', language: 'json'}});
    const w2 = mount(CodeBlock, {props: {code: 'curl -sS /api/v1/daily', language: 'bash'}});

    expect(registerSpy).not.toHaveBeenCalled();
    expect(w1.find('code.hljs.language-json').exists()).toBe(true);
    expect(w2.find('code.hljs.language-bash').exists()).toBe(true);

    w1.unmount();
    w2.unmount();
  });
});
