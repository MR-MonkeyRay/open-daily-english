/**
 * @fileoverview Unit tests for the quiz session engine (`quiz_session.ts`):
 * random deck paging & continuation, empty-page handling & 20-page cap,
 * mid-round exhaustion & 409 revision-changed, in-round dedupe, mixed
 * directions, single-flight prefetching, review batches & unavailable notices,
 * client-side retry rounds, wrong-book & history settlement, reload/resume,
 * abandon/error/retry, and stale-response cancellation on abandon/dispose.
 */

import {describe, expect, it, vi} from 'vitest';
import {effectScope} from 'vue';
import randomFixture from '../../../api/examples/quiz-random.json';
import reviewFixture from '../../../api/examples/quiz-review.json';
import type {
  QuizEnvelope,
  QuizMeta,
  QuizOption,
  QuizQuestion,
  QuizRandomData,
  QuizReviewData,
  QuizSessionData,
  QuizUnavailable,
  QuizWordDiff,
} from '../quiz_types';
import {
  QUIZ_MAX_CONSECUTIVE_EMPTY_PAGES,
  createQuizSession,
  resetSharedQuizSession,
  useQuizSession,
  type FetchQuizPageFn,
  type FetchQuizReviewFn,
} from './quiz_session';
import {createQuizStorage, QUIZ_SCHEMA_VERSION, QUIZ_STORAGE_KEYS} from './quiz_storage';
import type {QuizApiResult, QuizPageRequest, QuizReviewRequest} from './quiz_api';
import {keyedMessage, rawMessage} from './ui_message';

// --- Deterministic Test Doubles (No Browser / No Network) ---

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length(): number {
      return map.size;
    },
    clear(): void {
      map.clear();
    },
    getItem(key: string): string | null {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number): string | null {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string): void {
      map.delete(key);
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
  };
}

function makeClock(initialIso = '2026-12-14T08:00:00.000Z') {
  let ms = Date.parse(initialIso);
  return {
    now: () => new Date(ms),
    advanceMs: (delta: number) => {
      ms += delta;
    },
  };
}

function makeSeededRandom(seed = 42): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function makeSeedGenerator(prefix = '000000000000000000000000000000'): () => string {
  let n = 0;
  return () => {
    n += 1;
    return `${prefix}${n.toString(16).padStart(2, '0')}`;
  };
}

function makeMeta(overrides: Partial<QuizMeta> = {}): QuizMeta {
  return {
    dataset_version: 42,
    server_date: '2026-12-14',
    server_timezone: 'Asia/Shanghai',
    revision: 'q1.42',
    ...overrides,
  };
}

function makeQuestion(
  id: number,
  word: string,
  diff: QuizWordDiff = 3,
  extraSenses = false,
): QuizQuestion {
  const baseId = id * 10;
  const answerOpt: QuizOption = {
    id: baseId,
    word,
    label: `${word}的释义`,
    label_pos: 'n',
    label_sense_index: 0,
    diff,
    cefr: 'B1',
    cefr_source: 'cefrj',
    ipa: {uk: `/${word}/`, us: `/${word}/`},
    senses: extraSenses
      ? [
          {pos: 'n', zh: `${word}的释义`, en: `${word} sense 1`},
          {pos: 'v', zh: `${word}动词`, en: `${word} sense 2`},
          {pos: 'adj', zh: `${word}形容词`, en: `${word} sense 3`},
          {pos: 'adv', zh: `${word}副词`, en: `${word} sense 4`},
        ]
      : [{pos: 'n', zh: `${word}的释义`, en: `${word} gloss`}],
  };
  const distractors: QuizOption[] = [1, 2, 3].map((k) => ({
    id: baseId + k,
    word: `${word}-d${k}`,
    label: `干扰项${id}-${k}`,
    label_pos: 'n',
    label_sense_index: 0,
    diff,
    cefr: 'B1',
    senses: [{pos: 'n', zh: `干扰项${id}-${k}`}],
  }));
  return {
    prompt: {
      id: baseId,
      word,
      pos: 'n',
      diff,
      cefr: 'B1',
      cefr_source: 'cefrj',
      ipa: {uk: `/${word}/`, us: `/${word}/`},
    },
    options: [distractors[0]!, answerOpt, distractors[1]!, distractors[2]!],
    answer_id: baseId,
  };
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function makeRandomOk(
  questions: QuizQuestion[],
  page: QuizRandomData['page'],
  metaOverrides: Partial<QuizMeta> = {},
): QuizApiResult<QuizRandomData> {
  return {
    kind: 'ok',
    data: {questions, page},
    meta: makeMeta({
      ...(questions.length > 0 ? {count: questions.length} : {}),
      ...metaOverrides,
    }),
  };
}

function makeReviewOk(
  questions: QuizQuestion[],
  unavailable: QuizUnavailable[] = [],
  metaOverrides: Partial<QuizMeta> = {},
): QuizApiResult<QuizReviewData> {
  return {
    kind: 'ok',
    data: {questions, unavailable},
    meta: makeMeta({
      ...(questions.length > 0 ? {count: questions.length} : {}),
      ...metaOverrides,
    }),
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('quiz_session', () => {
  it('runs a full multi-page random round with count=min(10, gap), persists deck cursor after each page, and continues the same deck in round 2', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const storage = createQuizStorage({storage: backend, now: clock.now});
    storage.updatePrefs({diff: 3, mode: 'en-zh', roundSize: 20});

    const fixtureRandom = cloneJson(randomFixture as unknown as QuizEnvelope<QuizRandomData>);
    // Build a 35-word deterministic deck starting with the shared random fixture questions.
    const deckWords: QuizQuestion[] = [
      fixtureRandom.data.questions[0]!,
      fixtureRandom.data.questions[1]!,
      ...Array.from({length: 33}, (_, i) => makeQuestion(100 + i, `word-${i + 3}`, 3)),
    ];

    const pageRequests: QuizPageRequest[] = [];
    const fetchPage = vi.fn<FetchQuizPageFn>(async (req) => {
      pageRequests.push({...req});
      // Serve slightly smaller chunks on the first two pages (7, then 8) to exercise count=min(10, gap)=5 on page 3.
      const chunkCap = req.offset === 0 ? 7 : req.offset === 7 ? 8 : req.count;
      const take = Math.min(req.count, chunkCap, deckWords.length - req.offset);
      const slice = deckWords.slice(req.offset, req.offset + take);
      const nextOffset = req.offset + take < deckWords.length ? req.offset + take : null;
      return makeRandomOk(slice, {
        offset: req.offset,
        next_offset: nextOffset,
        candidate_total: deckWords.length,
        skipped: 0,
      });
    });

    const engine = createQuizSession({
      storage,
      fetchPage,
      now: clock.now,
      random: makeSeededRandom(1),
      generateSeed: makeSeedGenerator(),
      generateSessionId: () => 'round-id-1',
    });

    await engine.startRandomRound();

    // Page 1: fresh deck -> offset 0, count 10, no revision; returned 7 questions; cursor persisted.
    expect(engine.phase.value).toBe('answering');
    expect(pageRequests).toHaveLength(1);
    expect(pageRequests[0]).toEqual({
      seed: '00000000000000000000000000000001',
      diff: 3,
      offset: 0,
      count: 10,
    });
    expect(storage.getDeckCursor(3)).toEqual({
      seed: '00000000000000000000000000000001',
      revision: 'q1.42',
      nextOffset: 7,
      candidateTotal: 35,
      updatedAt: clock.now().toISOString(),
    });
    // Server option order is preserved verbatim.
    expect(engine.currentQuestion.value?.options.map((o) => o.id)).toEqual(
      fixtureRandom.data.questions[0]!.options.map((o) => o.id),
    );
    expect(engine.progress.value).toEqual({
      index: 0,
      answered: 0,
      loaded: 7,
      total: 20,
      correct: 0,
    });

    // Answer all 20 questions across pages 1 (7), 2 (8), and 3 (5).
    for (let i = 0; i < 20; i += 1) {
      clock.advanceMs(1500);
      const q = engine.currentQuestion.value!;
      expect(engine.currentDirection.value).toBe('en-zh');
      // Miss question 0 and 5; answer the rest correctly.
      const chosenId =
        i === 0 || i === 5
          ? q.options.find((opt) => opt.id !== q.answer_id)!.id
          : q.answer_id;
      expect(engine.answer(chosenId)).toBe(true);
      expect(engine.phase.value).toBe('revealed');
      expect(engine.currentAnswer.value?.correct).toBe(i !== 0 && i !== 5);
      await engine.next();
      await flushMicrotasks();
    }

    expect(engine.phase.value).toBe('summary');
    expect(engine.lastSummary.value).toMatchObject({
      sessionId: 'round-id-1',
      source: 'random',
      mode: 'en-zh',
      diff: 3,
      total: 20,
      correct: 18,
      durationMs: 30_000,
      wrongWords: ['harbor', 'word-6'],
    });
    expect(engine.canRetryWrong.value).toBe(true);
    expect(storage.session.value).toBeNull();

    // Verify exact paging sequence: count=10 -> count=10 -> count=min(10, 20-15)=5 with same seed & revision.
    expect(pageRequests).toEqual([
      {seed: '00000000000000000000000000000001', diff: 3, offset: 0, count: 10},
      {seed: '00000000000000000000000000000001', diff: 3, offset: 7, count: 10, revision: 'q1.42'},
      {seed: '00000000000000000000000000000001', diff: 3, offset: 15, count: 5, revision: 'q1.42'},
    ]);
    expect(storage.getDeckCursor(3)?.nextOffset).toBe(20);

    // Round 2 continues the same deck (same seed, same revision, starting at offset 20).
    storage.updatePrefs({roundSize: 10});
    await engine.startRandomRound();
    expect(pageRequests[3]).toEqual({
      seed: '00000000000000000000000000000001',
      diff: 3,
      offset: 20,
      count: 10,
      revision: 'q1.42',
    });
    expect(engine.currentQuestion.value?.prompt.word).toBe('word-21');
    engine.dispose();
  });

  it('follows empty pages with non-null next_offset and stops after 20 consecutive empty pages', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const storage = createQuizStorage({storage: backend, now: clock.now});
    storage.updatePrefs({diff: 1, mode: 'en-zh', roundSize: 10});

    // 1. Two empty pages followed by a populated page -> keeps fetching and enters answering.
    let calls = 0;
    const fetchSomeEmpty = vi.fn<FetchQuizPageFn>(async (req) => {
      calls += 1;
      if (calls <= 2) {
        return makeRandomOk([], {
          offset: req.offset,
          next_offset: req.offset + req.count,
          candidate_total: 1000,
          skipped: req.count,
        });
      }
      const qs = Array.from({length: 10}, (_, i) => makeQuestion(200 + i, `ok-${i}`, 1));
      return makeRandomOk(qs, {
        offset: req.offset,
        next_offset: req.offset + 10,
        candidate_total: 1000,
        skipped: 0,
      });
    });

    const engine1 = createQuizSession({
      storage,
      fetchPage: fetchSomeEmpty,
      now: clock.now,
      generateSeed: makeSeedGenerator(),
    });
    await engine1.startRandomRound();
    expect(calls).toBe(3);
    expect(engine1.phase.value).toBe('answering');
    expect(engine1.notice.value).toBeNull();
    expect(storage.getDeckCursor(1)?.nextOffset).toBe(30);
    engine1.abandon();

    // 2. 20 consecutive empty pages from the start -> stops at 20, 0-question summary, no history recorded.
    let emptyCount = 0;
    const fetchAllEmpty = vi.fn<FetchQuizPageFn>(async (req) => {
      emptyCount += 1;
      return makeRandomOk([], {
        offset: req.offset,
        next_offset: req.offset + req.count,
        candidate_total: 10_000,
        skipped: req.count,
      });
    });

    storage.updatePrefs({diff: 2, roundSize: 10});
    const engine2 = createQuizSession({
      storage,
      fetchPage: fetchAllEmpty,
      now: clock.now,
      generateSeed: makeSeedGenerator(),
    });
    await engine2.startRandomRound();

    expect(emptyCount).toBe(QUIZ_MAX_CONSECUTIVE_EMPTY_PAGES);
    expect(engine2.phase.value).toBe('summary');
    expect(engine2.lastSummary.value?.total).toBe(0);
    expect(engine2.notice.value).toEqual({code: 'empty-pages-limit'});
    expect(storage.history.value.aggregates.totalSessions).toBe(0);
    expect(storage.getDeckCursor(2)?.nextOffset).toBe(200);
  });

  it('handles deck exhaustion mid-round as a short round, keeps nextOffset=null, and starts a new seed on the next round', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const storage = createQuizStorage({storage: backend, now: clock.now});
    storage.updatePrefs({diff: 4, mode: 'en-zh', roundSize: 10});

    const seenSeeds: string[] = [];
    const fetchPage = vi.fn<FetchQuizPageFn>(async (req) => {
      seenSeeds.push(req.seed);
      if (seenSeeds.length === 1) {
        return makeRandomOk(
          [makeQuestion(1, 'alpha', 4), makeQuestion(2, 'beta', 4), makeQuestion(3, 'gamma', 4)],
          {offset: 0, next_offset: 3, candidate_total: 5, skipped: 0},
        );
      }
      if (seenSeeds.length === 2) {
        return makeRandomOk(
          [makeQuestion(4, 'delta', 4), makeQuestion(5, 'epsilon', 4)],
          {offset: 3, next_offset: null, candidate_total: 5, skipped: 0},
        );
      }
      return makeRandomOk(
        Array.from({length: 10}, (_, i) => makeQuestion(50 + i, `fresh-${i}`, 4)),
        {offset: 0, next_offset: 10, candidate_total: 100, skipped: 0},
      );
    });

    const engine = createQuizSession({
      storage,
      fetchPage,
      now: clock.now,
      generateSeed: makeSeedGenerator(),
    });

    await engine.startRandomRound();
    await flushMicrotasks();
    await flushMicrotasks();

    // Prefetch already grabbed page 2 (exhausting deck at 5 questions < roundSize 10).
    expect(seenSeeds).toEqual([
      '00000000000000000000000000000001',
      '00000000000000000000000000000001',
    ]);
    expect(engine.notice.value).toEqual({code: 'deck-exhausted'});
    expect(engine.progress.value.total).toBe(5);
    expect(storage.getDeckCursor(4)).toMatchObject({
      seed: '00000000000000000000000000000001',
      revision: 'q1.42',
      nextOffset: null,
      candidateTotal: 5,
    });

    // Finish the 5-question short round.
    for (let i = 0; i < 5; i += 1) {
      engine.answer(engine.currentQuestion.value!.answer_id);
      await engine.next();
    }
    expect(engine.phase.value).toBe('summary');
    expect(engine.lastSummary.value?.total).toBe(5);
    expect(engine.notice.value).toEqual({code: 'deck-exhausted'});
    expect(storage.history.value.aggregates.totalSessions).toBe(1);

    // Next round starts a brand-new deck with a fresh seed at offset 0 and no revision.
    await engine.startRandomRound();
    expect(fetchPage).toHaveBeenLastCalledWith(
      {seed: '00000000000000000000000000000002', diff: 4, offset: 0, count: 10},
      expect.any(AbortSignal),
    );
    expect(engine.notice.value).toBeNull();
  });

  it('handles HTTP 409 revision-changed mid-round without switching seeds, drops cursor, and handles 0-question 409 cleanly', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const storage = createQuizStorage({storage: backend, now: clock.now});
    storage.updatePrefs({diff: 3, mode: 'en-zh', roundSize: 10});

    const requests: QuizPageRequest[] = [];
    let call = 0;
    const fetchPage = vi.fn<FetchQuizPageFn>(async (req) => {
      requests.push({...req});
      call += 1;
      if (call === 1) {
        return makeRandomOk(
          [
            makeQuestion(1, 'w1', 3),
            makeQuestion(2, 'w2', 3),
            makeQuestion(3, 'w3', 3),
            makeQuestion(4, 'w4', 3),
          ],
          {offset: 0, next_offset: 4, candidate_total: 100, skipped: 0},
        );
      }
      if (call === 2) {
        return {kind: 'revision-changed', detail: 'dataset updated'};
      }
      return makeRandomOk(
        Array.from({length: 10}, (_, i) => makeQuestion(30 + i, `new-${i}`, 3)),
        {offset: 0, next_offset: 10, candidate_total: 100, skipped: 0},
        {revision: 'q1.43', dataset_version: 43},
      );
    });

    const engine = createQuizSession({
      storage,
      fetchPage,
      now: clock.now,
      generateSeed: makeSeedGenerator(),
    });

    await engine.startRandomRound();
    // Answer Q0 -> remaining unanswered loaded = 3 -> triggers prefetch of page 2 -> 409!
    engine.answer(engine.currentQuestion.value!.answer_id);
    await flushMicrotasks();

    expect(requests).toHaveLength(2);
    expect(requests[1]!.seed).toBe(requests[0]!.seed);
    expect(storage.getDeckCursor(3)).toBeNull();
    expect(engine.notice.value).toEqual({code: 'revision-changed-mid-round'});
    expect(engine.progress.value.total).toBe(4);
    expect(engine.session.value?.deck?.nextOffset).toBeNull();

    // Finish remaining 3 questions of the short round -> NO extra page fetch, NO seed switch!
    await engine.next();
    for (let i = 1; i < 4; i += 1) {
      engine.answer(engine.currentQuestion.value!.answer_id);
      await engine.next();
    }
    expect(requests).toHaveLength(2);
    expect(engine.phase.value).toBe('summary');
    expect(engine.lastSummary.value?.total).toBe(4);
    expect(engine.notice.value).toEqual({code: 'revision-changed-mid-round'});

    // Next round starts fresh with a new seed and no revision.
    await engine.startRandomRound();
    expect(requests[2]).toEqual({
      seed: '00000000000000000000000000000002',
      diff: 3,
      offset: 0,
      count: 10,
    });
    engine.abandon();

    // A stale saved cursor meeting a new dataset before the round fetched anything
    // starts a fresh deck in the same round instead of ending it empty.
    const historyCountBefore = storage.history.value.aggregates.totalSessions;
    const staleCursor = storage.getDeckCursor(3);
    expect(staleCursor?.revision).toBe('q1.43');
    const staleRequests: QuizPageRequest[] = [];
    const fetchStale = vi.fn<FetchQuizPageFn>(async (req) => {
      staleRequests.push({...req});
      if (req.revision !== undefined) {
        return {kind: 'revision-changed'};
      }
      return makeRandomOk(
        Array.from({length: 10}, (_, i) => makeQuestion(60 + i, `fresh-${i}`, 3)),
        {offset: 0, next_offset: 10, candidate_total: 100, skipped: 0},
        {revision: 'q1.44', dataset_version: 44},
      );
    });
    const engineStale = createQuizSession({
      storage,
      fetchPage: fetchStale,
      now: clock.now,
      generateSeed: () => 'ffffffffffffffffffffffffffffffff',
    });
    await engineStale.startRandomRound();
    expect(staleRequests).toHaveLength(2);
    expect(staleRequests[0]).toMatchObject({seed: staleCursor!.seed, revision: 'q1.43'});
    expect(staleRequests[1]).toEqual({
      seed: 'ffffffffffffffffffffffffffffffff',
      diff: 3,
      offset: 0,
      count: 10,
    });
    expect(engineStale.phase.value).toBe('answering');
    expect(engineStale.progress.value.total).toBe(10);
    expect(engineStale.notice.value).toEqual({code: 'revision-changed'});
    expect(storage.getDeckCursor(3)).toMatchObject({
      seed: 'ffffffffffffffffffffffffffffffff',
      revision: 'q1.44',
      nextOffset: 10,
    });
    expect(storage.history.value.aggregates.totalSessions).toBe(historyCountBefore);
    engineStale.abandon();

    // A 409 for a request that sent no revision cannot come from the server; it
    // must still end the round instead of restarting forever.
    storage.updatePrefs({diff: 4});
    const fetch409 = vi.fn<FetchQuizPageFn>(async () => ({kind: 'revision-changed'}));
    const engine409 = createQuizSession({
      storage,
      fetchPage: fetch409,
      now: clock.now,
      generateSeed: makeSeedGenerator(),
    });
    await engine409.startRandomRound();
    expect(fetch409).toHaveBeenCalledTimes(1);
    expect(engine409.phase.value).toBe('summary');
    expect(engine409.lastSummary.value?.total).toBe(0);
    expect(engine409.notice.value).toEqual({code: 'revision-changed'});
    expect(storage.getDeckCursor(4)).toBeNull();
    expect(storage.history.value.aggregates.totalSessions).toBe(historyCountBefore);
  });

  it('deduplicates repeated verbatim prompt words within a round and fetches to fill the gap', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const storage = createQuizStorage({storage: backend, now: clock.now});
    storage.updatePrefs({diff: 3, mode: 'en-zh', roundSize: 10});

    const requests: QuizPageRequest[] = [];
    let pageNo = 0;
    const fetchPage = vi.fn<FetchQuizPageFn>(async (req) => {
      requests.push({...req});
      pageNo += 1;
      if (pageNo === 1) {
        // 8 questions where 'dup' appears twice on page 1 -> 7 unique (also tests case-sensitive 'Polish' vs 'polish').
        return makeRandomOk(
          [
            makeQuestion(1, 'dup', 3),
            makeQuestion(2, 'Polish', 3),
            makeQuestion(3, 'polish', 3),
            makeQuestion(4, 'dup', 3),
            makeQuestion(5, 'u4', 3),
            makeQuestion(6, 'u5', 3),
            makeQuestion(7, 'u6', 3),
            makeQuestion(8, 'u7', 3),
          ],
          {offset: 0, next_offset: 8, candidate_total: 100, skipped: 2},
        );
      }
      if (pageNo === 2) {
        // Requested count = 10 - 7 = 3; returns 1 duplicate ('u4') + 2 new -> total 9.
        return makeRandomOk(
          [makeQuestion(5, 'u4', 3), makeQuestion(9, 'u8', 3), makeQuestion(10, 'u9', 3)],
          {offset: 8, next_offset: 11, candidate_total: 100, skipped: 0},
        );
      }
      // Requested count = 10 - 9 = 1 -> fills the final 1-question gap.
      return makeRandomOk([makeQuestion(11, 'u10', 3)], {
        offset: 11,
        next_offset: 12,
        candidate_total: 100,
        skipped: 0,
      });
    });

    const engine = createQuizSession({
      storage,
      fetchPage,
      now: clock.now,
      generateSeed: makeSeedGenerator(),
    });

    await engine.startRandomRound();
    expect(engine.session.value?.questions.map((q) => q.prompt.word)).toEqual([
      'dup',
      'Polish',
      'polish',
      'u4',
      'u5',
      'u6',
      'u7',
    ]);

    // Answer through Q3 (unanswered loaded drops from 7 -> 3) -> prefetches page 2 (count=3).
    for (let i = 0; i < 4; i += 1) {
      engine.answer(engine.currentQuestion.value!.answer_id);
      await engine.next();
    }
    await flushMicrotasks();
    expect(requests[1]?.count).toBe(3);
    expect(engine.session.value?.questions).toHaveLength(9);

    // Continue until unanswered loaded hits 3 again (after Q5 answered -> 9-6=3) -> prefetches page 3 (count=1).
    for (let i = 4; i < 6; i += 1) {
      engine.answer(engine.currentQuestion.value!.answer_id);
      await engine.next();
    }
    await flushMicrotasks();
    expect(requests[2]?.count).toBe(1);
    expect(engine.session.value?.questions.map((q) => q.prompt.word)).toEqual([
      'dup',
      'Polish',
      'polish',
      'u4',
      'u5',
      'u6',
      'u7',
      'u8',
      'u9',
      'u10',
    ]);
  });

  it('persists mixed-mode directions and restores them verbatim on reload and resume', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const storage1 = createQuizStorage({storage: backend, now: clock.now});
    storage1.updatePrefs({diff: 3, mode: 'mixed', roundSize: 10});

    // Deterministic alternating sequence: <0.5 => en-zh, >=0.5 => zh-en.
    const rngValues = [0.1, 0.9, 0.2, 0.8, 0.7, 0.3, 0.6, 0.4, 0.9, 0.1];
    let rngIdx = 0;
    const rng = () => rngValues[rngIdx++ % rngValues.length]!;

    const fetchPage = vi.fn<FetchQuizPageFn>(async () =>
      makeRandomOk(
        Array.from({length: 10}, (_, i) => makeQuestion(1 + i, `mix-${i}`, 3)),
        {offset: 0, next_offset: 10, candidate_total: 100, skipped: 0},
      ),
    );

    const engine1 = createQuizSession({
      storage: storage1,
      fetchPage,
      now: clock.now,
      random: rng,
      generateSeed: makeSeedGenerator(),
    });

    await engine1.startRandomRound();
    const expectedKinds = [
      'en-zh',
      'zh-en',
      'en-zh',
      'zh-en',
      'zh-en',
      'en-zh',
      'zh-en',
      'en-zh',
      'zh-en',
      'en-zh',
    ];
    expect(engine1.session.value?.questions.map((q) => q.kind)).toEqual(expectedKinds);

    // Answer Q0 and Q1, staying on Q1 in the revealed state, then simulate page reload.
    engine1.answer(engine1.currentQuestion.value!.answer_id);
    await engine1.next();
    engine1.answer(engine1.currentQuestion.value!.answer_id);
    expect(engine1.phase.value).toBe('revealed');
    engine1.dispose();

    // Fresh storage + fresh engine (with a completely different RNG) must expose resumable session without auto-starting.
    const storage2 = createQuizStorage({storage: backend, now: clock.now});
    const engine2 = createQuizSession({
      storage: storage2,
      fetchPage,
      now: clock.now,
      random: () => 0.99,
    });
    expect(engine2.phase.value).toBe('idle');
    expect(engine2.hasResumableSession.value).toBe(true);
    expect(engine2.resumableSession.value?.currentIndex).toBe(1);

    await engine2.resume();
    expect(engine2.phase.value).toBe('revealed');
    expect(engine2.progress.value).toEqual({
      index: 1,
      answered: 2,
      loaded: 10,
      total: 10,
      correct: 2,
    });
    expect(engine2.currentDirection.value).toBe('zh-en');
    expect(engine2.session.value?.questions.map((q) => q.kind)).toEqual(expectedKinds);
  });

  it('prefetches in the background at the last 3 unanswered questions without blocking answering or issuing concurrent page requests', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const storage = createQuizStorage({storage: backend, now: clock.now});
    storage.updatePrefs({diff: 3, mode: 'en-zh', roundSize: 20});

    let resolvePage2: ((res: QuizApiResult<QuizRandomData>) => void) | null = null;
    let activeRequests = 0;
    let maxConcurrent = 0;
    const fetchPage = vi.fn<FetchQuizPageFn>((req) => {
      activeRequests += 1;
      maxConcurrent = Math.max(maxConcurrent, activeRequests);
      if (req.offset === 0) {
        activeRequests -= 1;
        return Promise.resolve(
          makeRandomOk(
            Array.from({length: 10}, (_, i) => makeQuestion(1 + i, `p1-${i}`, 3)),
            {offset: 0, next_offset: 10, candidate_total: 100, skipped: 0},
          ),
        );
      }
      return new Promise<QuizApiResult<QuizRandomData>>((resolve) => {
        resolvePage2 = (res) => {
          activeRequests -= 1;
          resolve(res);
        };
      });
    });

    const engine = createQuizSession({
      storage,
      fetchPage,
      now: clock.now,
      generateSeed: makeSeedGenerator(),
    });

    await engine.startRandomRound();
    expect(fetchPage).toHaveBeenCalledTimes(1);

    // Answer Q0..Q5 -> remaining unanswered loaded = 4 (>3) -> no prefetch yet.
    for (let i = 0; i < 6; i += 1) {
      engine.answer(engine.currentQuestion.value!.answer_id);
      await engine.next();
    }
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(engine.isPrefetching.value).toBe(false);

    // Answer Q6 -> remaining unanswered loaded = 10 - 7 = 3 -> triggers single background prefetch!
    engine.answer(engine.currentQuestion.value!.answer_id);
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(engine.phase.value).toBe('revealed');
    expect(engine.isPrefetching.value).toBe(true);

    // Answering Q7, Q8, Q9 stays completely unblocked while page 2 is still in flight, and NEVER starts a 3rd request.
    await engine.next();
    expect(engine.phase.value).toBe('answering');
    for (let i = 7; i <= 9; i += 1) {
      expect(engine.answer(engine.currentQuestion.value!.answer_id)).toBe(true);
      if (i < 9) {
        await engine.next();
      }
    }
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(maxConcurrent).toBe(1);

    // Advancing past Q9 before page 2 resolves transitions to loading and joins the existing in-flight request.
    const waitNext = engine.next();
    expect(engine.phase.value).toBe('loading');
    expect(fetchPage).toHaveBeenCalledTimes(2);

    resolvePage2!(
      makeRandomOk(
        Array.from({length: 10}, (_, i) => makeQuestion(11 + i, `p2-${i}`, 3)),
        {offset: 10, next_offset: 20, candidate_total: 100, skipped: 0},
      ),
    );
    await waitNext;
    expect(engine.phase.value).toBe('answering');
    expect(engine.currentQuestion.value?.prompt.word).toBe('p2-0');
    expect(engine.progress.value).toEqual({
      index: 10,
      answered: 10,
      loaded: 20,
      total: 20,
      correct: 10,
    });
  });

  it('applies wrong-book and history rules across random, review (batches of 5 + mastery + unavailable), and retry rounds', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const storage = createQuizStorage({storage: backend, now: clock.now});
    storage.updatePrefs({diff: 3, mode: 'mixed', roundSize: 10});

    // --- 1. Random round: miss 2 words (one with 4 senses -> capped to 3), get 1 right ---
    const randomQs = [
      makeQuestion(1, 'harbor', 3, true), // 4 senses on answer option
      makeQuestion(2, 'meadow', 3),
      makeQuestion(3, 'orchard', 3),
    ];
    const fetchPage = vi.fn<FetchQuizPageFn>(async () =>
      makeRandomOk(randomQs, {offset: 0, next_offset: null, candidate_total: 3, skipped: 0}, {dataset_version: 55}),
    );

    const reviewBatches: QuizReviewRequest[] = [];
    const fixtureReview = cloneJson(reviewFixture as unknown as QuizEnvelope<QuizReviewData>);
    const fetchReview = vi.fn<FetchQuizReviewFn>(async (req) => {
      reviewBatches.push({...req, words: [...req.words]});
      if (req.words.includes('Xerox')) {
        // Return shared fixture matching ['harbor', 'Xerox', 'zyzzyvas', 'the'] plus extra 5th word if requested.
        const extraAvailable = req.words
          .filter((w) => !['harbor', 'Xerox', 'zyzzyvas', 'the'].includes(w))
          .map((w, idx) => makeQuestion(300 + idx, w, 2));
        return makeReviewOk(
          [fixtureReview.data.questions[0]!, ...extraAvailable],
          fixtureReview.data.unavailable,
          {dataset_version: 56},
        );
      }
      return makeReviewOk(
        req.words.map((w, idx) => makeQuestion(400 + idx, w, 4)),
        [],
        {dataset_version: 56},
      );
    });

    const engine = createQuizSession({
      storage,
      fetchPage,
      fetchReview,
      now: clock.now,
      random: makeSeededRandom(7),
      generateSeed: makeSeedGenerator(),
    });

    await engine.startRandomRound();
    // Miss 'harbor' (Q0), get 'meadow' right (Q1), miss 'orchard' (Q2).
    const q0 = engine.currentQuestion.value!;
    engine.answer(q0.options.find((o) => o.id !== q0.answer_id)!.id);
    await engine.next();
    engine.answer(engine.currentQuestion.value!.answer_id);
    await engine.next();
    const q2 = engine.currentQuestion.value!;
    engine.answer(q2.options.find((o) => o.id !== q2.answer_id)!.id);
    await engine.next();

    expect(engine.phase.value).toBe('summary');
    // Random round: wrong answers added to wrongBook with datasetVersion=55 and <=3 senses; correct word NOT added.
    expect(Object.keys(storage.wrongBook.value.entries).sort()).toEqual(['harbor', 'orchard']);
    expect(storage.wrongBook.value.entries.harbor).toMatchObject({
      word: 'harbor',
      id: 10,
      datasetVersion: 55,
      diff: 3,
      cefr: 'B1',
      wrongCount: 1,
      correctStreak: 0,
      status: 'active',
    });
    expect(storage.wrongBook.value.entries.harbor!.senses).toHaveLength(3);
    expect(storage.history.value.aggregates.totalSessions).toBe(1);
    expect(storage.history.value.aggregates.totalAnswered).toBe(3);
    expect(storage.history.value.aggregates.totalCorrect).toBe(1);

    // --- 2. Retry round: no network, reshuffled options, same directions, no wrongBook/history updates ---
    const origHarborKind = q0.kind;
    const origOrchardKind = q2.kind;
    const origHarborOrder = q0.options.map((o) => o.id);

    const fetchPageCallsBeforeRetry = fetchPage.mock.calls.length;
    const fetchReviewCallsBeforeRetry = fetchReview.mock.calls.length;
    expect(engine.startRetryRound()).toBe(true);
    expect(engine.phase.value).toBe('answering');
    expect(fetchPage).toHaveBeenCalledTimes(fetchPageCallsBeforeRetry);
    expect(fetchReview).toHaveBeenCalledTimes(fetchReviewCallsBeforeRetry);
    expect(engine.session.value?.source).toBe('retry');
    expect(engine.session.value?.questions.map((q) => q.kind)).toEqual([
      origHarborKind,
      origOrchardKind,
    ]);
    // Options are client-side reshuffled (same 4 IDs, reordered with seeded RNG).
    const retryHarborOrder = engine.currentQuestion.value!.options.map((o) => o.id);
    expect([...retryHarborOrder].sort((a, b) => a - b)).toEqual(
      [...origHarborOrder].sort((a, b) => a - b),
    );
    expect(retryHarborOrder).not.toEqual(origHarborOrder);
    // Persisted so a reload can resume the retry session.
    expect(storage.session.value?.source).toBe('retry');

    // Answer both retry questions correctly -> wrongBook & history MUST remain untouched!
    engine.answer(engine.currentQuestion.value!.answer_id);
    await engine.next();
    engine.answer(engine.currentQuestion.value!.answer_id);
    await engine.next();
    expect(engine.phase.value).toBe('summary');
    expect(engine.lastSummary.value?.source).toBe('retry');
    expect(engine.lastSummary.value?.total).toBe(2);
    expect(engine.lastSummary.value?.correct).toBe(2);
    expect(engine.canRetryWrong.value).toBe(false);
    expect(storage.wrongBook.value.entries.harbor!.correctStreak).toBe(0);
    expect(storage.wrongBook.value.entries.harbor!.status).toBe('active');
    expect(storage.history.value.aggregates.totalSessions).toBe(1);

    // --- 3. Review round: 7 words -> batches of 5 + 2, fresh seeds, no revision, unavailable reported & kept in wrongBook ---
    // Seed 'Xerox' into wrongBook to confirm unavailable words are NOT automatically deleted.
    storage.recordWrong({
      word: 'Xerox',
      id: 901,
      datasetVersion: 55,
      diff: 5,
      senses: [{pos: 'n', zh: '施乐'}],
    });

    await engine.startReviewRound([
      'harbor',
      'Xerox',
      'zyzzyvas',
      'the',
      'orchard',
      'extra1',
      'extra2',
    ]);
    await flushMicrotasks();

    // Batch 1 (5 words) returned 2 questions ('harbor', 'orchard') + 3 unavailable, so remaining unanswered <= 3 -> batch 2 (2 words) prefetched!
    expect(reviewBatches).toHaveLength(2);
    expect(reviewBatches[0]!.words).toEqual(['harbor', 'Xerox', 'zyzzyvas', 'the', 'orchard']);
    expect(reviewBatches[1]!.words).toEqual(['extra1', 'extra2']);
    expect(reviewBatches[0]!.seed).not.toBe(reviewBatches[1]!.seed);
    expect(reviewBatches[0]!.revision).toBeUndefined();
    expect(reviewBatches[1]!.revision).toBeUndefined();
    expect(engine.notice.value).toEqual({
      code: 'review-unavailable',
      items: fixtureReview.data.unavailable,
    });
    expect(storage.wrongBook.value.entries.Xerox).toBeDefined();

    // Answer 'harbor' correctly (streak -> 1), miss 'orchard' (wrongCount -> 2), answer extras correctly.
    expect(engine.currentQuestion.value?.prompt.word).toBe('harbor');
    engine.answer(engine.currentQuestion.value!.answer_id);
    await engine.next();
    expect(engine.currentQuestion.value?.prompt.word).toBe('orchard');
    const orchardQ = engine.currentQuestion.value!;
    engine.answer(orchardQ.options.find((o) => o.id !== orchardQ.answer_id)!.id);
    await engine.next();
    engine.answer(engine.currentQuestion.value!.answer_id);
    await engine.next();
    engine.answer(engine.currentQuestion.value!.answer_id);
    await engine.next();

    expect(engine.phase.value).toBe('summary');
    expect(storage.wrongBook.value.entries.harbor!.correctStreak).toBe(1);
    expect(storage.wrongBook.value.entries.harbor!.status).toBe('active');
    expect(storage.wrongBook.value.entries.orchard!.wrongCount).toBe(2);
    expect(storage.wrongBook.value.entries.Xerox).toBeDefined();
    expect(storage.history.value.aggregates.totalSessions).toBe(2);

    // Practice 'harbor' a 2nd time and answer correctly -> mastered!
    await engine.startReviewRound(['harbor']);
    engine.answer(engine.currentQuestion.value!.answer_id);
    await engine.next();
    expect(storage.wrongBook.value.entries.harbor!.correctStreak).toBe(2);
    expect(storage.wrongBook.value.entries.harbor!.status).toBe('mastered');
    expect(storage.history.value.aggregates.totalSessions).toBe(3);

    // All-unavailable review round -> 0-question summary with notice, no completeSession.
    const fetchAllUnavail = vi.fn<FetchQuizReviewFn>(async (req) =>
      makeReviewOk(
        [],
        req.words.map((word) => ({word, reason: 'word_not_found' as const})),
      ),
    );
    const engineUnavail = createQuizSession({
      storage,
      fetchReview: fetchAllUnavail,
      now: clock.now,
      generateSeed: makeSeedGenerator(),
    });
    await engineUnavail.startReviewRound(['Xerox', 'ghost']);
    expect(engineUnavail.phase.value).toBe('summary');
    expect(engineUnavail.lastSummary.value?.total).toBe(0);
    expect(engineUnavail.notice.value).toEqual({
      code: 'review-unavailable',
      items: [
        {word: 'Xerox', reason: 'word_not_found'},
        {word: 'ghost', reason: 'word_not_found'},
      ],
    });
    expect(storage.history.value.aggregates.totalSessions).toBe(3);
    expect(storage.wrongBook.value.entries.Xerox).toBeDefined();
  });

  it('resumes a mid-round session that still needs additional pages', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const storage1 = createQuizStorage({storage: backend, now: clock.now});
    storage1.updatePrefs({diff: 2, mode: 'en-zh', roundSize: 10});

    const pageCalls: QuizPageRequest[] = [];
    const fetchPage = vi.fn<FetchQuizPageFn>(async (req) => {
      pageCalls.push({...req});
      if (req.offset === 0) {
        return makeRandomOk(
          Array.from({length: 5}, (_, i) => makeQuestion(1 + i, `r1-${i}`, 2)),
          {offset: 0, next_offset: 5, candidate_total: 100, skipped: 0},
        );
      }
      return makeRandomOk(
        Array.from({length: 5}, (_, i) => makeQuestion(6 + i, `r2-${i}`, 2)),
        {offset: 5, next_offset: 10, candidate_total: 100, skipped: 0},
      );
    });

    const engine1 = createQuizSession({
      storage: storage1,
      fetchPage,
      now: clock.now,
      generateSeed: makeSeedGenerator(),
    });

    await engine1.startRandomRound();
    // Answer Q0 -> remaining unanswered = 4 (>3, so page 2 not yet fetched).
    engine1.answer(engine1.currentQuestion.value!.answer_id);
    await engine1.next();
    expect(pageCalls).toHaveLength(1);
    engine1.dispose();

    // Reload on Q1 (answering), resume, then answer Q1 -> remaining unanswered = 3 -> fetches page 2!
    const storage2 = createQuizStorage({storage: backend, now: clock.now});
    const engine2 = createQuizSession({
      storage: storage2,
      fetchPage,
      now: clock.now,
    });
    expect(engine2.phase.value).toBe('idle');
    expect(engine2.hasResumableSession.value).toBe(true);

    await engine2.resume();
    expect(engine2.phase.value).toBe('answering');
    expect(engine2.currentQuestion.value?.prompt.word).toBe('r1-1');
    engine2.answer(engine2.currentQuestion.value!.answer_id);
    await flushMicrotasks();

    expect(pageCalls).toHaveLength(2);
    expect(pageCalls[1]).toEqual({
      seed: '00000000000000000000000000000001',
      diff: 2,
      offset: 5,
      count: 5,
      revision: 'q1.42',
    });
    expect(engine2.session.value?.questions).toHaveLength(10);

    // Also test resuming when reloaded right after advancing past all loaded questions (currentIndex === questions.length).
    engine2.dispose();
    const rawSession = JSON.parse(backend.getItem(QUIZ_STORAGE_KEYS.session)!);
    rawSession.data.questions = rawSession.data.questions.slice(0, 5);
    rawSession.data.answers = Array.from({length: 5}, (_, i) => ({
      selectedOptionId: rawSession.data.questions[i].answer_id,
      correct: true,
      answeredAt: clock.now().toISOString(),
    }));
    rawSession.data.currentIndex = 5;
    rawSession.data.revealed = false;
    rawSession.data.deck.nextOffset = 5;
    backend.setItem(QUIZ_STORAGE_KEYS.session, JSON.stringify(rawSession));

    const storage3 = createQuizStorage({storage: backend, now: clock.now});
    const engine3 = createQuizSession({storage: storage3, fetchPage, now: clock.now});
    await engine3.resume();
    expect(engine3.phase.value).toBe('answering');
    expect(engine3.currentQuestion.value?.prompt.word).toBe('r2-0');
    expect(engine3.progress.value.index).toBe(5);
  });

  it('supports abandon() without recording history or reverting deck cursor, and error -> retry() repeating the same request', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const storage = createQuizStorage({storage: backend, now: clock.now});
    storage.updatePrefs({diff: 3, mode: 'en-zh', roundSize: 10});

    const requests: QuizPageRequest[] = [];
    let attempt = 0;
    const fetchPage = vi.fn<FetchQuizPageFn>(async (req) => {
      requests.push({...req});
      attempt += 1;
      if (attempt === 1) {
        return {kind: 'not-ready', detail: 'dataset warming'};
      }
      if (attempt === 2) {
        return {
          kind: 'rate-limited',
          retryAfter: '15',
          retryAfterSeconds: 15,
          detail: 'slow down',
        };
      }
      if (attempt === 3) {
        return {kind: 'error', message: keyedMessage('quiz.error.network')};
      }
      if (attempt === 4) {
        return {kind: 'error', status: 500, message: rawMessage('internal failure')};
      }
      return makeRandomOk(
        Array.from({length: 10}, (_, i) => makeQuestion(1 + i, `ok-${req.offset}-${i}`, 3)),
        {offset: req.offset, next_offset: req.offset + 10, candidate_total: 100, skipped: 0},
      );
    });

    const engine = createQuizSession({
      storage,
      fetchPage,
      now: clock.now,
      generateSeed: makeSeedGenerator(),
    });

    // 1. not-ready -> error phase, retry repeats the EXACT same seed/offset/count.
    await engine.startRandomRound();
    expect(engine.phase.value).toBe('error');
    expect(engine.error.value).toEqual({code: 'not-ready', detail: 'dataset warming'});

    // 2. rate-limited -> error phase with retryAfter metadata.
    await engine.retry();
    expect(engine.phase.value).toBe('error');
    expect(engine.error.value).toEqual({
      code: 'rate-limited',
      retryAfter: '15',
      retryAfterSeconds: 15,
      detail: 'slow down',
    });

    // 3. network error.
    await engine.retry();
    expect(engine.phase.value).toBe('error');
    expect(engine.error.value?.code).toBe('network');

    // 4. http error.
    await engine.retry();
    expect(engine.phase.value).toBe('error');
    expect(engine.error.value).toMatchObject({
      code: 'http-error',
      status: 500,
      detail: 'internal failure',
    });

    // 5. retry succeeds with the exact same request parameters as attempt 1!
    await engine.retry();
    expect(engine.phase.value).toBe('answering');
    expect(engine.error.value).toBeNull();
    expect(requests.every((r) => r.seed === requests[0]!.seed && r.offset === 0 && r.count === 10)).toBe(
      true,
    );

    // Invalid option IDs are ignored while answering; answer() outside answering is ignored.
    expect(engine.answer(999_999)).toBe(false);
    expect(engine.phase.value).toBe('answering');
    expect(engine.answer(engine.currentQuestion.value!.answer_id)).toBe(true);
    expect(engine.answer(engine.currentQuestion.value!.answer_id)).toBe(false);

    // Abandon clears session without recording history, while keeping deck cursor at offset 10.
    engine.abandon();
    expect(engine.phase.value).toBe('idle');
    expect(storage.session.value).toBeNull();
    expect(storage.history.value.aggregates.totalSessions).toBe(0);
    expect(storage.getDeckCursor(3)?.nextOffset).toBe(10);

    // Starting a new round continues at offset 10 (fetched questions from abandoned round were consumed).
    await engine.startRandomRound();
    expect(requests[5]).toEqual({
      seed: requests[0]!.seed,
      diff: 3,
      offset: 10,
      count: 10,
      revision: 'q1.42',
    });
  });

  it('ignores stale responses resolving after abandon() or dispose() and aborts in-flight signals', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const storage = createQuizStorage({storage: backend, now: clock.now});
    storage.updatePrefs({diff: 3, mode: 'en-zh', roundSize: 10});

    const pending: Array<{
      resolve: (res: QuizApiResult<QuizRandomData>) => void;
      signal?: AbortSignal;
    }> = [];
    const fetchPage = vi.fn<FetchQuizPageFn>((_req, signal) => {
      return new Promise<QuizApiResult<QuizRandomData>>((resolve) => {
        pending.push({resolve, signal});
      });
    });

    const engine = createQuizSession({
      storage,
      fetchPage,
      now: clock.now,
      generateSeed: makeSeedGenerator(),
    });

    // 1. abandon() aborts signal and ignores late ok resolution.
    const p1 = engine.startRandomRound();
    expect(engine.phase.value).toBe('loading');
    expect(pending).toHaveLength(1);
    expect(pending[0]!.signal?.aborted).toBe(false);

    engine.abandon();
    await p1;
    expect(pending[0]!.signal?.aborted).toBe(true);
    expect(engine.phase.value).toBe('idle');

    pending[0]!.resolve(
      makeRandomOk(
        [makeQuestion(1, 'stale', 3)],
        {offset: 0, next_offset: 1, candidate_total: 10, skipped: 0},
      ),
    );
    await flushMicrotasks();
    expect(engine.phase.value).toBe('idle');
    expect(engine.session.value).toBeNull();
    expect(storage.session.value).toBeNull();
    expect(storage.getDeckCursor(3)).toBeNull();

    // 2. dispose() aborts signal and ignores late resolution without wiping state unnecessarily.
    const p2 = engine.startRandomRound();
    expect(pending).toHaveLength(2);
    expect(pending[1]!.signal?.aborted).toBe(false);

    engine.dispose();
    await p2;
    expect(pending[1]!.signal?.aborted).toBe(true);

    pending[1]!.resolve({kind: 'error', message: keyedMessage('quiz.error.network')});
    await flushMicrotasks();
    expect(engine.phase.value).toBe('loading');
    expect(engine.error.value).toBeNull();
    expect(storage.getDeckCursor(3)).toBeNull();
  });

  it('records exact completeSession outcomes across mixed diffs/kinds, handles review error->retry and background prefetch error recovery', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const storage = createQuizStorage({storage: backend, now: clock.now});
    storage.updatePrefs({diff: 0, mode: 'mixed', roundSize: 10});

    const completeSpy = vi.spyOn(storage, 'completeSession');

    // 1. Mixed-difficulty random round (diff=0) with 2 questions (diff 1 and diff 5) -> verify exact outcomes & 0-question exhaustion.
    const rngSeq = [0.1, 0.9]; // q0 -> en-zh, q1 -> zh-en
    let rngIdx = 0;
    const fetchPage = vi.fn<FetchQuizPageFn>(async () =>
      makeRandomOk(
        [makeQuestion(1, 'easy', 1), makeQuestion(2, 'hard', 5)],
        {offset: 0, next_offset: null, candidate_total: 2, skipped: 0},
      ),
    );
    const engine = createQuizSession({
      storage,
      fetchPage,
      now: clock.now,
      random: () => rngSeq[rngIdx++ % rngSeq.length]!,
      generateSeed: makeSeedGenerator(),
      generateSessionId: () => 'mixed-diff-round',
    });

    await engine.startRandomRound();
    clock.advanceMs(2000);
    engine.answer(engine.currentQuestion.value!.answer_id); // diff 1, en-zh, true
    await engine.next();
    clock.advanceMs(3000);
    const q1 = engine.currentQuestion.value!;
    engine.answer(q1.options.find((o) => o.id !== q1.answer_id)!.id); // diff 5, zh-en, false
    await engine.next();

    expect(completeSpy).toHaveBeenCalledTimes(1);
    expect(completeSpy).toHaveBeenCalledWith({
      sessionId: 'mixed-diff-round',
      source: 'random',
      mode: 'mixed',
      diff: 0,
      durationMs: 5000,
      completedAt: clock.now().toISOString(),
      outcomes: [
        {diff: 1, kind: 'en-zh', correct: true},
        {diff: 5, kind: 'zh-en', correct: false},
      ],
      wrongWords: ['hard'],
    });

    // 2. 0-question exhaustion -> summary total=0, completeSession NOT called.
    const fetchEmptyExhausted = vi.fn<FetchQuizPageFn>(async () =>
      makeRandomOk([], {offset: 0, next_offset: null, candidate_total: 0, skipped: 0}),
    );
    const engineEmpty = createQuizSession({
      storage,
      fetchPage: fetchEmptyExhausted,
      now: clock.now,
      generateSeed: makeSeedGenerator(),
    });
    await engineEmpty.startRandomRound();
    expect(engineEmpty.phase.value).toBe('summary');
    expect(engineEmpty.lastSummary.value?.total).toBe(0);
    expect(engineEmpty.notice.value).toEqual({code: 'deck-exhausted'});
    expect(completeSpy).toHaveBeenCalledTimes(1);

    // 3. Review error keeps pendingReviewWords intact; retry() repeats the same batch cleanly.
    let reviewAttempts = 0;
    const reviewWordsSent: string[][] = [];
    const fetchReview = vi.fn<FetchQuizReviewFn>(async (req) => {
      reviewWordsSent.push([...req.words]);
      reviewAttempts += 1;
      if (reviewAttempts === 1) {
        return {kind: 'error', status: 200, message: keyedMessage('quiz.error.invalidResponse')};
      }
      return makeReviewOk([makeQuestion(10, 'hard', 5)], []);
    });
    const engineReview = createQuizSession({
      storage,
      fetchReview,
      now: clock.now,
      random: () => 0.1,
      generateSeed: makeSeedGenerator(),
    });
    await engineReview.startReviewRound(['hard']);
    expect(engineReview.phase.value).toBe('error');
    expect(engineReview.error.value?.code).toBe('invalid-response');
    expect(storage.session.value?.pendingReviewWords).toEqual(['hard']);

    await engineReview.retry();
    expect(engineReview.phase.value).toBe('answering');
    expect(reviewWordsSent).toEqual([['hard'], ['hard']]);

    // 4. Background prefetch failure does not interrupt answering; advancing past loaded questions surfaces error and retry() recovers.
    storage.updatePrefs({diff: 5, mode: 'en-zh', roundSize: 10});
    let page2Attempts = 0;
    const fetchPrefetchFail = vi.fn<FetchQuizPageFn>(async (req) => {
      if (req.offset === 0) {
        return makeRandomOk(
          [makeQuestion(21, 'q1', 5), makeQuestion(22, 'q2', 5), makeQuestion(23, 'q3', 5)],
          {offset: 0, next_offset: 3, candidate_total: 100, skipped: 0},
        );
      }
      page2Attempts += 1;
      if (page2Attempts <= 2) {
        return {kind: 'error', message: keyedMessage('quiz.error.network')};
      }
      return makeRandomOk(
        Array.from({length: 7}, (_, i) => makeQuestion(30 + i, `q${i + 4}`, 5)),
        {offset: 3, next_offset: 10, candidate_total: 100, skipped: 0},
      );
    });
    const enginePrefetch = createQuizSession({
      storage,
      fetchPage: fetchPrefetchFail,
      now: clock.now,
      generateSeed: makeSeedGenerator(),
    });

    await enginePrefetch.startRandomRound();
    await flushMicrotasks();
    // Background prefetch failed (attempt 1), yet answering Q0..Q2 stays uninterrupted!
    expect(page2Attempts).toBe(1);
    expect(enginePrefetch.phase.value).toBe('answering');
    for (let i = 0; i < 3; i += 1) {
      expect(enginePrefetch.answer(enginePrefetch.currentQuestion.value!.answer_id)).toBe(true);
      if (i < 2) {
        await enginePrefetch.next();
      }
    }
    // Advancing past Q2 tries foreground page 2 (attempt 2 fails) -> error phase -> retry() (attempt 3 succeeds!).
    await enginePrefetch.next();
    expect(page2Attempts).toBe(2);
    expect(enginePrefetch.phase.value).toBe('error');
    expect(enginePrefetch.error.value?.code).toBe('network');

    await enginePrefetch.retry();
    expect(page2Attempts).toBe(3);
    expect(enginePrefetch.phase.value).toBe('answering');
    expect(enginePrefetch.currentQuestion.value?.prompt.word).toBe('q4');
  });

  it('returns one shared detached useQuizSession() instance that survives caller effectScope disposal', () => {
    resetSharedQuizSession();
    try {
      let fromFirstScope: ReturnType<typeof useQuizSession> | undefined;
      const scopeA = effectScope();
      scopeA.run(() => {
        fromFirstScope = useQuizSession();
      });
      // Stopping the caller's component scope must NOT dispose the shared detached session.
      scopeA.stop();

      const fromSecondCall = useQuizSession();
      expect(fromSecondCall).toBe(fromFirstScope);
    } finally {
      resetSharedQuizSession();
    }
  });

  it('restarts with a fresh deck on 409 when questions are buffered but zero answers have been recorded', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const storage = createQuizStorage({storage: backend, now: clock.now});
    storage.updatePrefs({diff: 3, mode: 'en-zh', roundSize: 10});

    const requests: QuizPageRequest[] = [];
    let call = 0;
    const fetchPage = vi.fn<FetchQuizPageFn>(async (req) => {
      requests.push({...req});
      call += 1;
      // Page 1 returns 3 questions (<= prefetch threshold 3) -> immediate prefetch of page 2 while answers.length === 0.
      if (call === 1) {
        return makeRandomOk(
          [makeQuestion(1, 'old-0', 3), makeQuestion(2, 'old-1', 3), makeQuestion(3, 'old-2', 3)],
          {offset: 0, next_offset: 3, candidate_total: 100, skipped: 0},
          {revision: 'q1.42', dataset_version: 42},
        );
      }
      // Page 2 returns 409 before the user has answered anything!
      if (call === 2) {
        return {kind: 'revision-changed'};
      }
      // Restarted fresh deck (new seed, offset 0, no revision).
      return makeRandomOk(
        Array.from({length: 10}, (_, i) => makeQuestion(100 + i, `new-${i}`, 3)),
        {offset: 0, next_offset: 10, candidate_total: 100, skipped: 0},
        {revision: 'q1.43', dataset_version: 43},
      );
    });

    const engine = createQuizSession({
      storage,
      fetchPage,
      now: clock.now,
      generateSeed: makeSeedGenerator(),
    });

    await engine.startRandomRound();
    await flushMicrotasks();
    await flushMicrotasks();

    expect(requests).toHaveLength(3);
    expect(requests[2]!.seed).not.toBe(requests[0]!.seed);
    expect(requests[2]!.offset).toBe(0);
    expect(requests[2]!.revision).toBeUndefined();
    expect(engine.phase.value).toBe('answering');
    expect(engine.notice.value).toEqual({code: 'revision-changed'});
    expect(engine.currentQuestion.value?.prompt.word).toBe('new-0');
    expect(engine.session.value?.questions.map((q) => q.prompt.word)).toHaveLength(10);
    expect(engine.session.value?.questions.some((q) => q.prompt.word.startsWith('old-'))).toBe(false);
    engine.dispose();
  });

  it('guards against cross-tab session changes via storage events and pre-answer verification, and detaches listeners on dispose', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const storageA = createQuizStorage({storage: backend, now: clock.now});
    const storageB = createQuizStorage({storage: backend, now: clock.now});
    storageA.updatePrefs({diff: 3, mode: 'en-zh', roundSize: 10});

    const page = makeRandomOk(
      [makeQuestion(1, 'alpha', 3), makeQuestion(2, 'beta', 3)],
      {offset: 0, next_offset: null, candidate_total: 2, skipped: 0},
    );
    const fetchPage = vi.fn<FetchQuizPageFn>(async () => page);

    const engineA = createQuizSession({
      storage: storageA,
      fetchPage,
      now: clock.now,
      generateSeed: makeSeedGenerator(),
    });
    const engineB = createQuizSession({
      storage: storageB,
      fetchPage,
      now: clock.now,
      generateSeed: makeSeedGenerator(),
    });

    try {
      // 1. Both tabs hold the same saved round; Tab B answers Q0 first -> Tab A's pre-answer check stops without double-counting wrong book.
      await engineA.startRandomRound();
      storageB.reload();
      await engineB.resume();

      const q0 = engineB.currentQuestion.value!;
      const wrongOptId = q0.options.find((o) => o.id !== q0.answer_id)!.id;
      expect(engineB.answer(wrongOptId)).toBe(true);
      expect(storageB.wrongBook.value.entries['alpha']?.wrongCount).toBe(1);

      // Tab A tries to answer Q0 before receiving a storage event -> detects updated answers.length, stops cleanly, does not write or double-count!
      const rawBeforeTabA = backend.getItem(QUIZ_STORAGE_KEYS.session);
      expect(engineA.answer(wrongOptId)).toBe(false);
      expect(engineA.phase.value).toBe('idle');
      expect(engineA.notice.value).toEqual({code: 'session-changed-externally'});
      expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(rawBeforeTabA);
      storageA.reload();
      expect(storageA.wrongBook.value.entries['alpha']?.wrongCount).toBe(1);
      expect(engineA.resumableSession.value?.answers).toHaveLength(1);

      // 2. Storage event for key removal (Clear all in Tab B) stops an active loading round in Tab A without recreating ode-quiz-session.
      let resolveSlow!: (res: QuizApiResult<QuizRandomData>) => void;
      const slowEngine = createQuizSession({
        storage: storageA,
        fetchPage: vi.fn<FetchQuizPageFn>(
          () =>
            new Promise((resolve) => {
              resolveSlow = resolve;
            }),
        ),
        now: clock.now,
      });
      const loadingPromise = slowEngine.startRandomRound();
      expect(slowEngine.phase.value).toBe('loading');

      backend.removeItem(QUIZ_STORAGE_KEYS.session);
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: QUIZ_STORAGE_KEYS.session,
          oldValue: rawBeforeTabA,
          newValue: null,
        }),
      );
      await loadingPromise;

      expect(slowEngine.phase.value).toBe('idle');
      expect(slowEngine.notice.value).toEqual({code: 'session-changed-externally'});

      // Even if the cancelled request resolves later, it must NOT recreate ode-quiz-session.
      resolveSlow(page);
      await flushMicrotasks();
      expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBeNull();
      slowEngine.dispose();

      // 3. Storage event with key === null (localStorage.clear()) stops a revealed round without writing.
      backend.clear();
      storageB.reload();
      await engineB.startRandomRound();
      expect(engineB.answer(engineB.currentQuestion.value!.answer_id)).toBe(true);
      expect(engineB.phase.value).toBe('revealed');

      backend.clear();
      window.dispatchEvent(new StorageEvent('storage', {key: null}));
      expect(engineB.phase.value).toBe('idle');
      expect(engineB.notice.value).toEqual({code: 'session-changed-externally'});
      expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBeNull();

      // 4. Listener removal on resetSharedQuizSession().
      const removeSpy = vi.spyOn(window, 'removeEventListener');
      resetSharedQuizSession();
      useQuizSession();
      resetSharedQuizSession();
      expect(removeSpy).toHaveBeenCalledWith('storage', expect.any(Function));
    } finally {
      engineA.dispose();
      engineB.dispose();
      resetSharedQuizSession();
    }
  });

  it('keeps a fully answered session when history persistence fails and settles idempotently on resume without re-counting wrong book', async () => {
    const map = new Map<string, string>();
    let failHistoryWrite = false;
    const flakyBackend: Storage = {
      get length(): number {
        return map.size;
      },
      clear(): void {
        map.clear();
      },
      getItem(key: string): string | null {
        return map.has(key) ? (map.get(key) ?? null) : null;
      },
      key(index: number): string | null {
        return Array.from(map.keys())[index] ?? null;
      },
      removeItem(key: string): void {
        map.delete(key);
      },
      setItem(key: string, value: string): void {
        if (failHistoryWrite && key === QUIZ_STORAGE_KEYS.history) {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
        map.set(key, value);
      },
    };

    const clock = makeClock();
    const storage1 = createQuizStorage({storage: flakyBackend, now: clock.now});
    storage1.updatePrefs({diff: 3, mode: 'en-zh', roundSize: 10});

    const q0 = makeQuestion(1, 'harbor', 3);
    const wrongOpt = q0.options.find((o) => o.id !== q0.answer_id)!.id;
    const fetchPage = vi.fn<FetchQuizPageFn>(async () =>
      makeRandomOk([q0], {offset: 0, next_offset: null, candidate_total: 1, skipped: 0}),
    );

    const engine1 = createQuizSession({storage: storage1, fetchPage, now: clock.now});
    await engine1.startRandomRound();
    engine1.answer(wrongOpt);
    expect(storage1.wrongBook.value.entries['harbor']?.wrongCount).toBe(1);

    // Fail history write during settlement -> summary still displays, storage degrades, and saved session stays intact!
    failHistoryWrite = true;
    await engine1.next();
    expect(engine1.phase.value).toBe('summary');
    expect(engine1.lastSummary.value?.total).toBe(1);
    expect(storage1.storageMode.value).toBe('memory');
    expect(flakyBackend.getItem(QUIZ_STORAGE_KEYS.session)).not.toBeNull();
    expect(flakyBackend.getItem(QUIZ_STORAGE_KEYS.history)).toBeNull();
    engine1.dispose();

    // Later reload after storage recovers: resume settles idempotently, writes history, clears session, and never re-counts wrong book.
    failHistoryWrite = false;
    const storage2 = createQuizStorage({storage: flakyBackend, now: clock.now});
    const engine2 = createQuizSession({storage: storage2, fetchPage, now: clock.now});
    expect(engine2.hasResumableSession.value).toBe(true);
    await engine2.resume();

    expect(engine2.phase.value).toBe('summary');
    expect(engine2.lastSummary.value?.total).toBe(1);
    expect(storage2.history.value.aggregates.totalSessions).toBe(1);
    expect(storage2.wrongBook.value.entries['harbor']?.wrongCount).toBe(1);
    expect(flakyBackend.getItem(QUIZ_STORAGE_KEYS.session)).toBeNull();
    expect(flakyBackend.getItem(QUIZ_STORAGE_KEYS.history)).not.toBeNull();
    engine2.dispose();
  });

  it('clears saved session if history already durably contains sessionId and ignores inconsistent saved sessions on reload', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const q0 = makeQuestion(1, 'harbor', 3);

    // 1. Pre-populate history and matching fully-answered session with same sessionId.
    const storage1 = createQuizStorage({storage: backend, now: clock.now});
    storage1.completeSession({
      sessionId: 'dup-sess-1',
      source: 'random',
      mode: 'en-zh',
      diff: 3,
      durationMs: 1000,
      completedAt: clock.now().toISOString(),
      outcomes: [{diff: 3, kind: 'en-zh', correct: true}],
      wrongWords: [],
    });
    storage1.saveSession({
      sessionId: 'dup-sess-1',
      source: 'random',
      mode: 'en-zh',
      diff: 3,
      roundSize: 10,
      deck: {seed: '00000000000000000000000000000001', revision: 'q1.42', nextOffset: null},
      questions: [{...q0, kind: 'en-zh'}],
      answers: [{selectedOptionId: q0.answer_id, correct: true, answeredAt: clock.now().toISOString()}],
      currentIndex: 0,
      revealed: true,
      pendingReviewWords: [],
      startedAt: clock.now().toISOString(),
      updatedAt: clock.now().toISOString(),
    });

    const engine1 = createQuizSession({storage: storage1, now: clock.now});
    await engine1.resume();
    expect(engine1.phase.value).toBe('summary');
    expect(storage1.history.value.aggregates.totalSessions).toBe(1);
    expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBeNull();
    engine1.dispose();

    // 2. Inconsistent saved session (duplicate prompt words) -> no resume card, no writes until user starts a round.
    const inconsistentRaw = JSON.stringify({
      schemaVersion: 1,
      updatedAt: clock.now().toISOString(),
      data: {
        sessionId: 'bad-dup-q',
        source: 'random',
        mode: 'en-zh',
        diff: 3,
        roundSize: 10,
        deck: null,
        questions: [
          {...q0, kind: 'en-zh'},
          {...q0, kind: 'en-zh'},
        ],
        answers: [],
        currentIndex: 0,
        revealed: false,
        pendingReviewWords: [],
        startedAt: clock.now().toISOString(),
        updatedAt: clock.now().toISOString(),
      },
    });
    backend.setItem(QUIZ_STORAGE_KEYS.session, inconsistentRaw);
    const setSpy = vi.spyOn(backend, 'setItem');
    const storage2 = createQuizStorage({storage: backend, now: clock.now});
    const engine2 = createQuizSession({storage: storage2, now: clock.now});
    expect(engine2.hasResumableSession.value).toBe(false);
    expect(engine2.resumableSession.value).toBeNull();
    expect(setSpy).not.toHaveBeenCalled();
    engine2.dispose();
  });

  it('transitions to network error on unexpected foreground abort so retry works, while ignoring stale aborts, and supports full reset() + startRetryRound() phase guard', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const storage = createQuizStorage({storage: backend, now: clock.now});

    let pageCalls = 0;
    const fetchPage = vi.fn<FetchQuizPageFn>(async () => {
      pageCalls += 1;
      if (pageCalls === 1) {
        return {kind: 'aborted'};
      }
      return makeRandomOk(
        [makeQuestion(1, 'harbor', 3)],
        {offset: 0, next_offset: null, candidate_total: 1, skipped: 0},
      );
    });

    const engine = createQuizSession({storage, fetchPage, now: clock.now});
    await engine.startRandomRound();
    // Foreground abort on current epoch -> error phase with network code (not stuck in loading!).
    expect(engine.phase.value).toBe('error');
    expect(engine.error.value?.code).toBe('network');

    // Retry succeeds.
    await engine.retry();
    expect(engine.phase.value).toBe('answering');
    const q0 = engine.currentQuestion.value!;
    const wrongOpt = q0.options.find((o) => o.id !== q0.answer_id)!.id;

    // startRetryRound() must do nothing outside 'summary'.
    expect(engine.startRetryRound()).toBe(false);
    expect(engine.canRetryWrong.value).toBe(false);

    engine.answer(wrongOpt);
    await engine.next();
    expect(engine.phase.value).toBe('summary');
    expect(engine.canRetryWrong.value).toBe(true);
    expect(engine.lastSummary.value).not.toBeNull();
    expect(engine.lastWrongQuestions.value).toHaveLength(1);

    // Full reset() wipes summary, wrong questions, notice, error, and returns to idle.
    engine.reset();
    expect(engine.phase.value).toBe('idle');
    expect(engine.lastSummary.value).toBeNull();
    expect(engine.lastWrongQuestions.value).toEqual([]);
    expect(engine.canRetryWrong.value).toBe(false);
    expect(engine.notice.value).toBeNull();
    expect(engine.error.value).toBeNull();
    expect(engine.startRetryRound()).toBe(false);
    engine.dispose();
  });

  it('supports opt-in listen-zh rounds and keeps mixed mode strictly en-zh / zh-en', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const storage = createQuizStorage({storage: backend, now: clock.now});

    // 1. Mixed mode never emits listen-zh across the full [0, 1) random spectrum.
    storage.updatePrefs({diff: 2, mode: 'mixed', roundSize: 10});
    const mixedRandomValues = [0, 0.1, 0.49, 0.5, 0.75, 0.999];
    let randIdx = 0;
    const mixedFetch = vi.fn<FetchQuizPageFn>(async () =>
      makeRandomOk(
        Array.from({length: 6}, (_, i) => makeQuestion(100 + i, `mixed-${i}`, 2)),
        {offset: 0, next_offset: null, candidate_total: 6, skipped: 0},
      ),
    );
    const mixedEngine = createQuizSession({
      storage,
      fetchPage: mixedFetch,
      now: clock.now,
      random: () => mixedRandomValues[randIdx++ % mixedRandomValues.length]!,
    });
    await mixedEngine.startRandomRound();
    const mixedKinds = mixedEngine.session.value!.questions.map((q) => q.kind);
    expect(mixedKinds).toHaveLength(6);
    expect(mixedKinds.every((k) => k === 'en-zh' || k === 'zh-en')).toBe(true);
    expect(mixedKinds).not.toContain('listen-zh');
    mixedEngine.abandon();
    mixedEngine.dispose();

    // 2. Opt-in listen-zh mode assigns listen-zh to every question and settles into byKind['listen-zh'].
    storage.updatePrefs({diff: 2, mode: 'listen-zh', roundSize: 10});
    const listenFetch = vi.fn<FetchQuizPageFn>(async () =>
      makeRandomOk(
        [makeQuestion(201, 'echo', 2), makeQuestion(202, 'melody', 2)],
        {offset: 0, next_offset: null, candidate_total: 2, skipped: 0},
      ),
    );
    const listenEngine = createQuizSession({
      storage,
      fetchPage: listenFetch,
      now: clock.now,
    });
    await listenEngine.startRandomRound();
    expect(listenEngine.currentDirection.value).toBe('listen-zh');
    expect(listenEngine.session.value!.questions.map((q) => q.kind)).toEqual([
      'listen-zh',
      'listen-zh',
    ]);

    // Answer Q1 right, Q2 wrong, then settle.
    const q0 = listenEngine.currentQuestion.value!;
    listenEngine.answer(q0.answer_id);
    await listenEngine.next();
    expect(listenEngine.currentDirection.value).toBe('listen-zh');
    const q1 = listenEngine.currentQuestion.value!;
    const wrongOpt = q1.options.find((o) => o.id !== q1.answer_id)!.id;
    listenEngine.answer(wrongOpt);
    await listenEngine.next();

    expect(listenEngine.phase.value).toBe('summary');
    expect(storage.history.value.aggregates.byKind['listen-zh']).toEqual({
      answered: 2,
      correct: 1,
    });
    expect(storage.history.value.recentSessions[0]?.mode).toBe('listen-zh');
    listenEngine.dispose();
  });

  describe('skip mastered words in random rounds (avoidMastered)', () => {
    it('drops mastered words verbatim, keeps active words, fetches extra pages to fill the round, advances cursor, and respects avoidMastered=false', async () => {
      const backend = createMemoryStorage();
      const clock = makeClock();
      const storage = createQuizStorage({storage: backend, now: clock.now});
      storage.updatePrefs({diff: 2, mode: 'en-zh', roundSize: 10, avoidMastered: true});

      // Mark w-1 and w-3 as mastered; keep w-2 active.
      for (const word of ['w-1', 'w-2', 'w-3']) {
        storage.recordWrong({
          word,
          id: Number(word.slice(2)),
          datasetVersion: 42,
          diff: 2,
          senses: [{pos: 'n', zh: `${word} 含义`, en: `${word} def`}],
        });
      }
      storage.markMastered('w-1');
      storage.markMastered('w-3');

      const requestedOffsets: Array<{offset: number; count: number}> = [];
      const fetchPage = vi.fn<FetchQuizPageFn>(async (req) => {
        requestedOffsets.push({offset: req.offset, count: req.count});
        if (req.offset === 0) {
          return makeRandomOk(
            Array.from({length: 10}, (_, i) => makeQuestion(i + 1, `w-${i + 1}`, 2)),
            {offset: 0, next_offset: 10, candidate_total: 20, skipped: 0},
          );
        }
        return makeRandomOk(
          Array.from({length: req.count}, (_, i) => makeQuestion(11 + i, `w-${11 + i}`, 2)),
          {offset: 10, next_offset: 10 + req.count, candidate_total: 20, skipped: 0},
        );
      });

      const engine = createQuizSession({storage, fetchPage, now: clock.now});
      await engine.startRandomRound();

      // Page 1 dropped w-1 & w-3 (kept active w-2 -> 8 loaded), leaving a gap of 2;
      // background prefetch or foreground follow-up fetches offset=10, count=2 on answer/next.
      expect(engine.phase.value).toBe('answering');
      const loadedWords = engine.session.value!.questions.map((q) => q.prompt.word);
      expect(loadedWords).not.toContain('w-1');
      expect(loadedWords).not.toContain('w-3');
      expect(loadedWords).toContain('w-2');
      // Cursor advanced past the skipped words to offset 10 (and then 12 once page 2 fills the gap).
      expect(requestedOffsets[0]).toEqual({offset: 0, count: 10});

      // Advance until prefetch fills the remaining 2 questions to reach 10.
      for (let i = 0; i < 6; i += 1) {
        engine.answer(engine.currentQuestion.value!.answer_id);
        await engine.next();
      }
      await Promise.resolve();
      const allWords = engine.session.value!.questions.map((q) => q.prompt.word);
      expect(allWords).toHaveLength(10);
      expect(allWords).toContain('w-11');
      expect(allWords).toContain('w-12');
      expect(allWords).not.toContain('w-1');
      expect(allWords).not.toContain('w-3');
      expect(requestedOffsets[1]).toEqual({offset: 10, count: 2});
      expect(storage.getDeckCursor(2)?.nextOffset).toBe(12);
      // Full round filled -> no mastered-skipped-short-round notice.
      expect(engine.notice.value).toBeNull();
      engine.abandon();
      engine.dispose();

      // With avoidMastered=false, mastered words appear in random rounds.
      storage.saveDeckCursor(2, null);
      storage.updatePrefs({avoidMastered: false});
      const engineOff = createQuizSession({storage, fetchPage, now: clock.now});
      await engineOff.startRandomRound();
      const wordsWithPrefOff = engineOff.session.value!.questions.map((q) => q.prompt.word);
      expect(wordsWithPrefOff).toContain('w-1');
      expect(wordsWithPrefOff).toContain('w-3');
      expect(wordsWithPrefOff).toHaveLength(10);
      engineOff.abandon();
      engineOff.dispose();
    });

    it('emits mastered-skipped-short-round on short or empty finish via exhaustion or empty-page cap, and leaves review & retry unaffected', async () => {
      const backend = createMemoryStorage();
      const clock = makeClock();
      const storage = createQuizStorage({storage: backend, now: clock.now});
      storage.updatePrefs({diff: 1, mode: 'en-zh', roundSize: 10, avoidMastered: true});

      // Mark m-0..m-9 as mastered.
      for (let i = 0; i < 10; i += 1) {
        storage.recordWrong({
          word: `m-${i}`,
          id: 500 + i,
          datasetVersion: 42,
          diff: 1,
          senses: [{pos: 'n', zh: '词义', en: 'meaning'}],
        });
        storage.markMastered(`m-${i}`);
      }

      // 1. Exhaustion leaving 0 questions because all candidates were mastered.
      const fetchAllMastered = vi.fn<FetchQuizPageFn>(async () =>
        makeRandomOk(
          [makeQuestion(500, 'm-0', 1), makeQuestion(501, 'm-1', 1)],
          {offset: 0, next_offset: null, candidate_total: 2, skipped: 0},
        ),
      );
      const engineEmpty = createQuizSession({storage, fetchPage: fetchAllMastered, now: clock.now});
      await engineEmpty.startRandomRound();
      expect(engineEmpty.phase.value).toBe('summary');
      expect(engineEmpty.lastSummary.value?.total).toBe(0);
      expect(engineEmpty.notice.value).toEqual({code: 'mastered-skipped-short-round'});
      expect(storage.history.value.aggregates.totalSessions).toBe(0);
      engineEmpty.dispose();

      // 2. Empty-page cap tripped after 20 pages of mastered words -> mastered-specific notice.
      let capOffset = 0;
      const fetchCapMastered = vi.fn<FetchQuizPageFn>(async (req) => {
        capOffset = req.offset;
        return makeRandomOk(
          [makeQuestion(500 + (capOffset % 10), `m-${capOffset % 10}`, 1)],
          {offset: req.offset, next_offset: req.offset + 1, candidate_total: 500, skipped: 0},
        );
      });
      storage.saveDeckCursor(1, null);
      const engineCap = createQuizSession({storage, fetchPage: fetchCapMastered, now: clock.now});
      await engineCap.startRandomRound();
      expect(fetchCapMastered).toHaveBeenCalledTimes(QUIZ_MAX_CONSECUTIVE_EMPTY_PAGES);
      expect(engineCap.phase.value).toBe('summary');
      expect(engineCap.notice.value).toEqual({code: 'mastered-skipped-short-round'});
      engineCap.dispose();

      // 3. Review (practice) and retry rounds are NEVER filtered by mastered words.
      const fetchReview = vi.fn<FetchQuizReviewFn>(async () =>
        makeReviewOk([makeQuestion(500, 'm-0', 1)], []),
      );
      const engineReview = createQuizSession({storage, fetchReview, now: clock.now});
      await engineReview.startReviewRound(['m-0']);
      expect(engineReview.phase.value).toBe('answering');
      expect(engineReview.currentQuestion.value?.prompt.word).toBe('m-0');

      // Miss m-0 in review, mark it mastered again, and retry -> retry round still includes m-0!
      const wrongOpt = engineReview.currentQuestion.value!.options.find(
        (o) => o.id !== engineReview.currentQuestion.value!.answer_id,
      )!.id;
      engineReview.answer(wrongOpt);
      await engineReview.next();
      expect(engineReview.phase.value).toBe('summary');
      storage.markMastered('m-0');
      expect(engineReview.startRetryRound()).toBe(true);
      expect(engineReview.phase.value).toBe('answering');
      expect(engineReview.currentQuestion.value?.prompt.word).toBe('m-0');
      engineReview.dispose();

      // 4. Resume snapshots mastered words for subsequent random pages.
      const backendResume = createMemoryStorage();
      const storageResume = createQuizStorage({storage: backendResume, now: clock.now});
      storageResume.updatePrefs({diff: 2, mode: 'en-zh', roundSize: 10, avoidMastered: true});
      storageResume.recordWrong({
        word: 'skip-on-resume',
        id: 801,
        datasetVersion: 42,
        diff: 2,
        senses: [{pos: 'n', zh: '跳过', en: 'skip'}],
      });
      storageResume.markMastered('skip-on-resume');
      storageResume.saveSession({
        sessionId: 'resume-mastered-1',
        source: 'random',
        mode: 'en-zh',
        diff: 2,
        roundSize: 10,
        deck: {
          seed: '00000000000000000000000000000009',
          revision: 'q1.42',
          nextOffset: 1,
          candidateTotal: 3,
        },
        questions: [{...makeQuestion(800, 'initial-q', 2), kind: 'en-zh'}],
        answers: [],
        currentIndex: 0,
        revealed: false,
        pendingReviewWords: [],
        startedAt: clock.now().toISOString(),
        updatedAt: clock.now().toISOString(),
        datasetVersion: 42,
      });
      const fetchResume = vi.fn<FetchQuizPageFn>(async () =>
        makeRandomOk(
          [makeQuestion(801, 'skip-on-resume', 2), makeQuestion(802, 'fresh-after-resume', 2)],
          {offset: 1, next_offset: null, candidate_total: 3, skipped: 0},
        ),
      );
      const engineResume = createQuizSession({
        storage: storageResume,
        fetchPage: fetchResume,
        now: clock.now,
      });
      await engineResume.resume();
      engineResume.answer(engineResume.currentQuestion.value!.answer_id);
      await engineResume.next();
      const resumedWords = engineResume.session.value!.questions.map((q) => q.prompt.word);
      expect(resumedWords).toEqual(['initial-q', 'fresh-after-resume']);
      expect(engineResume.currentQuestion.value?.prompt.word).toBe('fresh-after-resume');
      expect(engineResume.notice.value).toEqual({code: 'mastered-skipped-short-round'});
      engineResume.dispose();
    });
  });

  describe('exam word-list filter (tag)', () => {
    it('keeps cursors separate per (diff, tag), resumes legacy untagged cursor, resends tag on resume, and scopes 409 per deck key', async () => {
      const backend = createMemoryStorage();
      const clock = makeClock();
      const storage = createQuizStorage({storage: backend, now: clock.now});

      // Seed a legacy untagged '3' cursor and verify untagged random round resumes it cleanly.
      storage.saveDeckCursor(3, {
        seed: '00000000000000000000000000000011',
        revision: 'q1.42',
        nextOffset: 10,
        candidateTotal: 500,
        updatedAt: clock.now().toISOString(),
      });

      const requests: QuizPageRequest[] = [];
      const fetchPage = vi.fn<FetchQuizPageFn>(async (req) => {
        requests.push({...req});
        if (
          req.tag === 'cet4' &&
          req.seed === '00000000000000000000000000000022' &&
          req.revision === 'q1.42'
        ) {
          return {kind: 'revision-changed'};
        }
        return makeRandomOk(
          [makeQuestion(req.offset + 1, `${req.tag ?? 'all'}-${req.offset + 1}`, 3)],
          {
            offset: req.offset,
            next_offset: req.offset + 1,
            candidate_total: 500,
            skipped: 0,
          },
        );
      });

      const engine = createQuizSession({storage, fetchPage, now: clock.now});

      // 1. Untagged round continues legacy '3' cursor at offset=10 with no tag.
      storage.updatePrefs({diff: 3, tag: null, roundSize: 10});
      await engine.startRandomRound();
      expect(requests[0]).toMatchObject({
        seed: '00000000000000000000000000000011',
        diff: 3,
        offset: 10,
        revision: 'q1.42',
      });
      expect(requests[0]!.tag).toBeUndefined();
      engine.abandon();

      // 2. Tagged 'cet4' round starts its own deck at offset=0 without disturbing untagged '3'.
      storage.updatePrefs({diff: 3, tag: 'cet4', roundSize: 10});
      await engine.startRandomRound();
      const cet4First = requests.find((r) => r.tag === 'cet4')!;
      expect(cet4First.offset).toBe(0);
      expect(cet4First.tag).toBe('cet4');
      expect(storage.getDeckCursor(3)?.seed).toBe('00000000000000000000000000000011');
      expect(storage.getDeckCursor(3, 'cet4')?.seed).toBe(cet4First.seed);
      engine.dispose();

      // 3. Reload & resume resends tag='cet4' on subsequent pages.
      const resumedRequests: QuizPageRequest[] = [];
      const fetchResume = vi.fn<FetchQuizPageFn>(async (req) => {
        resumedRequests.push({...req});
        return makeRandomOk(
          [makeQuestion(900 + req.offset, `resumed-${req.offset}`, 3)],
          {offset: req.offset, next_offset: null, candidate_total: req.offset + 1, skipped: 0},
        );
      });
      const storage2 = createQuizStorage({storage: backend, now: clock.now});
      const engine2 = createQuizSession({storage: storage2, fetchPage: fetchResume, now: clock.now});
      await engine2.resume();
      // Step to the last loaded question to trigger prefetch/load of next page.
      while (engine2.phase.value === 'answering') {
        engine2.answer(engine2.currentQuestion.value!.answer_id);
        await engine2.next();
      }
      expect(resumedRequests.length).toBeGreaterThan(0);
      expect(resumedRequests.every((r) => r.tag === 'cet4')).toBe(true);
      expect(engine2.lastSummary.value?.tag).toBe('cet4');
      expect(storage2.history.value.recentSessions[0]?.tag).toBe('cet4');
      engine2.dispose();

      // 4. 409 revision-changed on '3:cet4' drops only '3:cet4' and leaves untagged '3' intact.
      storage2.saveDeckCursor(3, {
        seed: '00000000000000000000000000000022',
        revision: 'q1.42',
        nextOffset: 5,
        candidateTotal: 1424,
        updatedAt: clock.now().toISOString(),
      }, 'cet4');
      const engine3 = createQuizSession({storage: storage2, fetchPage, now: clock.now});
      await engine3.startRandomRound();
      expect(storage2.getDeckCursor(3)?.seed).toBe('00000000000000000000000000000011');
      expect(storage2.getDeckCursor(3, 'cet4')?.seed).not.toBe(
        '00000000000000000000000000000022',
      );
      engine3.dispose();
    });

    it('returns to setup on empty tagged pool (candidate_total=0) and reports small-pool exhaustion via deck-exhausted', async () => {
      const backend = createMemoryStorage();
      const clock = makeClock();
      const storage = createQuizStorage({storage: backend, now: clock.now});
      storage.updatePrefs({diff: 5, tag: 'zk', roundSize: 10});

      // 1. Empty pool -> returns directly to idle (setup) with empty-tag-pool notice, no session or history.
      const fetchEmpty = vi.fn<FetchQuizPageFn>(async () =>
        makeRandomOk([], {offset: 0, next_offset: null, candidate_total: 0, skipped: 0}),
      );
      const engineEmpty = createQuizSession({storage, fetchPage: fetchEmpty, now: clock.now});
      await engineEmpty.startRandomRound();
      expect(engineEmpty.phase.value).toBe('idle');
      expect(engineEmpty.notice.value).toEqual({code: 'empty-tag-pool', tag: 'zk'});
      expect(storage.session.value).toBeNull();
      expect(storage.history.value.aggregates.totalSessions).toBe(0);
      engineEmpty.dispose();

      // 2. Small pool (candidate_total=2 < roundSize=10) -> reuses deck-exhausted with smallPool=true.
      const fetchSmall = vi.fn<FetchQuizPageFn>(async () =>
        makeRandomOk(
          [makeQuestion(1, 'zk-c1-1', 5), makeQuestion(2, 'zk-c1-2', 5)],
          {offset: 0, next_offset: null, candidate_total: 2, skipped: 0},
        ),
      );
      const engineSmall = createQuizSession({storage, fetchPage: fetchSmall, now: clock.now});
      await engineSmall.startRandomRound();
      expect(engineSmall.phase.value).toBe('answering');
      expect(engineSmall.progress.value.total).toBe(2);
      expect(engineSmall.notice.value).toEqual({
        code: 'deck-exhausted',
        tag: 'zk',
        candidateTotal: 2,
        smallPool: true,
      });
      expect(storage.getDeckCursor(5, 'zk')?.nextOffset).toBeNull();
      engineSmall.dispose();
    });

    it('returns to setup with insufficient-pool when offset=0 has candidates but zero questions assemble', async () => {
      const backend = createMemoryStorage();
      const clock = makeClock();
      const storage = createQuizStorage({storage: backend, now: clock.now});
      storage.updatePrefs({diff: 2, tag: 'zk', roundSize: 10});

      const fetchUnplayable = vi.fn<FetchQuizPageFn>(async () =>
        makeRandomOk([], {offset: 0, next_offset: null, candidate_total: 2, skipped: 2}),
      );
      const engine = createQuizSession({storage, fetchPage: fetchUnplayable, now: clock.now});
      await engine.startRandomRound();
      expect(engine.phase.value).toBe('idle');
      expect(engine.notice.value).toEqual({
        code: 'insufficient-pool',
        tag: 'zk',
        candidateTotal: 2,
      });
      expect(storage.session.value).toBeNull();
      expect(storage.getDeckCursor(2, 'zk')).toBeNull();
      engine.dispose();

      // Multi-page fresh unplayable pool (candidate_total=15 > 10) also returns to idle with insufficient-pool
      let calls = 0;
      const fetchMultiUnplayable = vi.fn<FetchQuizPageFn>(async () => {
        calls += 1;
        return calls === 1
          ? makeRandomOk([], {offset: 0, next_offset: 10, candidate_total: 15, skipped: 10})
          : makeRandomOk([], {offset: 10, next_offset: null, candidate_total: 15, skipped: 5});
      });
      const engineMulti = createQuizSession({storage, fetchPage: fetchMultiUnplayable, now: clock.now});
      await engineMulti.startRandomRound();
      expect(engineMulti.phase.value).toBe('idle');
      expect(engineMulti.notice.value).toEqual({
        code: 'insufficient-pool',
        tag: 'zk',
        candidateTotal: 15,
      });
      engineMulti.dispose();

      // Tail cursor exhaustion (offset=10 > 0 on playable 12-word pool) settles with candidateTotal=12 so Next Round reshuffles cleanly
      storage.updatePrefs({diff: 4, tag: null, roundSize: 10});
      storage.saveDeckCursor(
        4,
        {seed: 'a'.repeat(32), revision: 'q1.42', nextOffset: 10, candidateTotal: 12, updatedAt: clock.now().toISOString()},
        null,
      );
      const fetchTailSkip = vi.fn<FetchQuizPageFn>(async () =>
        makeRandomOk([], {offset: 10, next_offset: null, candidate_total: 12, skipped: 2}),
      );
      const engineTail = createQuizSession({storage, fetchPage: fetchTailSkip, now: clock.now});
      await engineTail.startRandomRound();
      expect(engineTail.phase.value).toBe('summary');
      expect(engineTail.notice.value).toEqual({code: 'deck-exhausted'});
      expect(engineTail.isEmptyPoolExhausted.value).toBe(false);
      engineTail.dispose();
    });
  });

  it('stops a stale tab when another tab prefetches more questions or advances the deck cursor', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();

    // Seed a shared random session (roundSize 20) with 10 questions loaded, nextOffset=10.
    const page1Questions = Array.from({length: 10}, (_, i) => ({
      ...makeQuestion(i + 1, `p1-${i + 1}`, 3),
      kind: 'en-zh' as const,
    }));
    const page2Questions = Array.from({length: 10}, (_, i) => makeQuestion(i + 11, `p2-${i + 1}`, 3));

    const storage1 = createQuizStorage({storage: backend, now: clock.now});
    storage1.updatePrefs({diff: 3, mode: 'en-zh', roundSize: 20});
    storage1.saveSession({
      sessionId: 'shared-prefetch-sess',
      source: 'random',
      mode: 'en-zh',
      diff: 3,
      roundSize: 20,
      deck: {
        seed: '00000000000000000000000000000055',
        revision: 'q1.42',
        nextOffset: 10,
        candidateTotal: 100,
      },
      questions: page1Questions,
      answers: [],
      currentIndex: 0,
      revealed: false,
      pendingReviewWords: [],
      startedAt: clock.now().toISOString(),
      updatedAt: clock.now().toISOString(),
      datasetVersion: 42,
    });

    const storage2 = createQuizStorage({storage: backend, now: clock.now});

    let resolveTab2Prefetch: ((res: QuizApiResult<QuizRandomData>) => void) | null = null;
    const fetchTab1 = vi.fn<FetchQuizPageFn>(async () =>
      makeRandomOk(page2Questions, {offset: 10, next_offset: 20, candidate_total: 100, skipped: 0}),
    );
    const fetchTab2 = vi.fn<FetchQuizPageFn>(
      () =>
        new Promise((resolve) => {
          resolveTab2Prefetch = resolve;
        }),
    );

    const tab1 = createQuizSession({storage: storage1, fetchPage: fetchTab1, now: clock.now});
    const tab2 = createQuizSession({storage: storage2, fetchPage: fetchTab2, now: clock.now});

    // Both tabs resume at index 0 (10 loaded, nextOffset=10).
    await tab1.resume();
    await tab2.resume();

    // Advance Tab 1 to question 7 (remaining = 3 -> triggers prefetch of page 2) WITHOUT Tab 2 getting storage events.
    // To isolate the prefetch fingerprint itself (same answers.length & currentIndex on Tab 2!),
    // directly simulate Tab 1 prefetching page 2 (questions.length 10 -> 20, nextOffset 10 -> 20)
    // while Tab 2 starts a stale prefetch from index 7 after answering equally or before answering:
    // Actually: let Tab 1 directly save the prefetched 20-question session (same answers=0, currentIndex=0!)
    // and verify Tab 2's in-flight prefetch and next() both detect the changed questions.length / deck cursor!
    const prefetchedInTab1: QuizSessionData = {
      ...tab1.session.value!,
      deck: {
        seed: '00000000000000000000000000000055',
        revision: 'q1.42',
        nextOffset: 20,
        candidateTotal: 100,
      },
      questions: [
        ...page1Questions,
        ...page2Questions.map((q) => ({...q, kind: 'en-zh' as const})),
      ],
    };
    storage1.saveSession(prefetchedInTab1);

    // 1. Tab 2 answers/navigates with stale questions.length=10, nextOffset=10 (even though answers.length=0 & currentIndex=0 matched!)
    expect(tab2.answer(page1Questions[0]!.answer_id)).toBe(false);
    expect(tab2.phase.value).toBe('idle');
    expect(tab2.notice.value).toEqual({code: 'session-changed-externally'});
    // Tab 1's 20-question session was NOT overwritten by Tab 2.
    expect(storage1.reloadSession()).toMatchObject({
      status: 'ok',
      session: {questions: expect.arrayContaining([expect.objectContaining({prompt: expect.objectContaining({word: 'p2-10'})})])},
    });

    // 2. Also verify an in-flight prefetch resolving in a stale Tab 2 stops without overwriting Tab 1's session.
    storage1.saveSession({
      ...prefetchedInTab1,
      questions: page1Questions.slice(0, 3),
      deck: {
        seed: '00000000000000000000000000000055',
        revision: 'q1.42',
        nextOffset: 10,
        candidateTotal: 100,
      },
    });
    const storage2b = createQuizStorage({storage: backend, now: clock.now});
    const tab2b = createQuizSession({storage: storage2b, fetchPage: fetchTab2, now: clock.now});
    await tab2b.resume(); // remaining = 3 <= QUIZ_PREFETCH_THRESHOLD -> starts background prefetch in tab2b!
    expect(fetchTab2).toHaveBeenCalledTimes(1);

    // Meanwhile Tab 1 finishes its own prefetch and persists 13 questions + nextOffset=20.
    storage1.saveSession({
      ...prefetchedInTab1,
      questions: [
        ...page1Questions.slice(0, 3),
        ...page2Questions.map((q) => ({...q, kind: 'en-zh' as const})),
      ],
      deck: {
        seed: '00000000000000000000000000000055',
        revision: 'q1.42',
        nextOffset: 20,
        candidateTotal: 100,
      },
    });

    // Now Tab 2b's stale prefetch resolves -> must stopForExternalSessionChange and NOT overwrite storage!
    resolveTab2Prefetch!(
      makeRandomOk(
        [makeQuestion(999, 'stale-tab2-word', 3)],
        {offset: 10, next_offset: 11, candidate_total: 100, skipped: 0},
      ),
    );
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(tab2b.phase.value).toBe('idle');
    expect(tab2b.notice.value).toEqual({code: 'session-changed-externally'});
    const persisted = storage1.reloadSession();
    expect(persisted.status).toBe('ok');
    if (persisted.status === 'ok') {
      expect(persisted.session?.questions).toHaveLength(13);
      expect(persisted.session?.deck?.nextOffset).toBe(20);
      expect(persisted.session?.questions.some((q) => q.prompt.word === 'stale-tab2-word')).toBe(false);
    }

    tab1.dispose();
    tab2.dispose();
    tab2b.dispose();
  });

  it('re-checks stored session before starting random, review, or retry rounds so an unshown unfinished round is never clobbered', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const storageA = createQuizStorage({storage: backend, now: clock.now});
    const storageB = createQuizStorage({storage: backend, now: clock.now});
    storageA.updatePrefs({diff: 3, mode: 'en-zh', roundSize: 10});

    const page = makeRandomOk(
      [makeQuestion(1, 'alpha', 3), makeQuestion(2, 'beta', 3)],
      {offset: 0, next_offset: null, candidate_total: 2, skipped: 0},
    );
    const fetchPageA = vi.fn<FetchQuizPageFn>(async () => page);
    const fetchReviewA = vi.fn<FetchQuizReviewFn>(async () =>
      makeReviewOk([makeQuestion(1, 'alpha', 3)], []),
    );
    const fetchPageB = vi.fn<FetchQuizPageFn>(async () => page);

    const engineA = createQuizSession({
      storage: storageA,
      fetchPage: fetchPageA,
      fetchReview: fetchReviewA,
      now: clock.now,
      generateSeed: makeSeedGenerator(),
      generateSessionId: () => 'tab-a-session',
    });
    const engineB = createQuizSession({
      storage: storageB,
      fetchPage: fetchPageB,
      now: clock.now,
      generateSeed: makeSeedGenerator(),
      generateSessionId: () => 'tab-b-session',
    });

    try {
      // Tab A sits on setup with no resumable session while Tab B starts and answers Q0.
      expect(engineA.resumableSession.value).toBeNull();
      await engineB.startRandomRound();
      expect(engineB.answer(engineB.currentQuestion.value!.answer_id)).toBe(true);
      const rawTabB = backend.getItem(QUIZ_STORAGE_KEYS.session);
      expect(rawTabB).not.toBeNull();

      // 1. Tab A clicks Start random without having shown Tab B's round -> refuses to replace, surfaces resume card.
      await engineA.startRandomRound();
      expect(fetchPageA).not.toHaveBeenCalled();
      expect(engineA.phase.value).toBe('idle');
      expect(engineA.resumableSession.value?.sessionId).toBe('tab-b-session');
      expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(rawTabB);

      // 2. Stale Tab A trying startReviewRound directly also refuses to replace an unshown round.
      const sharedStorageA = createQuizStorage({storage: backend, now: clock.now});
      sharedStorageA.clearSession();
      storageB.saveSession(engineB.session.value!);
      const engineA2 = createQuizSession({
        storage: sharedStorageA,
        fetchReview: fetchReviewA,
        now: clock.now,
        generateSeed: makeSeedGenerator(),
      });
      // Simulate stale snapshot where sharedStorageA hasn't loaded Tab B's session yet.
      expect(engineA2.resumableSession.value).toBeNull();
      await engineA2.startReviewRound(['alpha']);
      expect(fetchReviewA).not.toHaveBeenCalled();
      expect(engineA2.phase.value).toBe('idle');
      expect(engineA2.resumableSession.value?.sessionId).toBe('tab-b-session');
      expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(rawTabB);
      engineA2.dispose();

      // 3. Summary screen trying startRetryRound refuses to overwrite another tab's unfinished round.
      const storageRetry = createQuizStorage({storage: backend, now: clock.now});
      const engineRetry = createQuizSession({
        storage: storageRetry,
        fetchPage: vi.fn<FetchQuizPageFn>(async () =>
          makeRandomOk(
            [makeQuestion(1, 'alpha', 3)],
            {offset: 0, next_offset: null, candidate_total: 1, skipped: 0},
          ),
        ),
        now: clock.now,
        generateSeed: makeSeedGenerator(),
        generateSessionId: () => 'tab-retry-summary',
      });
      // First clear backend, finish a 1-question round wrong so engineRetry sits on summary with canRetryWrong=true.
      backend.removeItem(QUIZ_STORAGE_KEYS.session);
      storageRetry.reloadSession();
      await engineRetry.startRandomRound();
      const q0 = engineRetry.currentQuestion.value!;
      engineRetry.answer(q0.options.find((o) => o.id !== q0.answer_id)!.id);
      await engineRetry.next();
      expect(engineRetry.phase.value).toBe('summary');
      expect(engineRetry.canRetryWrong.value).toBe(true);

      // Restore Tab B's unfinished round while engineRetry is on summary.
      storageB.saveSession(engineB.session.value!);
      expect(engineRetry.startRetryRound()).toBe(false);
      expect(engineRetry.phase.value).toBe('idle');
      expect(engineRetry.resumableSession.value?.sessionId).toBe('tab-b-session');
      expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(rawTabB);
      engineRetry.dispose();

      // 4. Now that Tab A DOES show Tab B's round on setup, clicking Start again explicitly discards and starts.
      await engineA.startRandomRound();
      expect(fetchPageA).toHaveBeenCalledTimes(1);
      expect(engineA.phase.value).toBe('answering');
      expect(engineA.session.value?.sessionId).toBe('tab-a-session');
    } finally {
      engineA.dispose();
      engineB.dispose();
    }
  });

  it('never deletes another tab round when abandoning from summary, error, or a superseded active round', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const storageA = createQuizStorage({storage: backend, now: clock.now});
    const storageB = createQuizStorage({storage: backend, now: clock.now});
    storageA.updatePrefs({diff: 3, mode: 'en-zh', roundSize: 10});

    const singleQuestion = makeRandomOk(
      [makeQuestion(1, 'alpha', 3)],
      {offset: 0, next_offset: null, candidate_total: 1, skipped: 0},
    );
    const twoQuestions = makeRandomOk(
      [makeQuestion(1, 'alpha', 3), makeQuestion(2, 'beta', 3)],
      {offset: 0, next_offset: null, candidate_total: 2, skipped: 0},
    );

    let failA = false;
    const engineA = createQuizSession({
      storage: storageA,
      fetchPage: vi.fn<FetchQuizPageFn>(async () =>
        failA
          ? {kind: 'error', message: keyedMessage('quiz.error.network')}
          : singleQuestion,
      ),
      now: clock.now,
      generateSeed: makeSeedGenerator(),
      generateSessionId: () => 'tab-a-round',
    });
    const engineB = createQuizSession({
      storage: storageB,
      fetchPage: vi.fn<FetchQuizPageFn>(async () => twoQuestions),
      now: clock.now,
      generateSeed: makeSeedGenerator(),
      generateSessionId: () => 'tab-b-round',
    });

    try {
      // 1. Tab A finishes its round and stays on summary; Tab B starts a new round.
      await engineA.startRandomRound();
      engineA.answer(engineA.currentQuestion.value!.answer_id);
      await engineA.next();
      expect(engineA.phase.value).toBe('summary');

      await engineB.startRandomRound();
      engineB.answer(engineB.currentQuestion.value!.answer_id);
      const rawTabB = backend.getItem(QUIZ_STORAGE_KEYS.session);
      expect(rawTabB).not.toBeNull();

      // Leaving summary via abandon() must NOT delete Tab B's stored round.
      engineA.abandon();
      expect(engineA.phase.value).toBe('idle');
      expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(rawTabB);
      expect(engineA.resumableSession.value?.sessionId).toBe('tab-b-round');

      // 2. Error screen: Tab A fails on start, Tab B saves a round -> Tab A Back to settings keeps Tab B's round.
      backend.removeItem(QUIZ_STORAGE_KEYS.session);
      storageA.reloadSession();
      failA = true;
      await engineA.startRandomRound();
      expect(engineA.phase.value).toBe('error');

      await engineB.startRandomRound();
      engineB.answer(engineB.currentQuestion.value!.answer_id);
      const rawTabB2 = backend.getItem(QUIZ_STORAGE_KEYS.session);

      engineA.abandon();
      expect(engineA.phase.value).toBe('idle');
      expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(rawTabB2);
      expect(engineA.resumableSession.value?.sessionId).toBe('tab-b-round');

      // 3. Active round superseded in storage: Tab A's abandon() only deletes its own sessionId, not Tab B's.
      backend.removeItem(QUIZ_STORAGE_KEYS.session);
      storageA.reloadSession();
      failA = false;
      await engineA.startRandomRound();
      expect(engineA.phase.value).toBe('answering');

      storageB.saveSession(engineB.session.value!);
      const staleSnapshot = engineA.session.value!;
      expect(engineA.abandon()).toBe(false);
      expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(rawTabB2);

      // 4. discardResumable() refuses to delete when expected snapshot no longer matches storage, and deletes when it matches.
      expect(engineA.discardResumable(staleSnapshot)).toBe(false);
      expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(rawTabB2);
      expect(engineA.discardResumable(engineB.session.value!)).toBe(true);
      expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBeNull();
    } finally {
      engineA.dispose();
      engineB.dispose();
    }
  });

  it('keeps the same review batch seed across retries until the batch succeeds or the round ends', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const storage = createQuizStorage({storage: backend, now: clock.now});
    storage.updatePrefs({mode: 'en-zh', roundSize: 10});

    const words = ['w1', 'w2', 'w3', 'w4', 'w5', 'w6'];
    const seedsSeen: Array<{seed: string; words: readonly string[]}> = [];
    let attempt = 0;

    const fetchReview = vi.fn<FetchQuizReviewFn>(async (req) => {
      seedsSeen.push({seed: req.seed, words: [...req.words]});
      attempt += 1;
      // Fail first attempt of batch 1, succeed on retry; fail prefetch of batch 2, succeed on foreground retry.
      if (attempt === 1 || attempt === 3) {
        return {kind: 'error', message: keyedMessage('quiz.error.network')};
      }
      return makeReviewOk(
        req.words.map((w, idx) => makeQuestion(attempt * 10 + idx + 1, w, 3)),
        [],
      );
    });

    const engine = createQuizSession({
      storage,
      fetchReview,
      now: clock.now,
      generateSeed: makeSeedGenerator(),
    });

    try {
      // 1. Batch 1 fails on attempt 1 -> retry() reuses batch 1's exact seed.
      await engine.startReviewRound(words);
      expect(engine.phase.value).toBe('error');
      await engine.retry();
      expect(engine.phase.value).toBe('answering');
      expect(seedsSeen[0]?.words).toEqual(['w1', 'w2', 'w3', 'w4', 'w5']);
      expect(seedsSeen[1]?.words).toEqual(['w1', 'w2', 'w3', 'w4', 'w5']);
      expect(seedsSeen[1]?.seed).toBe(seedsSeen[0]?.seed);

      // 2. Answering triggers background prefetch for batch 2 (new seed) which fails on attempt 3;
      // advancing past batch 1 retries batch 2 with that same batch 2 seed.
      for (let i = 0; i < 5; i += 1) {
        engine.answer(engine.currentQuestion.value!.answer_id);
        if (i === 1) {
          await flushMicrotasks();
        }
        await engine.next();
      }
      expect(engine.phase.value).toBe('answering');
      expect(seedsSeen).toHaveLength(4);
      expect(seedsSeen[2]?.words).toEqual(['w6']);
      expect(seedsSeen[2]?.seed).not.toBe(seedsSeen[0]?.seed);
      expect(seedsSeen[3]?.words).toEqual(['w6']);
      expect(seedsSeen[3]?.seed).toBe(seedsSeen[2]?.seed);

      // 3. Abandoning a failed batch clears the saved seed so a new round gets a fresh seed.
      engine.abandon();
      attempt = 0;
      await engine.startReviewRound(['w1']);
      expect(engine.phase.value).toBe('error');
      const failedRoundSeed = seedsSeen[4]!.seed;
      expect(failedRoundSeed).not.toBe(seedsSeen[2]!.seed);
      engine.abandon();
      await engine.startReviewRound(['w1']);
      expect(seedsSeen[5]!.seed).not.toBe(failedRoundSeed);
    } finally {
      engine.dispose();
    }
  });

  it('does not offer a finished settled round as unfinished when storage is blocked in memory mode', async () => {
    const clock = makeClock();
    const blockedStorage = createQuizStorage({storage: null, now: clock.now});
    blockedStorage.updatePrefs({diff: 3, mode: 'en-zh', roundSize: 10});

    const q0 = makeQuestion(1, 'harbor', 3);
    const wrongOpt = q0.options.find((o) => o.id !== q0.answer_id)!.id;
    const fetchPage = vi.fn<FetchQuizPageFn>(async () =>
      makeRandomOk([q0], {offset: 0, next_offset: null, candidate_total: 1, skipped: 0}),
    );
    const fetchReview = vi.fn<FetchQuizReviewFn>(async () => makeReviewOk([q0], []));

    const engine = createQuizSession({
      storage: blockedStorage,
      fetchPage,
      fetchReview,
      now: clock.now,
    });
    try {
      await engine.startRandomRound();
      engine.answer(wrongOpt);
      await engine.next();

      expect(engine.phase.value).toBe('summary');
      // Session is still kept in storage after non-persistent settlement, yet must NOT count as resumable/unfinished.
      expect(blockedStorage.session.value).not.toBeNull();
      expect(engine.hasResumableSession.value).toBe(false);
      expect(engine.resumableSession.value).toBeNull();

      // Even after clearing history in memory mode, that already-settled round must not reappear as unfinished.
      blockedStorage.clearHistory();
      expect(engine.hasResumableSession.value).toBe(false);
      expect(engine.resumableSession.value).toBeNull();

      // Starting a new review round from summary proceeds cleanly without being blocked by the settled session.
      await engine.startReviewRound(['harbor']);
      expect(fetchReview).toHaveBeenCalledTimes(1);
      expect(engine.phase.value).toBe('answering');
    } finally {
      engine.dispose();
    }
  });

  it('never skips paused entries under avoidMastered, re-activates paused entries on miss, and records first miss on manually added words', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const storage = createQuizStorage({storage: backend, now: clock.now});
    storage.updatePrefs({diff: 3, mode: 'en-zh', roundSize: 10, avoidMastered: true});

    // Seed: 'pausedWord' (paused with 1 miss), 'manualWord' (0 misses, no dates), 'masteredWord' (mastered).
    storage.recordWrong({
      word: 'pausedWord',
      id: 1,
      datasetVersion: 42,
      diff: 3,
      senses: [{pos: 'n', zh: '暂停词'}],
    });
    storage.removeFromPractice('pausedWord');
    storage.addToPractice({
      word: 'manualWord',
      id: 2,
      datasetVersion: 42,
      diff: 3,
      senses: [{pos: 'n', zh: '手动词'}],
    });
    storage.recordWrong({
      word: 'masteredWord',
      id: 3,
      datasetVersion: 42,
      diff: 3,
      senses: [{pos: 'n', zh: '已掌握词'}],
    });
    storage.markMastered('masteredWord');

    const qPaused = makeQuestion(1, 'pausedWord', 3);
    const qManual = makeQuestion(2, 'manualWord', 3);
    const qMastered = makeQuestion(3, 'masteredWord', 3);

    const engine = createQuizSession({
      storage,
      fetchPage: vi.fn<FetchQuizPageFn>(async () =>
        makeRandomOk([qMastered, qPaused, qManual], {
          offset: 0,
          next_offset: null,
          candidate_total: 3,
          skipped: 0,
        }),
      ),
      now: clock.now,
    });
    try {
      await engine.startRandomRound();
      // masteredWord skipped; pausedWord and manualWord are BOTH asked!
      expect(engine.session.value?.questions.map((q) => q.prompt.word)).toEqual([
        'pausedWord',
        'manualWord',
      ]);

      // Miss pausedWord -> unpaused and wrongCount increments to 2.
      clock.advanceMs(60_000);
      const wrongPaused = qPaused.options.find((o) => o.id !== qPaused.answer_id)!.id;
      engine.answer(wrongPaused);
      expect(storage.wrongBook.value.entries['pausedWord']?.paused).toBeUndefined();
      expect(storage.wrongBook.value.entries['pausedWord']?.wrongCount).toBe(2);

      // Miss manualWord -> wrongCount becomes 1 and both miss dates are set.
      await engine.next();
      clock.advanceMs(60_000);
      const missTs = clock.now().toISOString();
      const wrongManual = qManual.options.find((o) => o.id !== qManual.answer_id)!.id;
      engine.answer(wrongManual);
      expect(storage.wrongBook.value.entries['manualWord']?.wrongCount).toBe(1);
      expect(storage.wrongBook.value.entries['manualWord']?.firstWrongAt).toBe(missTs);
      expect(storage.wrongBook.value.entries['manualWord']?.lastWrongAt).toBe(missTs);
    } finally {
      engine.dispose();
    }
  });

  it('preserves newer answers on the same sessionId when abandoning from error/loading or discarding a stale resume card', async () => {
    const backend = createMemoryStorage();
    const clock = makeClock();
    const storageA = createQuizStorage({storage: backend, now: clock.now});
    const storageB = createQuizStorage({storage: backend, now: clock.now});
    storageA.updatePrefs({mode: 'en-zh', roundSize: 10});

    const words = ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7', 'w8', 'w9', 'w10'];
    let failBatch2InA = true;
    let holdBatch2Loading = false;
    let releaseBatch2!: (res: QuizApiResult<QuizReviewData>) => void;

    const makeBatchOk = (reqWords: readonly string[], offset: number) =>
      makeReviewOk(
        reqWords.map((w, idx) => makeQuestion(offset + idx + 1, w, 3)),
        [],
      );

    const engineA = createQuizSession({
      storage: storageA,
      fetchReview: vi.fn<FetchQuizReviewFn>(async (req) => {
        if (req.words[0] === 'w1') {
          return makeBatchOk(req.words, 0);
        }
        if (holdBatch2Loading) {
          return await new Promise<QuizApiResult<QuizReviewData>>((resolve) => {
            releaseBatch2 = resolve;
          });
        }
        if (failBatch2InA) {
          return {kind: 'error', message: keyedMessage('quiz.error.network')};
        }
        return makeBatchOk(req.words, 5);
      }),
      now: clock.now,
      generateSeed: makeSeedGenerator(),
      generateSessionId: () => 'shared-review-round',
    });

    const engineB = createQuizSession({
      storage: storageB,
      fetchReview: vi.fn<FetchQuizReviewFn>(async (req) => makeBatchOk(req.words, 5)),
      now: clock.now,
      generateSeed: makeSeedGenerator(),
    });

    try {
      // 1. Tab A answers 5 review questions; batch 2 fails -> error screen (5 answered).
      await engineA.startReviewRound(words);
      for (let i = 0; i < 5; i += 1) {
        engineA.answer(engineA.currentQuestion.value!.answer_id);
        if (i === 1) {
          await flushMicrotasks(); // settle failed prefetch of batch 2
        }
        await engineA.next();
      }
      expect(engineA.phase.value).toBe('error');
      expect(engineA.session.value?.answers).toHaveLength(5);

      // Tab B resumes the SAME sessionId, loads batch 2, and answers 2 more (7 answered).
      storageB.reloadSession();
      await engineB.resume();
      expect(engineB.phase.value).toBe('answering');
      engineB.answer(engineB.currentQuestion.value!.answer_id);
      await engineB.next();
      engineB.answer(engineB.currentQuestion.value!.answer_id);
      expect(engineB.session.value?.answers).toHaveLength(7);
      const rawAt7 = backend.getItem(QUIZ_STORAGE_KEYS.session);

      // Tab A clicks "Back to settings" on error screen (no storage event delivered yet):
      // must NOT delete the 7-answered session and must show it as resumable on setup!
      expect(engineA.abandon()).toBe(false);
      expect(engineA.phase.value).toBe('idle');
      expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(rawAt7);
      expect(engineA.resumableSession.value?.sessionId).toBe('shared-review-round');
      expect(engineA.resumableSession.value?.answers).toHaveLength(7);

      // 2. Resume card Discard with stale snapshot (7 answered while Tab B advances to 8 answered):
      // must NOT delete the 8-answered session and must refresh resumableSession to 8 answered.
      await engineB.next();
      engineB.answer(engineB.currentQuestion.value!.answer_id);
      const rawAt8 = backend.getItem(QUIZ_STORAGE_KEYS.session);
      expect(engineA.discardResumable()).toBe(false);
      expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(rawAt8);
      expect(engineA.resumableSession.value?.answers).toHaveLength(8);

      // 3. Abandon while loading mid-round after Tab B resumed and answered on -> preserves Tab B's answers.
      backend.removeItem(QUIZ_STORAGE_KEYS.session);
      storageA.reloadSession();
      failBatch2InA = false;
      holdBatch2Loading = true;
      await engineA.startReviewRound(words);
      for (let i = 0; i < 4; i += 1) {
        engineA.answer(engineA.currentQuestion.value!.answer_id);
        await engineA.next();
      }
      engineA.answer(engineA.currentQuestion.value!.answer_id);
      const loadingNext = engineA.next();
      expect(engineA.phase.value).toBe('loading');

      storageB.reloadSession();
      await engineB.resume();
      engineB.answer(engineB.currentQuestion.value!.answer_id);
      const rawWhileLoading = backend.getItem(QUIZ_STORAGE_KEYS.session);

      expect(engineA.abandon()).toBe(false);
      releaseBatch2(makeBatchOk(words.slice(5), 5));
      await loadingNext;
      expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(rawWhileLoading);
      expect(engineA.resumableSession.value?.answers).toHaveLength(6);

      // 4. Storage event arriving while on error screen stops Tab A and shows the updated resumable round.
      backend.removeItem(QUIZ_STORAGE_KEYS.session);
      storageA.reloadSession();
      holdBatch2Loading = false;
      failBatch2InA = true;
      await engineA.startReviewRound(words);
      for (let i = 0; i < 5; i += 1) {
        engineA.answer(engineA.currentQuestion.value!.answer_id);
        if (i === 1) {
          await flushMicrotasks();
        }
        await engineA.next();
      }
      expect(engineA.phase.value).toBe('error');
      storageB.reloadSession();
      await engineB.resume();
      engineB.answer(engineB.currentQuestion.value!.answer_id);
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: QUIZ_STORAGE_KEYS.session,
        }),
      );
      expect(engineA.phase.value).toBe('idle');
      expect(engineA.notice.value).toEqual({code: 'session-changed-externally'});
      expect(engineA.resumableSession.value?.answers).toHaveLength(6);
    } finally {
      engineA.dispose();
      engineB.dispose();
    }
  });

  it('keeps an unsettled recovery session in storage across next round, retry, review, and abandon after a failed history write', async () => {
    const map = new Map<string, string>();
    let failHistoryWrite = true;
    const flakyBackend: Storage = {
      get length(): number {
        return map.size;
      },
      clear(): void {
        map.clear();
      },
      getItem(key: string): string | null {
        return map.has(key) ? (map.get(key) ?? null) : null;
      },
      key(index: number): string | null {
        return Array.from(map.keys())[index] ?? null;
      },
      removeItem(key: string): void {
        map.delete(key);
      },
      setItem(key: string, value: string): void {
        if (failHistoryWrite && key === QUIZ_STORAGE_KEYS.history) {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
        map.set(key, value);
      },
    };

    const clock = makeClock();
    const storage1 = createQuizStorage({storage: flakyBackend, now: clock.now});
    storage1.updatePrefs({diff: 3, mode: 'en-zh', roundSize: 10});

    const q0 = makeQuestion(1, 'harbor', 3);
    const wrongOpt = q0.options.find((o) => o.id !== q0.answer_id)!.id;
    const fetchPage = vi.fn<FetchQuizPageFn>(async () =>
      makeRandomOk([q0], {offset: 0, next_offset: null, candidate_total: 1, skipped: 0}),
    );
    const fetchReview = vi.fn<FetchQuizReviewFn>(async () => makeReviewOk([q0], []));

    const engine1 = createQuizSession({
      storage: storage1,
      fetchPage,
      fetchReview,
      now: clock.now,
      generateSessionId: () => 'round-1-unpersisted',
    });

    try {
      // Finish round 1 with history write failing -> recovery copy kept in backend.
      await engine1.startRandomRound();
      engine1.answer(wrongOpt);
      await engine1.next();
      expect(engine1.phase.value).toBe('summary');
      expect(storage1.storageMode.value).toBe('memory');
      const keptRaw = flakyBackend.getItem(QUIZ_STORAGE_KEYS.session);
      expect(keptRaw).not.toBeNull();
      expect(flakyBackend.getItem(QUIZ_STORAGE_KEYS.history)).toBeNull();

      // Starting Next round, Retest, Practice, or Abandon in memory mode must NOT erase the recovery copy.
      expect(engine1.startRetryRound()).toBe(true);
      expect(flakyBackend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(keptRaw);
      engine1.answer(q0.answer_id);
      await engine1.next();
      expect(flakyBackend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(keptRaw);

      await engine1.startRandomRound();
      expect(engine1.phase.value).toBe('answering');
      expect(flakyBackend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(keptRaw);

      engine1.abandon();
      expect(flakyBackend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(keptRaw);

      await engine1.startReviewRound(['harbor']);
      expect(engine1.phase.value).toBe('answering');
      expect(flakyBackend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(keptRaw);
    } finally {
      engine1.dispose();
    }

    // Reload after history becomes writable -> recovery copy is offered on resume and settles score cleanly.
    failHistoryWrite = false;
    const storage2 = createQuizStorage({storage: flakyBackend, now: clock.now});
    const engine2 = createQuizSession({storage: storage2, fetchPage, now: clock.now});
    try {
      expect(engine2.hasResumableSession.value).toBe(true);
      expect(engine2.resumableSession.value?.sessionId).toBe('round-1-unpersisted');
      await engine2.resume();
      expect(engine2.phase.value).toBe('summary');
      expect(storage2.history.value.aggregates.totalSessions).toBe(1);
      expect(flakyBackend.getItem(QUIZ_STORAGE_KEYS.history)).not.toBeNull();
      expect(flakyBackend.getItem(QUIZ_STORAGE_KEYS.session)).toBeNull();
    } finally {
      engine2.dispose();
    }
  });

  it('detects seed and revision changes on the same sessionId after a 409 restart without false positives in one tab', async () => {
    const clock = makeClock('2026-12-16T08:00:00.000Z');
    const backend = createMemoryStorage();
    const storageA = createQuizStorage({storage: backend, now: clock.now});
    const storageB = createQuizStorage({storage: backend, now: clock.now});
    const seedA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const seedB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

    const page1Old = Array.from({length: 3}, (_, idx) => makeQuestion(100 + idx, `old-${idx}`));
    const page1New = Array.from({length: 3}, (_, idx) => makeQuestion(200 + idx, `new-${idx}`));
    const page2New = Array.from({length: 7}, (_, idx) => makeQuestion(300 + idx, `next-${idx}`));

    let aCalls = 0;
    const fetchPageA = vi.fn<FetchQuizPageFn>(async () => {
      aCalls += 1;
      if (aCalls === 1) {
        return makeRandomOk(
          page1Old,
          {offset: 0, next_offset: 3, candidate_total: 50, skipped: 0},
          {revision: 'q1.42'},
        );
      }
      return {kind: 'error', message: rawMessage('offline')};
    });

    let bCalls = 0;
    let allowPage2 = false;
    const fetchPageB = vi.fn<FetchQuizPageFn>(async (req) => {
      bCalls += 1;
      if (bCalls === 1) {
        return {kind: 'revision-changed', message: rawMessage('revision changed')};
      }
      if (req.offset === 0) {
        return makeRandomOk(
          page1New,
          {offset: 0, next_offset: 3, candidate_total: 50, skipped: 0},
          {revision: 'q1.43'},
        );
      }
      if (!allowPage2) {
        return {kind: 'error', message: rawMessage('pause prefetch')};
      }
      return makeRandomOk(
        page2New,
        {offset: 3, next_offset: null, candidate_total: 10, skipped: 0},
        {revision: 'q1.43'},
      );
    });

    const engineA = createQuizSession({
      storage: storageA,
      fetchPage: fetchPageA,
      now: clock.now,
      generateSeed: () => seedA,
      generateSessionId: () => 'same-round-409',
    });
    const engineB = createQuizSession({
      storage: storageB,
      fetchPage: fetchPageB,
      now: clock.now,
      generateSeed: () => seedB,
    });

    try {
      // Tab A loads page 1 (3 questions, offset 3, 0 answers, seedA, q1.42).
      await engineA.startRandomRound();
      await flushMicrotasks();
      expect(engineA.phase.value).toBe('answering');
      const staleSnapshot = JSON.parse(JSON.stringify(engineA.session.value!)) as QuizSessionData;
      expect(staleSnapshot.deck?.seed).toBe(seedA);
      expect(staleSnapshot.deck?.revision).toBe('q1.42');
      expect(staleSnapshot.deck?.nextOffset).toBe(3);

      // Tab B resumes the same sessionId; its background prefetch hits 409 with 0 answers
      // and restarts into a new deck (3 questions, offset 3, 0 answers, seedB, q1.43).
      storageB.reloadSession();
      await engineB.resume();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(engineB.session.value?.sessionId).toBe('same-round-409');
      expect(engineB.session.value?.questions).toHaveLength(3);
      expect(engineB.session.value?.answers).toHaveLength(0);
      expect(engineB.session.value?.deck?.seed).toBe(seedB);
      expect(engineB.session.value?.deck?.revision).toBe('q1.43');
      expect(engineB.session.value?.deck?.nextOffset).toBe(3);

      // Tab A tries to answer using its stale deck -> must detect seed/revision mismatch and stop without overwriting Tab B.
      expect(engineA.answer(page1Old[0]!.answer_id)).toBe(false);
      expect(engineA.phase.value).toBe('idle');
      expect(engineA.notice.value).toEqual({code: 'session-changed-externally'});
      expect(storageB.reloadSession().status).toBe('ok');
      expect(storageB.session.value?.deck?.seed).toBe(seedB);
      expect(storageB.session.value?.deck?.revision).toBe('q1.43');

      // Discarding with the stale snapshot also refuses to remove Tab B's new-revision deck.
      expect(engineA.discardResumable(staleSnapshot)).toBe(false);
      storageB.reloadSession();
      expect(storageB.session.value?.deck?.seed).toBe(seedB);

      // Ordinary single-tab flow across multiple pages never false-triggers against its own stored deck.
      allowPage2 = true;
      for (let i = 0; i < 10; i += 1) {
        const q = engineB.currentQuestion.value!;
        expect(engineB.answer(q.answer_id)).toBe(true);
        await engineB.next();
      }
      expect(engineB.phase.value).toBe('summary');
      expect(engineB.notice.value).not.toEqual({code: 'session-changed-externally'});
    } finally {
      engineA.dispose();
      engineB.dispose();
      storageA.dispose();
      storageB.dispose();
    }
  });

  it('removes an abandoned, discarded, or finished retry session in memory mode when storage holds an older copy of the same round, and refuses when another tab is ahead or removal fails', async () => {
    const clock = makeClock('2026-12-16T09:00:00.000Z');
    const map = new Map<string, string>();
    let failWrites = false;
    let failRemoves = false;
    const flakyBackend: Storage = {
      get length(): number {
        return map.size;
      },
      clear(): void {
        map.clear();
      },
      getItem(key: string): string | null {
        return map.has(key) ? (map.get(key) ?? null) : null;
      },
      key(index: number): string | null {
        return Array.from(map.keys())[index] ?? null;
      },
      removeItem(key: string): void {
        if (failRemoves) {
          throw new DOMException('Blocked remove', 'SecurityError');
        }
        map.delete(key);
      },
      setItem(key: string, value: string): void {
        if (failWrites) {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
        map.set(key, value);
      },
    };

    const q0 = makeQuestion(401, 'harbor', 3);
    const q1 = makeQuestion(402, 'meadow', 3);
    const q2 = makeQuestion(403, 'lantern', 3);
    const wrongOpt0 = q0.options.find((opt) => opt.id !== q0.answer_id)!.id;
    const fetchPage = vi.fn<FetchQuizPageFn>(async () =>
      makeRandomOk([q0, q1, q2], {offset: 0, next_offset: null, candidate_total: 3, skipped: 0}),
    );

    // 1. Abandon in memory mode removes the older stored copy of the same round so reload finds nothing.
    const storage1 = createQuizStorage({storage: flakyBackend, now: clock.now});
    const engine1 = createQuizSession({
      storage: storage1,
      fetchPage,
      now: clock.now,
      generateSessionId: () => 'mem-abandon-1',
    });
    try {
      await engine1.startRandomRound();
      engine1.answer(q0.answer_id); // persisted (1 answer)
      await engine1.next();
      failWrites = true;
      engine1.answer(q1.answer_id); // triggers QuotaExceededError -> memory mode (2 answers in memory, 1 on disk)
      expect(storage1.storageMode.value).toBe('memory');
      expect(flakyBackend.getItem(QUIZ_STORAGE_KEYS.session)).not.toBeNull();

      expect(engine1.abandon()).toBe(true);
      expect(flakyBackend.getItem(QUIZ_STORAGE_KEYS.session)).toBeNull();
      expect(engine1.hasResumableSession.value).toBe(false);
    } finally {
      engine1.dispose();
      storage1.dispose();
    }

    // 2. Discard & "Discard saved progress & start new" in memory mode both remove the stored copy.
    failWrites = false;
    const storage2 = createQuizStorage({storage: flakyBackend, now: clock.now});
    const engine2 = createQuizSession({
      storage: storage2,
      fetchPage,
      now: clock.now,
      generateSessionId: () => 'mem-discard-2',
    });
    try {
      await engine2.startRandomRound();
      engine2.answer(q0.answer_id); // persisted
      // Reload a fresh tab showing the resume card, then fill storage and trigger memory mode.
      const storage2b = createQuizStorage({storage: flakyBackend, now: clock.now});
      const engine2b = createQuizSession({storage: storage2b, fetchPage, now: clock.now});
      failWrites = true;
      storage2b.updatePrefs({mode: 'zh-en'});
      expect(storage2b.storageMode.value).toBe('memory');
      expect(engine2b.hasResumableSession.value).toBe(true);
      expect(engine2b.discardResumable()).toBe(true);
      expect(flakyBackend.getItem(QUIZ_STORAGE_KEYS.session)).toBeNull();
      expect(engine2b.hasResumableSession.value).toBe(false);
      engine2b.dispose();
      storage2b.dispose();

      // Re-save the session, enter memory mode on another tab, and click "Discard saved progress & start new".
      failWrites = false;
      storage2.saveSession(engine2.session.value!);
      const storage2c = createQuizStorage({storage: flakyBackend, now: clock.now});
      const engine2c = createQuizSession({
        storage: storage2c,
        fetchPage,
        now: clock.now,
        generateSessionId: () => 'mem-start-new-2c',
      });
      failWrites = true;
      storage2c.updatePrefs({mode: 'mixed'});
      expect(storage2c.storageMode.value).toBe('memory');
      expect(engine2c.hasResumableSession.value).toBe(true);
      await engine2c.startRandomRound();
      expect(engine2c.phase.value).toBe('answering');
      expect(flakyBackend.getItem(QUIZ_STORAGE_KEYS.session)).toBeNull();
      engine2c.dispose();
      storage2c.dispose();
    } finally {
      engine2.dispose();
      storage2.dispose();
    }

    // 3. A retry round saved before storage filled up is removed on completion in memory mode.
    failWrites = false;
    map.clear();
    const storage3 = createQuizStorage({storage: flakyBackend, now: clock.now});
    let idSeq = 0;
    const engine3 = createQuizSession({
      storage: storage3,
      fetchPage,
      now: clock.now,
      generateSessionId: () => `retry-flow-${++idSeq}`,
    });
    try {
      await engine3.startRandomRound();
      engine3.answer(wrongOpt0);
      await engine3.next();
      engine3.answer(q1.answer_id);
      await engine3.next();
      engine3.answer(q2.answer_id);
      await engine3.next();
      expect(engine3.phase.value).toBe('summary');

      expect(engine3.startRetryRound()).toBe(true); // persisted retry round
      expect(flakyBackend.getItem(QUIZ_STORAGE_KEYS.session)).not.toBeNull();
      failWrites = true;
      engine3.answer(q0.answer_id); // quota error -> memory mode while disk still holds retry round
      expect(storage3.storageMode.value).toBe('memory');
      await engine3.next();
      expect(engine3.phase.value).toBe('summary');
      expect(flakyBackend.getItem(QUIZ_STORAGE_KEYS.session)).toBeNull();
    } finally {
      engine3.dispose();
      storage3.dispose();
    }

    // 4. Another tab ahead on the same sessionId in memory mode is NOT deleted; abandon/discard return false.
    failWrites = false;
    map.clear();
    const storageA = createQuizStorage({storage: flakyBackend, now: clock.now});
    const storageB = createQuizStorage({storage: flakyBackend, now: clock.now});
    const engineA = createQuizSession({
      storage: storageA,
      fetchPage,
      now: clock.now,
      generateSessionId: () => 'mem-ahead-4',
    });
    const engineB = createQuizSession({storage: storageB, fetchPage, now: clock.now});
    try {
      await engineA.startRandomRound();
      engineA.answer(q0.answer_id); // 1 answer persisted

      // Tab B resumes and advances to 2 answers on the same sessionId.
      storageB.reloadSession();
      await engineB.resume();
      await engineB.next();
      engineB.answer(q1.answer_id); // 2 answers persisted
      const rawAhead = flakyBackend.getItem(QUIZ_STORAGE_KEYS.session);
      expect(rawAhead).not.toBeNull();

      // Tab A degrades to memory mode while still at 1 answer.
      failWrites = true;
      storageA.updatePrefs({mode: 'zh-en'});
      expect(storageA.storageMode.value).toBe('memory');
      expect(engineA.abandon()).toBe(false);
      expect(flakyBackend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(rawAhead);
    } finally {
      engineA.dispose();
      engineB.dispose();
      storageA.dispose();
      storageB.dispose();
    }

    // 5. Failed removal (removeItem throws) or future-version session degrades storage (showing notice)
    // and continues in memory without modifying backing storage or wedging buttons.
    failWrites = false;
    const storage5 = createQuizStorage({storage: flakyBackend, now: clock.now});
    const engine5 = createQuizSession({storage: storage5, fetchPage, now: clock.now});
    try {
      expect(engine5.hasResumableSession.value).toBe(true);
      const rawBeforeFailRemove = flakyBackend.getItem(QUIZ_STORAGE_KEYS.session);
      failRemoves = true;
      expect(engine5.discardResumable()).toBe(true);
      expect(storage5.storageMode.value).toBe('memory');
      expect(storage5.storageReason.value).toBe('write-failed');
      expect(engine5.hasResumableSession.value).toBe(false);
      expect(flakyBackend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(rawBeforeFailRemove);
      // Direct storage-level removal still reports 'failed' honestly.
      expect(storage5.clearSession({removeFromBackend: true})).toBe('failed');
      failRemoves = false;

      // Future-version envelope on ode-quiz-session switches to readonly without deleting it and clears memory.
      const storage5b = createQuizStorage({storage: flakyBackend, now: clock.now});
      const engine5b = createQuizSession({storage: storage5b, fetchPage, now: clock.now});
      expect(engine5b.hasResumableSession.value).toBe(true);
      const futureRaw = JSON.stringify({
        schemaVersion: QUIZ_SCHEMA_VERSION + 1,
        updatedAt: '2027-01-01T00:00:00.000Z',
        data: {future: true},
      });
      flakyBackend.setItem(QUIZ_STORAGE_KEYS.session, futureRaw);
      expect(engine5b.discardResumable()).toBe(true);
      expect(storage5b.storageMode.value).toBe('readonly');
      expect(engine5b.hasResumableSession.value).toBe(false);
      expect(flakyBackend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(futureRaw);
      engine5b.dispose();
      storage5b.dispose();
    } finally {
      failRemoves = false;
      engine5.dispose();
      storage5.dispose();
    }
  });

  it('reloads before resuming a stale recovery card and never clears another tab’s round during settlement', async () => {
    const clock = makeClock('2026-12-16T11:00:00.000Z');
    const backend = createMemoryStorage();
    const q0 = makeQuestion(501, 'harbor', 3);
    const q1 = makeQuestion(502, 'meadow', 3);

    // Seed an unsettled completed recovery copy (R1) in backing storage.
    const recoverySession: QuizSessionData = {
      sessionId: 'recovery-round-1',
      source: 'random',
      mode: 'en-zh',
      diff: 3,
      roundSize: 10,
      deck: {seed: '11111111111111111111111111111111', revision: 'q1.42', nextOffset: null},
      questions: [{...q0, kind: 'en-zh'}],
      answers: [
        {
          selectedOptionId: q0.answer_id,
          correct: true,
          answeredAt: '2026-12-16T11:00:05.000Z',
        },
      ],
      currentIndex: 0,
      revealed: true,
      pendingReviewWords: [],
      startedAt: '2026-12-16T11:00:00.000Z',
      updatedAt: '2026-12-16T11:00:05.000Z',
      datasetVersion: 42,
    };
    const seedStore = createQuizStorage({storage: backend, now: clock.now});
    seedStore.saveSession(recoverySession);
    seedStore.dispose();

    // Tab A loads and displays the Resume card for R1.
    const storageA = createQuizStorage({storage: backend, now: clock.now});
    const storageB = createQuizStorage({storage: backend, now: clock.now});
    const fetchPageB = vi.fn<FetchQuizPageFn>(async () =>
      makeRandomOk([q1], {offset: 0, next_offset: null, candidate_total: 1, skipped: 0}),
    );
    const engineA = createQuizSession({storage: storageA, now: clock.now});
    const engineB = createQuizSession({
      storage: storageB,
      fetchPage: fetchPageB,
      now: clock.now,
      generateSessionId: () => 'tab-b-new-round',
    });

    try {
      expect(engineA.resumableSession.value?.sessionId).toBe('recovery-round-1');

      // Tab B settles R1 and starts a brand-new round R2 (no storage event sent to Tab A).
      await engineB.resume();
      expect(engineB.phase.value).toBe('summary');
      await engineB.startRandomRound();
      expect(engineB.phase.value).toBe('answering');
      expect(storageB.session.value?.sessionId).toBe('tab-b-new-round');

      // Clicking Resume on Tab A's stale card must re-read storage, refuse to settle R1,
      // preserve Tab B's R2 in storage, and surface R2 with an external-change notice.
      await engineA.resume();
      expect(engineA.phase.value).toBe('idle');
      expect(engineA.notice.value).toEqual({code: 'session-changed-externally'});
      expect(engineA.resumableSession.value?.sessionId).toBe('tab-b-new-round');
      storageB.reloadSession();
      expect(storageB.session.value?.sessionId).toBe('tab-b-new-round');

      // Part 2: Even if storage is replaced right as a round settles (e.g. during completeSession),
      // settleCompletedSession must only clear the round that was settled, never another tab's round.
      const storageC = createQuizStorage({storage: backend, now: clock.now});
      const storageD = createQuizStorage({storage: backend, now: clock.now});
      const fetchPageC = vi.fn<FetchQuizPageFn>(async () =>
        makeRandomOk([q0], {offset: 0, next_offset: null, candidate_total: 1, skipped: 0}),
      );
      const engineC = createQuizSession({
        storage: storageC,
        fetchPage: fetchPageC,
        now: clock.now,
        generateSessionId: () => 'tab-c-settling',
      });
      const engineD = createQuizSession({
        storage: storageD,
        fetchPage: fetchPageB,
        now: clock.now,
        generateSessionId: () => 'tab-d-newer',
      });
      try {
        storageC.clearSession();
        await engineC.startRandomRound();
        engineC.answer(q0.answer_id); // last question answered

        // Intercept completeSession so Tab D writes a newer session right before settlement clears.
        const origComplete = storageC.completeSession.bind(storageC);
        vi.spyOn(storageC, 'completeSession').mockImplementation((input) => {
          const res = origComplete(input);
          storageD.saveSession({
            ...recoverySession,
            sessionId: 'tab-d-newer',
            questions: [{...q1, kind: 'en-zh'}],
            answers: [],
            currentIndex: 0,
            revealed: false,
          });
          return res;
        });

        await engineC.next();
        expect(engineC.phase.value).toBe('summary');
        storageD.reloadSession();
        expect(storageD.session.value?.sessionId).toBe('tab-d-newer');
      } finally {
        engineC.dispose();
        engineD.dispose();
        storageC.dispose();
        storageD.dispose();
      }
    } finally {
      engineA.dispose();
      engineB.dispose();
      storageA.dispose();
      storageB.dispose();
    }
  });
});
