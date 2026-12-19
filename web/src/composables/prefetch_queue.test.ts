/**
 * @fileoverview Unit tests for the sliding prefetch queue composable.
 */

import {effectScope} from 'vue';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {ApiEnvelope, LexicalWord, RandomFilterOptions} from '../types';
import {initLocalePreference, LOCALE_STORAGE_KEY} from './i18n';
import {useWordPrefetchQueue} from './prefetch_queue';

function makeWord(id: number, word: string): LexicalWord {
  return {
    id,
    word,
    cefr: 'B2',
    senses: [{pos: 'n', zh: `释义-${id}`, en: `gloss-${id}`}],
  };
}

function makeEnvelope(words: LexicalWord[]): ApiEnvelope<LexicalWord[]> {
  return {
    data: words,
    meta: {
      dataset_version: 1,
      server_date: '2026-11-29',
      server_timezone: 'Asia/Shanghai',
    },
  };
}

const DEFAULT_FILTERS: RandomFilterOptions = {
  cefr: '',
  pos: '',
  tag: '',
  ipaVariant: 'both',
};

describe('useWordPrefetchQueue', () => {
  beforeEach(() => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    Object.defineProperty(navigator, 'languages', {configurable: true, value: ['zh-CN']});
    Object.defineProperty(navigator, 'language', {configurable: true, value: 'zh-CN'});
    initLocalePreference();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads initial batch, shifts buffered words, navigates history, and replenishes at low watermark', async () => {
    const batch1 = [1, 2, 3, 4, 5, 6].map((n) => makeWord(n, `word-${n}`));
    const batch2 = [6, 7, 8, 9].map((n) => makeWord(n, `word-${n}`));
    let callCount = 0;

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      callCount += 1;
      const urlStr = String(input);
      expect(urlStr).toContain('/api/v1/words/random?count=6&examples=true');
      const items = callCount === 1 ? batch1 : batch2;
      return new Response(JSON.stringify(makeEnvelope(items)), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const pq = useWordPrefetchQueue(DEFAULT_FILTERS);
    await pq.resetWithFilters(DEFAULT_FILTERS);

    expect(pq.currentWord.value?.word).toBe('word-1');
    expect(pq.bufferedCount.value).toBe(5);
    expect(pq.canGoBack.value).toBe(false);

    // Shift down to bufferedCount === 2 (LOW_WATERMARK), triggering background replenishment.
    await pq.nextWord(); // word-2, remaining 4
    await pq.nextWord(); // word-3, remaining 3
    await pq.nextWord(); // word-4, remaining 2 -> triggers replenish with batch2 (deduping id 6)
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(pq.bufferedCount.value).toBe(5); // [5, 6, 7, 8, 9]
    });

    expect(pq.currentWord.value?.word).toBe('word-4');
    expect(pq.canGoBack.value).toBe(true);

    // Step backward in history and replay forward without extra network calls.
    pq.previousWord();
    expect(pq.currentWord.value?.word).toBe('word-3');
    await pq.nextWord();
    expect(pq.currentWord.value?.word).toBe('word-4');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('discards stale in-flight batch when filters change concurrently', async () => {
    let resolveSlow: ((resp: Response) => void) | null = null;
    let slowSignal: AbortSignal | null | undefined;

    const fetchMock = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(input);
      if (urlStr.includes('cefr=A1')) {
        slowSignal = init?.signal;
        return new Promise<Response>((resolve) => {
          resolveSlow = resolve;
        });
      }
      return Promise.resolve(
        new Response(
          JSON.stringify(makeEnvelope([makeWord(99, 'c2-mastery')])),
          {status: 200},
        ),
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const pq = useWordPrefetchQueue(DEFAULT_FILTERS);
    const slowReset = pq.resetWithFilters({...DEFAULT_FILTERS, cefr: 'A1'});
    expect(slowSignal?.aborted).toBe(false);
    const fastReset = pq.resetWithFilters({
      cefr: 'C2',
      pos: 'v',
      tag: 'gre',
      ipaVariant: 'us',
    });
    expect(slowSignal?.aborted).toBe(true);

    await fastReset;
    expect(pq.currentWord.value?.word).toBe('c2-mastery');

    // Resolve stale A1 request afterwards; generation guard must ignore it.
    if (resolveSlow !== null) {
      (resolveSlow as (resp: Response) => void)(
        new Response(JSON.stringify(makeEnvelope([makeWord(1, 'stale-a1')])), {
          status: 200,
        }),
      );
    }
    await slowReset;
    expect(pq.currentWord.value?.word).toBe('c2-mastery');
  });

  it('reports an empty filter match as empty (not an error) and HTTP failures as localized errors', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(makeEnvelope([makeWord(1, 'kept')])), {status: 200}),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(makeEnvelope([])), {status: 200}),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify(makeEnvelope([makeWord(2, 'stale')])), {status: 200}))
      .mockResolvedValueOnce(new Response('Internal Error', {status: 500}));
    vi.stubGlobal('fetch', fetchMock);

    const pq = useWordPrefetchQueue(DEFAULT_FILTERS);
    await pq.resetWithFilters(DEFAULT_FILTERS);
    expect(pq.currentWord.value?.word).toBe('kept');

    await pq.resetWithFilters({...DEFAULT_FILTERS, cefr: 'C2'});
    expect(pq.currentWord.value).toBeNull();
    expect(pq.isEmpty.value).toBe(true);
    expect(pq.errorMessage.value).toBe('');

    await pq.resetWithFilters({...DEFAULT_FILTERS, cefr: 'A1'});
    expect(pq.isEmpty.value).toBe(false);
    await pq.resetWithFilters({...DEFAULT_FILTERS, cefr: 'B1'});
    // A failed reset must not leave a word from the previous filters on screen.
    expect(pq.currentWord.value).toBeNull();
    expect(pq.isEmpty.value).toBe(false);
    expect(pq.errorMessage.value).toBe('加载随机词卡失败 (HTTP 500)');

    // The message is stored as a key, so it follows the UI language.
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'en');
    initLocalePreference();
    expect(pq.errorMessage.value).toBe('Failed to load random words (HTTP 500)');
  });

  it('awaits an in-flight low-watermark refill when the queue empties', async () => {
    const batch1 = [1, 2, 3, 4, 5, 6].map((n) => makeWord(n, `word-${n}`));
    const batch2 = [7, 8, 9, 10].map((n) => makeWord(n, `word-${n}`));
    let resolveRefill: ((resp: Response) => void) | null = null;
    let callCount = 0;

    const fetchMock = vi.fn(() => {
      callCount += 1;
      if (callCount === 1) {
        return Promise.resolve(
          new Response(JSON.stringify(makeEnvelope(batch1)), {status: 200}),
        );
      }
      return new Promise<Response>((resolve) => {
        resolveRefill = resolve;
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const pq = useWordPrefetchQueue(DEFAULT_FILTERS);
    await pq.resetWithFilters(DEFAULT_FILTERS);

    // Advance down to LOW_WATERMARK (2), starting background refill #2.
    await pq.nextWord(); // word-2 (4 left)
    await pq.nextWord(); // word-3 (3 left)
    await pq.nextWord(); // word-4 (2 left) -> starts deferred refill #2
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Drain remaining buffered words while refill #2 is still in flight.
    await pq.nextWord(); // word-5 (1 left)
    await pq.nextWord(); // word-6 (0 left)
    expect(pq.bufferedCount.value).toBe(0);

    // Next click must await refill #2 rather than firing a duplicate request or erroring.
    const pendingNext = pq.nextWord();
    expect(pq.isLoading.value).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    if (resolveRefill !== null) {
      (resolveRefill as (resp: Response) => void)(
        new Response(JSON.stringify(makeEnvelope(batch2)), {status: 200}),
      );
    }
    await pendingNext;

    expect(pq.currentWord.value?.word).toBe('word-7');
    expect(pq.bufferedCount.value).toBe(3);
    expect(pq.errorMessage.value).toBe('');
    expect(pq.isLoading.value).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('ignores a stale awaited nextWord when resetWithFilters preempts it', async () => {
    const batchA1 = [1, 2, 3, 4, 5, 6].map((n) => makeWord(n, `a-${n}`));
    const batchA2 = [7, 8].map((n) => makeWord(n, `a-${n}`));
    const batchB = [50, 51].map((n) => makeWord(n, `b-${n}`));
    let resolveSlowRefill: ((resp: Response) => void) | null = null;
    let aCalls = 0;

    const fetchMock = vi.fn((input: string | URL | Request) => {
      const urlStr = String(input);
      if (urlStr.includes('cefr=B2')) {
        return Promise.resolve(
          new Response(JSON.stringify(makeEnvelope(batchB)), {status: 200}),
        );
      }
      aCalls += 1;
      if (aCalls === 1) {
        return Promise.resolve(
          new Response(JSON.stringify(makeEnvelope(batchA1)), {status: 200}),
        );
      }
      return new Promise<Response>((resolve) => {
        resolveSlowRefill = resolve;
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const pq = useWordPrefetchQueue(DEFAULT_FILTERS);
    await pq.resetWithFilters(DEFAULT_FILTERS);

    // Drain queue so nextWord() awaits slow refill #2 of generation 1.
    for (let i = 0; i < 5; i += 1) {
      await pq.nextWord();
    }
    const staleNext = pq.nextWord();
    expect(pq.isLoading.value).toBe(true);

    // Preempt with a new filter before slow refill #2 settles.
    await pq.resetWithFilters({...DEFAULT_FILTERS, cefr: 'B2'});
    expect(pq.currentWord.value?.word).toBe('b-50');
    expect(pq.bufferedCount.value).toBe(1);
    expect(pq.isLoading.value).toBe(false);

    // Settling the stale refill must not alter generation 2's state.
    if (resolveSlowRefill !== null) {
      (resolveSlowRefill as (resp: Response) => void)(
        new Response(JSON.stringify(makeEnvelope(batchA2)), {status: 200}),
      );
    }
    await staleNext;

    expect(pq.currentWord.value?.word).toBe('b-50');
    expect(pq.bufferedCount.value).toBe(1);
    expect(pq.errorMessage.value).toBe('');
    expect(pq.isLoading.value).toBe(false);
  });

  it('surfaces real HTTP error when an awaited refill fails after initial load', async () => {
    const batch1 = [1, 2, 3, 4, 5, 6].map((n) => makeWord(n, `word-${n}`));
    let resolveFailingRefill: ((resp: Response) => void) | null = null;
    let callCount = 0;

    const fetchMock = vi.fn(() => {
      callCount += 1;
      if (callCount === 1) {
        return Promise.resolve(
          new Response(JSON.stringify(makeEnvelope(batch1)), {status: 200}),
        );
      }
      return new Promise<Response>((resolve) => {
        resolveFailingRefill = resolve;
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const pq = useWordPrefetchQueue(DEFAULT_FILTERS);
    await pq.resetWithFilters(DEFAULT_FILTERS);

    for (let i = 0; i < 5; i += 1) {
      await pq.nextWord();
    }
    expect(pq.bufferedCount.value).toBe(0);

    const pendingNext = pq.nextWord();
    if (resolveFailingRefill !== null) {
      (resolveFailingRefill as (resp: Response) => void)(
        new Response('Server Error', {status: 500}),
      );
    }
    await pendingNext;

    expect(pq.errorMessage.value).toContain('HTTP 500');
    expect(pq.errorMessage.value).not.toContain('没有更多符合条件的单词');
    expect(pq.isLoading.value).toBe(false);

    // Going back to an earlier card dismisses the failed-refill error.
    pq.previousWord();
    expect(pq.currentWord.value?.word).toBe('word-5');
    expect(pq.errorMessage.value).toBe('');
  });

  it('aborts an in-flight background refill on filter reset and on scope disposal without surfacing errors', async () => {
    const batch1 = [1, 2, 3, 4, 5, 6].map((n) => makeWord(n, `a-${n}`));
    const batch2 = [50, 51].map((n) => makeWord(n, `b-${n}`));
    const pendingSignals: Array<AbortSignal | null | undefined> = [];
    let callCount = 0;

    const fetchMock = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      callCount += 1;
      const urlStr = String(input);
      if (callCount === 1) {
        return Promise.resolve(new Response(JSON.stringify(makeEnvelope(batch1)), {status: 200}));
      }
      if (urlStr.includes('cefr=C1') && callCount === 3) {
        return Promise.resolve(new Response(JSON.stringify(makeEnvelope(batch2)), {status: 200}));
      }
      pendingSignals.push(init?.signal);
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const scope = effectScope();
    const pq = scope.run(() => useWordPrefetchQueue(DEFAULT_FILTERS))!;
    await pq.resetWithFilters(DEFAULT_FILTERS);

    // Reach LOW_WATERMARK to trigger background refill #2.
    await pq.nextWord();
    await pq.nextWord();
    await pq.nextWord();
    expect(pendingSignals).toHaveLength(1);
    expect(pendingSignals[0]?.aborted).toBe(false);

    // Filter reset aborts the in-flight refill and loads the new filter cleanly.
    await pq.resetWithFilters({...DEFAULT_FILTERS, cefr: 'C1'});
    expect(pendingSignals[0]?.aborted).toBe(true);
    expect(pq.currentWord.value?.word).toBe('b-50');
    expect(pq.errorMessage.value).toBe('');
    expect(pq.isLoading.value).toBe(false);

    // Starting another pending reset and disposing the scope aborts it cleanly.
    const pendingReset = pq.resetWithFilters({...DEFAULT_FILTERS, cefr: 'B2'});
    expect(pendingSignals).toHaveLength(2);
    expect(pendingSignals[1]?.aborted).toBe(false);
    scope.stop();
    await pendingReset;
    expect(pendingSignals[1]?.aborted).toBe(true);
    expect(pq.errorMessage.value).toBe('');
  });

  it('lets previousWord win over a slow nextWord without dropping history while still filling the queue', async () => {
    const batch1 = [1, 2, 3, 4, 5, 6].map((n) => makeWord(n, `word-${n}`));
    const batch2 = [7, 8, 9, 10].map((n) => makeWord(n, `word-${n}`));
    let resolveRefill: ((resp: Response) => void) | null = null;
    let callCount = 0;

    const fetchMock = vi.fn(() => {
      callCount += 1;
      if (callCount === 1) {
        return Promise.resolve(new Response(JSON.stringify(makeEnvelope(batch1)), {status: 200}));
      }
      return new Promise<Response>((resolve) => {
        resolveRefill = resolve;
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const pq = useWordPrefetchQueue(DEFAULT_FILTERS);
    await pq.resetWithFilters(DEFAULT_FILTERS);

    // Drain batch1 so history is [word-1..word-6] and background refill #2 is in flight.
    for (let i = 0; i < 5; i += 1) {
      await pq.nextWord();
    }
    expect(pq.currentWord.value?.word).toBe('word-6');
    expect(pq.bufferedCount.value).toBe(0);

    // Click Next while batch2 is slow, then click Prev before batch2 settles.
    const slowNext = pq.nextWord();
    expect(pq.isLoading.value).toBe(true);

    pq.previousWord();
    expect(pq.currentWord.value?.word).toBe('word-5');
    expect(pq.isLoading.value).toBe(false);

    // Resolve batch2: Prev must win, batch2 still fills the queue, and word-6 stays in history.
    resolveRefill!(new Response(JSON.stringify(makeEnvelope(batch2)), {status: 200}));
    await slowNext;

    expect(pq.currentWord.value?.word).toBe('word-5');
    expect(pq.isLoading.value).toBe(false);
    expect(pq.bufferedCount.value).toBe(4);

    // Stepping Prev goes to word-4; stepping Next replays word-5 -> word-6 -> word-7 without extra fetch.
    pq.previousWord();
    expect(pq.currentWord.value?.word).toBe('word-4');
    await pq.nextWord();
    expect(pq.currentWord.value?.word).toBe('word-5');
    await pq.nextWord();
    expect(pq.currentWord.value?.word).toBe('word-6');
    await pq.nextWord();
    expect(pq.currentWord.value?.word).toBe('word-7');
    expect(pq.bufferedCount.value).toBe(3);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
