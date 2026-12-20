/**
 * @fileoverview Unit tests for `DocsView.vue` and `CodeBlock.vue` covering the
 * two-pane Developer API Workbench: all 10 endpoint specs, live route filtering,
 * syntax highlighting (including Go and line numbers), clickable status previews,
 * ARIA tab keyboard navigation, clipboard fallback/failure state, and rate-limit/error contracts.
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

  it('lists all 10 endpoints in the sidebar workbench rail, supports live route filtering, and matches backend JSON fields', async () => {
    const wrapper = mount(DocsView);

    const routeButtons = wrapper.findAll('.api-route-btn[data-route-id]');
    expect(routeButtons).toHaveLength(10);
    expect(routeButtons.map((b) => b.attributes('data-route-id'))).toEqual([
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
    expect(wrapper.find('#nav-ep-daily').attributes('aria-current')).toBe('page');
    expect(wrapper.find('#nav-ep-calendar').text()).toContain('/daily/calendar');
    expect(wrapper.find('#nav-ep-quiz').text()).toContain('/quiz');
    expect(wrapper.find('#nav-ep-stats').text()).toContain('/stats');

    // Live route filter narrows sidebar instantly by route or parameter name
    const filterInput = wrapper.find('.api-filter-input');
    await filterInput.setValue('revision');
    await flushPromises();
    expect(wrapper.findAll('.api-route-btn[data-route-id]').map((b) => b.attributes('data-route-id'))).toEqual([
      'ep-quiz',
    ]);
    await filterInput.setValue('');
    await flushPromises();
    expect(wrapper.findAll('.api-route-btn[data-route-id]')).toHaveLength(10);

    setLocale('en');
    await flushPromises();

    // Select fuzzy search endpoint (/api/v1/dictionary) and verify search quota pill & params
    await wrapper.find('#nav-ep-dictionary-search').trigger('click');
    await flushPromises();
    const searchPane = wrapper.find('#ep-dictionary-search');
    expect(searchPane.exists()).toBe(true);
    expect(searchPane.find('.api-quota-pill').text()).toContain('5/s · 10');
    expect(searchPane.text()).toContain('q');
    expect(searchPane.text()).toContain('string (≥3 ASCII letters, ≤64 code points)');
    expect(searchPane.text()).toContain(
      'at least 3 ASCII letters and at most 64 Unicode code points after trimming, otherwise 400',
    );
    expect(searchPane.text()).toContain('limit');
    expect(searchPane.text()).toContain('ipa_variant');
    expect(searchPane.find('.code-viewer-sample code.hljs.language-bash').exists()).toBe(true);
    expect(searchPane.find('.code-viewer-sample').text()).toContain('/api/v1/dictionary?q=ser');

    // Switch to Go request snippet and verify Go syntax highlighting
    await searchPane.find('[data-sample-lang="go"]').trigger('click');
    await flushPromises();
    expect(searchPane.find('.code-viewer-sample code.hljs.language-go').exists()).toBe(true);
    expect(searchPane.find('.code-viewer-sample').text()).toContain('http.NewRequest');

    // Select /api/v1/meta and verify JSON response schema alignment (v0.2.3)
    await wrapper.find('#nav-ep-meta').trigger('click');
    await flushPromises();
    await wrapper.find('#ep-meta-tab-response').trigger('click');
    await flushPromises();

    const metaCode = wrapper.find('.code-viewer-sample code.hljs.language-json');
    expect(metaCode.exists()).toBe(true);
    const metaText = metaCode.text();
    expect(metaText).toContain('"formats"');
    expect(metaText).not.toContain('"supported_formats"');
    expect(metaText).toMatch(/"version": "v\d+\.\d+\.\d+"/);
    expect(metaText).toContain('"service": "open-daily-english"');
    expect(metaText).toContain('"cefr_levels"');
    expect(metaText).toContain('"attributions"');

    // Verify /api/v1/quotes/random request aligns with JSON response (no format=text)
    await wrapper.find('#nav-ep-quotes-random').trigger('click');
    await flushPromises();
    const quotesPane = wrapper.find('#ep-quotes-random');
    expect(quotesPane.find('.code-viewer-sample').text()).not.toContain('format=text');
    expect(quotesPane.find('.common-params-summary').text()).not.toContain('conditional');

    // Select /api/v1/stats and verify params, cache note, and contract response in both locales
    await wrapper.find('#nav-ep-stats').trigger('click');
    await flushPromises();
    const statsPane = wrapper.find('#ep-stats');
    expect(statsPane.exists()).toBe(true);
    expect(statsPane.find('.api-quota-pill').text()).toContain('25/s · 50');
    expect(statsPane.text()).toContain('range');
    expect(statsPane.text()).toContain('7d');
    expect(statsPane.text()).toContain('format');
    expect(statsPane.text()).toContain('cached 1 min in browser');
    expect(statsPane.text()).toContain('ETag/304');
    expect(statsPane.text()).toContain('not counted itself');
    expect(statsPane.text()).toContain('/api/v1/quiz');
    expect(statsPane.find('.code-viewer-sample').text()).toContain('/api/v1/stats.yaml?range=30d');

    await statsPane.find('#ep-stats-tab-response').trigger('click');
    await flushPromises();
    const statsCode = statsPane.find('.code-viewer-sample code.hljs.language-json').text();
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
    expect(wrapper.find('#ep-stats').text()).toContain('浏览器缓存 1 分钟');
    expect(wrapper.find('#ep-stats').text()).toContain('只收 range 和 format 两个参数；浏览器缓存 1 分钟，CDN 不缓存（支持 ETag/304）');

    wrapper.unmount();
  });

  it('documents GET /api/v1/quiz with all parameters, JSON-only cURL/Fetch/Python/Go examples, clickable RFC 9457 status tabs, and the 409 error row', async () => {
    const wrapper = mount(DocsView);

    await wrapper.find('#nav-ep-quiz').trigger('click');
    await flushPromises();
    const quizCard = wrapper.find('#ep-quiz');
    expect(quizCard.exists()).toBe(true);
    expect(quizCard.text()).toContain('/api/v1/quiz');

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

    await quizCard.find('[data-sample-lang="go"]').trigger('click');
    await flushPromises();
    expect(quizCard.find('.code-viewer-sample code.hljs.language-go').exists()).toBe(true);
    assertJsonOnlyBothModes(quizCard.find('.code-viewer-sample').text());

    // Response tab offers valid JSON for random & review modes plus clickable 409 Problem JSON preview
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
    expect([
      ...reviewResp.data.questions.map((q) => q.prompt.word),
      ...reviewResp.data.unavailable.map((u) => u.word),
    ]).toEqual(['harbor', 'Xerox', 'zyzzyvas', 'the']);
    expect(reviewResp.data.unavailable.map((u) => u.reason)).toEqual([
      'not_in_core',
      'word_not_found',
      'not_enough_options',
    ]);

    // Clickable 409 status preview tab renders RFC 9457 Problem JSON inline
    await quizCard.find('[data-status-code="409"]').trigger('click');
    await flushPromises();
    const err409 = JSON.parse(quizCard.find('.code-viewer-sample code.hljs.language-json').text()) as {
      title: string;
      status: number;
    };
    expect(err409.status).toBe(409);
    expect(err409.title).toBe('Quiz Revision Changed');

    // Switch to split Error Codes pane and verify 400, 405, and 409 rows in both locales
    await wrapper.find('#nav-errors').trigger('click');
    await flushPromises();

    const row400 = wrapper.findAll('#errors tbody tr').find((row) => row.find('.http-code-badge').text() === '400');
    expect(row400).toBeDefined();
    expect(row400!.text()).toContain('Invalid Diff Parameter');
    expect(row400!.text()).toContain('Invalid Count Parameter');
    expect(row400!.text()).toContain('Unsupported Format');

    const row405 = wrapper.findAll('#errors tbody tr').find((row) => row.find('.http-code-badge').text() === '405');
    expect(row405).toBeDefined();
    expect(row405!.text()).not.toContain('只读');
    expect(row405!.text()).toContain('GET');

    const row409 = wrapper.findAll('#errors tbody tr').find((row) => row.find('.http-code-badge').text() === '409');
    expect(row409).toBeDefined();
    expect(row409!.text()).toContain('Quiz Revision Changed');
    expect(row409!.text()).toContain('offset=0');
    expect(row409!.text()).toContain('revision');

    setLocale('en');
    await flushPromises();
    expect(row405!.text().toLowerCase()).not.toContain('read-only');
    expect(row409!.text()).toContain('Quiz Revision Changed');
    expect(row409!.text()).toContain('restart the deck with a new seed from offset=0 and no revision');
    expect(row409!.text()).toContain('resend the same words without revision');

    wrapper.unmount();
  });

  it('documents both rate-limit tiers on the dedicated Rate Limits pane and 503 problem titles on the Error Codes pane in zh-CN and en', async () => {
    const wrapper = mount(DocsView);
    await wrapper.find('#nav-limits').trigger('click');
    await flushPromises();

    expect(wrapper.find('#errors').exists()).toBe(false);
    expect(wrapper.find('#quickstart').exists()).toBe(false);

    const limits = wrapper.find('#limits');
    expect(limits.exists()).toBe(true);
    const cardPairs = () =>
      limits.findAll('.limit-metric').map((tile) => [tile.find('dt').text(), tile.find('dd').text()]);

    expect(cardPairs()).toEqual([
      ['常规接口 · 突发', '25/s · 50'],
      ['模糊搜索 · 突发', '5/s · 10'],
      ['超限状态码', 'HTTP 429'],
      ['重试等待头', 'Retry-After'],
    ]);
    const desc = limits.find('.limit-card-desc');
    expect(desc.text()).toContain('/api/v1/dictionary');
    expect(desc.text()).toContain('/api/v1/dictionary/{word}');
    expect(desc.text()).toContain('Retry-After');
    expect(desc.text()).toContain('X-Request-ID');

    const sample429 = limits.find('.code-viewer-card code.hljs').text();
    expect(sample429).toContain('HTTP/1.1 429 Too Many Requests');
    expect(sample429).toContain('Content-Type: application/problem+json');
    expect(sample429).toContain('Retry-After: 1');
    expect(sample429).toContain('"status": 429');
    expect(sample429).toContain('"title": "Too Many Requests"');

    setLocale('en');
    await flushPromises();
    expect(cardPairs()).toEqual([
      ['Standard · burst', '25/s · 50'],
      ['Fuzzy search · burst', '5/s · 10'],
      ['Status code', 'HTTP 429'],
      ['Wait header', 'Retry-After'],
    ]);
    expect(desc.text()).toContain('/api/v1/dictionary');
    expect(desc.text()).toContain('/api/v1/dictionary/{word}');
    expect(desc.text()).toContain('Retry-After');
    expect(desc.text()).toContain('X-Request-ID');

    // Switch to Error Codes pane and verify 503 row in both locales
    await wrapper.find('#nav-errors').trigger('click');
    await flushPromises();
    expect(wrapper.find('#limits').exists()).toBe(false);
    const row503En = wrapper.findAll('#errors tbody tr').find((row) => row.find('.http-code-badge').text() === '503');
    expect(row503En).toBeDefined();
    expect(row503En!.text()).toContain('Database Unavailable / Dataset Not Ready / Snapshot Not Ready');
    expect(row503En!.text()).toContain('Database unavailable, dataset not ready, or snapshot not loaded');

    setLocale('zh-CN');
    await flushPromises();
    const row503Zh = wrapper.findAll('#errors tbody tr').find((row) => row.find('.http-code-badge').text() === '503');
    expect(row503Zh!.text()).toContain('数据库暂不可用，或词库快照还在加载中');

    expect(wrapper.text()).not.toContain('/livez');
    expect(wrapper.text()).not.toContain('/readyz');
    expect(wrapper.text()).not.toContain('server.host');
    expect(wrapper.text()).not.toContain('query_timeout');

    wrapper.unmount();
  });

  it('implements complete ARIA tabs with roving tabindex and keyboard navigation on endpoint and quickstart samples', async () => {
    const wrapper = mount(DocsView, {attachTo: document.body});
    const dailyCard = wrapper.find('#ep-daily');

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

    await reqTab.trigger('keydown', {key: 'ArrowRight'});
    await flushPromises();
    expect(respTab.attributes('aria-selected')).toBe('true');
    expect(respTab.attributes('tabindex')).toBe('0');
    expect(reqTab.attributes('tabindex')).toBe('-1');
    expect(panel.attributes('aria-labelledby')).toBe('ep-daily-tab-response');
    expect(document.activeElement).toBe(respTab.element);
    expect(panel.find('code.hljs.language-json').exists()).toBe(true);

    await respTab.trigger('keydown', {key: 'Home'});
    await flushPromises();
    expect(reqTab.attributes('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(reqTab.element);

    await reqTab.trigger('keydown', {key: 'End'});
    await flushPromises();
    expect(respTab.attributes('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(respTab.element);

    await respTab.trigger('keydown', {key: 'ArrowLeft'});
    await flushPromises();
    expect(reqTab.attributes('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(reqTab.element);

    // Quickstart tabs on Quickstart pane also implement roving ARIA tabpanel
    await wrapper.find('#nav-quickstart').trigger('click');
    await flushPromises();
    const quickTablist = wrapper.find('.code-tabs[role="tablist"]');
    const quickCurlTab = quickTablist.find('#quickstart-tab-curl');
    expect(quickCurlTab.attributes('aria-controls')).toBe('quickstart-code-panel');
    const quickPanel = wrapper.find('#quickstart-code-panel');
    expect(quickPanel.element.tagName).toBe('PRE');
    expect(quickPanel.attributes('role')).toBe('tabpanel');
    expect(quickPanel.attributes('aria-labelledby')).toBe('quickstart-tab-curl');

    wrapper.unmount();
  });

  it('falls back to execCommand when clipboard API fails and surfaces copy failure briefly without leaking inactive labels', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {writeText: vi.fn().mockRejectedValue(new Error('denied'))},
    });
    const execSpy = vi.fn().mockReturnValue(true);
    document.execCommand = execSpy;

    const wrapper = mount(DocsView, {attachTo: document.body});
    const urlCopyBtn = wrapper.find('.copy-btn');
    expect(urlCopyBtn.text()).toBe('复制');

    await urlCopyBtn.trigger('click');
    await flushPromises();
    expect(execSpy).toHaveBeenCalledWith('copy');
    expect(urlCopyBtn.text()).toBe('已复制');

    await vi.advanceTimersByTimeAsync(1700);
    await flushPromises();
    expect(urlCopyBtn.text()).toBe('复制');

    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: undefined,
    });
    document.execCommand = vi.fn().mockReturnValue(false);

    await urlCopyBtn.trigger('click');
    await flushPromises();
    expect(urlCopyBtn.text()).toBe('复制失败');
    expect(urlCopyBtn.attributes('aria-label')).toContain('复制失败');

    await vi.advanceTimersByTimeAsync(1700);
    await flushPromises();
    expect(urlCopyBtn.text()).toBe('复制');
    expect(urlCopyBtn.text()).not.toContain('复制失败');

    wrapper.unmount();
  });

  it('registers highlight.js languages including Go only at module load and renders separate line-number gutters', () => {
    const registerSpy = vi.spyOn(hljs, 'registerLanguage');

    const w1 = mount(CodeBlock, {props: {code: '{"ok": true}', language: 'json'}});
    const w2 = mount(CodeBlock, {props: {code: 'package main\nfunc main() {}', language: 'go'}});

    expect(registerSpy).not.toHaveBeenCalled();
    expect(w1.find('code.hljs.language-json').exists()).toBe(true);
    expect(w2.find('code.hljs.language-go').exists()).toBe(true);
    expect(w2.find('.code-line-gutter').text()).toBe('1\n2');
    expect(JSON.parse(w1.find('code.hljs.language-json').text())).toEqual({ok: true});

    w1.unmount();
    w2.unmount();
  });

  it('splits guide navigation into Quickstart, Rate Limits, and Error Codes, groups 10 endpoints into 4 categories, and omits all subtitles and auth/CORS/read-only labels', async () => {
    const wrapper = mount(DocsView);

    // Bundled #nav-protocol is replaced by 3 focused guide buttons
    expect(wrapper.find('#nav-protocol').exists()).toBe(false);
    const guideBtns = wrapper.findAll('.api-route-btn[data-guide-id]');
    expect(guideBtns.map((b) => [b.attributes('data-guide-id'), b.text()])).toEqual([
      ['quickstart', '快速上手'],
      ['limits', '请求限流'],
      ['errors', '错误状态码'],
    ]);

    // Zero subtitles (.doc-lead) and zero auth/CORS/read-only wording across all guide panes
    const assertZeroFluffZh = () => {
      expect(wrapper.findAll('.doc-lead')).toHaveLength(0);
      const txt = wrapper.text();
      expect(txt).not.toContain('免鉴权');
      expect(txt).not.toContain('无需鉴权');
      expect(txt).not.toContain('鉴权');
      expect(txt).not.toContain('CORS');
      expect(txt).not.toContain('只读');
    };

    assertZeroFluffZh();
    for (const guideId of ['quickstart', 'limits', 'errors']) {
      await wrapper.find(`#nav-${guideId}`).trigger('click');
      await flushPromises();
      assertZeroFluffZh();
    }

    // Sidebar displays 4 domain categories with exact counts (3 + 3 + 2 + 2 = 10)
    const getCategoryPairs = () =>
      wrapper.findAll('.api-cat-heading').map((h) => [
        h.attributes('data-category'),
        h.find('.api-cat-title').text(),
        h.find('.api-cat-count').text(),
      ]);

    expect(getCategoryPairs()).toEqual([
      ['daily', '每日刊期', '3'],
      ['practice', '抽样与测验', '3'],
      ['dictionary', '词典检索', '2'],
      ['system', '元数据与统计', '2'],
    ]);

    await wrapper.find('#nav-ep-daily').trigger('click');
    await flushPromises();
    expect(wrapper.find('#ep-daily .api-cat-badge').text()).toBe('每日刊期');

    // Filtering by category title narrows sidebar to matching category only and hides non-matching guides
    const filterInput = wrapper.find('.api-filter-input');
    await filterInput.setValue('词典检索');
    await flushPromises();
    expect(wrapper.findAll('.api-route-btn[data-guide-id]')).toHaveLength(0);
    expect(getCategoryPairs()).toEqual([['dictionary', '词典检索', '2']]);
    expect(
      wrapper.findAll('.api-route-btn[data-route-id]').map((b) => b.attributes('data-route-id')),
    ).toEqual(['ep-dictionary-search', 'ep-dictionary']);

    await filterInput.setValue('');
    await flushPromises();
    expect(wrapper.findAll('.api-route-btn[data-guide-id]')).toHaveLength(3);
    expect(getCategoryPairs()).toHaveLength(4);

    // Switch to English and check Quickstart categorized directory (#catalog) + zero auth/CORS/read-only wording
    setLocale('en');
    await flushPromises();
    expect(
      wrapper.findAll('.api-route-btn[data-guide-id]').map((b) => [b.attributes('data-guide-id'), b.text()]),
    ).toEqual([
      ['quickstart', 'Quickstart'],
      ['limits', 'Rate Limits'],
      ['errors', 'Error Codes'],
    ]);
    expect(getCategoryPairs()).toEqual([
      ['daily', 'Daily Editions', '3'],
      ['practice', 'Sampling & Quiz', '3'],
      ['dictionary', 'Dictionary', '2'],
      ['system', 'Metadata & Stats', '2'],
    ]);

    const assertZeroFluffEn = () => {
      expect(wrapper.findAll('.doc-lead')).toHaveLength(0);
      const lower = wrapper.text().toLowerCase();
      expect(lower).not.toContain('no auth');
      expect(lower).not.toContain('cors');
      expect(lower).not.toContain('read-only');
    };

    for (const guideId of ['limits', 'errors', 'quickstart']) {
      await wrapper.find(`#nav-${guideId}`).trigger('click');
      await flushPromises();
      assertZeroFluffEn();
    }

    // Quickstart overview keeps only OpenAPI 3.1 pill link
    expect(wrapper.find('#overview .doc-pills').text()).toBe('OpenAPI 3.1');

    const catalogCards = wrapper.findAll('#catalog .api-catalog-card');
    expect(catalogCards).toHaveLength(4);
    expect(catalogCards.map((c) => c.find('.api-catalog-card-title').text())).toEqual([
      'Daily Editions',
      'Sampling & Quiz',
      'Dictionary',
      'Metadata & Stats',
    ]);

    // Clicking a route inside the categorized catalog jumps straight to that endpoint studio
    // and resets any scrolled window offset cleanly without vertical shift
    const scrollSpy = vi.fn();
    Object.defineProperty(window, 'scrollY', {configurable: true, value: 240});
    Object.defineProperty(window, 'scrollTo', {configurable: true, value: scrollSpy});

    await wrapper.find('#catalog [data-catalog-route="ep-stats"]').trigger('click');
    await flushPromises();
    expect(scrollSpy).toHaveBeenCalledWith({top: 0, behavior: 'instant'});
    expect(wrapper.find('#ep-stats').exists()).toBe(true);
    expect(wrapper.find('#ep-stats').classes()).toContain('api-pane-endpoint');
    expect(wrapper.find('#ep-stats .api-cat-badge').text()).toBe('Metadata & Stats');

    Object.defineProperty(window, 'scrollY', {configurable: true, value: 0});
    wrapper.unmount();
  });

  it('shows endpoint-accurate RFC 9457 error samples matching Go handlers for 400, 404, 409, 429, and 503', async () => {
    const wrapper = mount(DocsView);

    const readProblem = async (epId: string, status: string) => {
      await wrapper.get(`#nav-${epId}`).trigger('click');
      await flushPromises();
      await wrapper.get(`#${epId}-tab-response`).trigger('click');
      await flushPromises();
      await wrapper.get(`#${epId} [data-status-code="${status}"]`).trigger('click');
      await flushPromises();
      return JSON.parse(wrapper.get('.code-viewer-sample code.hljs.language-json').text()) as {
        type: string;
        title: string;
        status: number;
        detail: string;
      };
    };

    const expected400: ReadonlyArray<[string, string, string]> = [
      ['ep-daily', 'Future Date Forbidden', 'requested date 2099-01-01 exceeds server local date 2026-12-06 (Asia/Shanghai)'],
      ['ep-history', 'Invalid Before Parameter', 'before must be YYYY-MM-DD not exceeding server local date'],
      ['ep-calendar', 'Invalid Month Parameter', 'month must be YYYY-MM not exceeding server local month'],
      ['ep-words-random', 'Invalid Count Parameter', 'parameter count must be an integer between 1 and 50'],
      ['ep-quiz', 'Invalid Query Parameter', 'seed must be 32 lowercase hexadecimal digits'],
      ['ep-quotes-random', 'Invalid Count Parameter', 'parameter count must be an integer between 1 and 20'],
      ['ep-dictionary-search', 'Invalid Query Parameter', 'q must contain at least 3 letters'],
      ['ep-dictionary', 'Unsupported Format', 'unsupported format parameter: "csv"'],
      ['ep-meta', 'Unsupported Format', 'unsupported format parameter: "csv"'],
      ['ep-stats', 'Invalid Range Parameter', 'range must be one of: 24h, 3d, 7d, 14d, 30d, 90d, 180d, 1y, year, today, week, month'],
    ];

    for (const [epId, title, detail] of expected400) {
      const p400 = await readProblem(epId, '400');
      expect(p400.status).toBe(400);
      expect(p400.title).toBe(title);
      expect(p400.detail).toBe(detail);
      if (epId !== 'ep-daily') {
        expect(p400.title).not.toBe('Future Date Forbidden');
      }

      const p503 = await readProblem(epId, '503');
      expect(p503.status).toBe(503);
      if (epId === 'ep-meta' || epId === 'ep-stats') {
        expect(p503.title).toBe('Snapshot Not Ready');
        expect(p503.detail).toBe('lexical snapshot is not initialized');
      } else {
        expect(p503.title).toBe('Dataset Not Ready');
        expect(p503.detail).toBe('The service is temporarily unavailable.');
      }
    }

    // Only dictionary lookup exposes a 404 Word Not Found sample.
    const p404 = await readProblem('ep-dictionary', '404');
    expect(p404).toMatchObject({
      status: 404,
      title: 'Word Not Found',
      detail: 'no entry matched "nonexistent"',
    });

    // Quiz 409 uses the exact detail text returned by handleQuiz.
    const p409 = await readProblem('ep-quiz', '409');
    expect(p409).toMatchObject({
      status: 409,
      title: 'Quiz Revision Changed',
      detail: 'the requested quiz revision does not match the current dataset',
    });

    // Gateway 429 matches the Nginx limit_req Problem JSON.
    const p429 = await readProblem('ep-stats', '429');
    expect(p429).toMatchObject({
      status: 429,
      title: 'Too Many Requests',
      detail: 'rate limit exceeded at gateway; respect Retry-After',
    });

    wrapper.unmount();
  });

  it('ignores modified navigation keys on both Docs tab lists so browser shortcuts pass through', async () => {
    const wrapper = mount(DocsView, {attachTo: document.body});
    try {
      const reqTab = wrapper.get<HTMLButtonElement>('#ep-daily-tab-request');
      const respTab = wrapper.get<HTMLButtonElement>('#ep-daily-tab-response');
      reqTab.element.focus();

      for (const init of [
        {key: 'ArrowLeft', altKey: true},
        {key: 'ArrowRight', altKey: true},
        {key: 'ArrowRight', ctrlKey: true},
        {key: 'ArrowLeft', metaKey: true},
        {key: 'End', shiftKey: true},
      ]) {
        const ev = new KeyboardEvent('keydown', {bubbles: true, cancelable: true, ...init});
        reqTab.element.dispatchEvent(ev);
        await flushPromises();
        expect(ev.defaultPrevented).toBe(false);
        expect(reqTab.attributes('aria-selected')).toBe('true');
        expect(respTab.attributes('aria-selected')).toBe('false');
        expect(document.activeElement).toBe(reqTab.element);
      }

      // Quickstart language tab list also ignores modified keys while keeping plain ArrowRight working.
      await wrapper.get('#nav-quickstart').trigger('click');
      await flushPromises();
      const curlTab = wrapper.get<HTMLButtonElement>('#quickstart-tab-curl');
      const fetchTab = wrapper.get<HTMLButtonElement>('#quickstart-tab-fetch');
      curlTab.element.focus();

      const altLeft = new KeyboardEvent('keydown', {
        key: 'ArrowLeft',
        altKey: true,
        bubbles: true,
        cancelable: true,
      });
      curlTab.element.dispatchEvent(altLeft);
      await flushPromises();
      expect(altLeft.defaultPrevented).toBe(false);
      expect(curlTab.attributes('aria-selected')).toBe('true');

      const plainRight = new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        bubbles: true,
        cancelable: true,
      });
      curlTab.element.dispatchEvent(plainRight);
      await flushPromises();
      expect(plainRight.defaultPrevented).toBe(true);
      expect(fetchTab.attributes('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(fetchTab.element);
    } finally {
      wrapper.unmount();
    }
  });

  it('returns focus to the route filter input when the clear button removes itself', async () => {
    const wrapper = mount(DocsView, {attachTo: document.body});
    try {
      const filterInput = wrapper.get<HTMLInputElement>('.api-filter-input');
      await filterInput.setValue('daily');
      await flushPromises();

      const clearBtn = wrapper.get<HTMLButtonElement>('.search-clear-btn');
      clearBtn.element.focus();
      expect(document.activeElement).toBe(clearBtn.element);

      await clearBtn.trigger('click');
      await flushPromises();
      expect(wrapper.find('.search-clear-btn').exists()).toBe(false);
      expect(filterInput.element.value).toBe('');
      expect(document.activeElement).toBe(filterInput.element);
    } finally {
      wrapper.unmount();
    }
  });
});
