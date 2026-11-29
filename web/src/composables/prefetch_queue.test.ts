/**
 * @fileoverview Unit tests for the 0ms sliding prefetch queue composable.
 */

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {ApiEnvelope, LexicalWord, RandomFilterOptions} from '../types';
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
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads initial batch, shifts words instantly, navigates history, and replenishes at low watermark', async () => {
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

    const fetchMock = vi.fn((input: string | URL | Request) => {
      const urlStr = String(input);
      if (urlStr.includes('cefr=A1')) {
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
    const fastReset = pq.resetWithFilters({
      cefr: 'C2',
      pos: 'v',
      tag: 'gre',
      ipaVariant: 'us',
    });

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

  it('surfaces friendly messages on empty filter match and HTTP errors', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(makeEnvelope([])), {status: 200}),
      )
      .mockResolvedValueOnce(new Response('Internal Error', {status: 500}));
    vi.stubGlobal('fetch', fetchMock);

    const pq = useWordPrefetchQueue(DEFAULT_FILTERS);
    await pq.resetWithFilters({...DEFAULT_FILTERS, cefr: 'C2'});
    expect(pq.currentWord.value).toBeNull();
    expect(pq.errorMessage.value).toContain('未找到匹配单词');

    await pq.resetWithFilters({...DEFAULT_FILTERS, cefr: 'B1'});
    expect(pq.errorMessage.value).toContain('HTTP 500');
  });
});
