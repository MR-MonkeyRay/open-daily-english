/**
 * @fileoverview Unit tests for the `/api/v1/quiz` client (`quiz_api.ts`):
 * contract fixture validation against `api/examples/quiz-{random,review}.json`,
 * query construction and pre-assertions, tampered-payload rejection, 409/503/429
 * and abort handling, sequence-guarded request runner, and seed generation.
 */

import {afterEach, describe, expect, it, vi} from 'vitest';
import randomFixture from '../../../api/examples/quiz-random.json';
import reviewFixture from '../../../api/examples/quiz-review.json';
import type {QuizEnvelope, QuizRandomData} from '../quiz_types';
import {
  buildQuizPageUrl,
  buildQuizReviewBatches,
  buildQuizReviewUrl,
  createQuizRequestRunner,
  DEFAULT_NOT_READY_BACKOFF_MS,
  fetchQuizPage,
  fetchQuizReview,
  generateQuizSeed,
  isQuizPage,
  isQuizRandomEnvelope,
  isQuizReviewEnvelope,
  isValidQuizHeadword,
  isValidQuizRevision,
  QUIZ_SEED_RE,
  type QuizPageRequest,
  type QuizReviewRequest,
} from './quiz_api';
import {keyedMessage, rawMessage} from './ui_message';

const SAMPLE_SEED = '0123456789abcdef0123456789abcdef';
const SAMPLE_REVISION = 'q1.42';
const JSON_HEADERS = {'Content-Type': 'application/json'};

function cloneFixture<T>(fixture: T): T {
  return JSON.parse(JSON.stringify(fixture)) as T;
}

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {...JSON_HEADERS, ...extraHeaders},
  });
}

describe('quiz_api', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('generateQuizSeed', () => {
    it('outputs 32 lowercase hex characters and varies across calls', () => {
      const seeds = new Set<string>();
      for (let i = 0; i < 8; i += 1) {
        const seed = generateQuizSeed();
        expect(seed).toMatch(QUIZ_SEED_RE);
        seeds.add(seed);
      }
      expect(seeds.size).toBe(8);
    });
  });

  describe('URL construction and client pre-assertions', () => {
    it('builds random-mode query strings with only contract parameters and Accept JSON header', async () => {
      const page10Fixture = cloneFixture(randomFixture);
      page10Fixture.data.page.offset = 10;
      page10Fixture.data.page.next_offset = 13;
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(page10Fixture));
      vi.stubGlobal('fetch', fetchMock);

      const url0 = buildQuizPageUrl({
        seed: SAMPLE_SEED,
        diff: 0,
        offset: 0,
        count: 10,
      });
      const parsed0 = new URL(url0, 'http://localhost');
      expect(parsed0.pathname).toBe('/api/v1/quiz');
      expect(Array.from(parsed0.searchParams.keys())).toEqual(['seed', 'diff', 'offset', 'count']);
      expect(parsed0.searchParams.get('seed')).toBe(SAMPLE_SEED);
      expect(parsed0.searchParams.get('diff')).toBe('0');
      expect(parsed0.searchParams.get('offset')).toBe('0');
      expect(parsed0.searchParams.get('count')).toBe('10');
      expect(parsed0.searchParams.get('ipa_variant')).toBeNull();

      const res = await fetchQuizPage({
        seed: SAMPLE_SEED,
        diff: 3,
        offset: 10,
        count: 5,
        revision: SAMPLE_REVISION,
      });
      expect(res.kind).toBe('ok');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [calledUrl, calledInit] = fetchMock.mock.calls[0]!;
      const calledParsed = new URL(String(calledUrl), 'http://localhost');
      expect(Array.from(calledParsed.searchParams.keys())).toEqual([
        'seed',
        'diff',
        'offset',
        'count',
        'revision',
      ]);
      expect(calledParsed.searchParams.get('revision')).toBe(SAMPLE_REVISION);
      expect(calledInit?.headers).toEqual({Accept: 'application/json'});
    });

    it('builds review-mode query strings with repeated verbatim word params and no random-mode params', async () => {
      const specialUrl = buildQuizReviewUrl({
        seed: SAMPLE_SEED,
        words: ['harbor', 'node.json', 'C++', '   '],
        revision: SAMPLE_REVISION,
      });
      const specialParsed = new URL(specialUrl, 'http://localhost');
      expect(specialParsed.searchParams.getAll('word')).toEqual(['harbor', 'node.json', 'C++', '   ']);

      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(reviewFixture));
      vi.stubGlobal('fetch', fetchMock);

      const res = await fetchQuizReview({
        seed: SAMPLE_SEED,
        words: ['harbor', 'Xerox', 'zyzzyvas', 'the'],
        revision: SAMPLE_REVISION,
      });
      expect(res.kind).toBe('ok');
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const [calledUrl] = fetchMock.mock.calls[0]!;
      const parsed = new URL(String(calledUrl), 'http://localhost');
      expect(parsed.pathname).toBe('/api/v1/quiz');
      expect(parsed.searchParams.get('seed')).toBe(SAMPLE_SEED);
      expect(parsed.searchParams.getAll('word')).toEqual(['harbor', 'Xerox', 'zyzzyvas', 'the']);
      expect(parsed.searchParams.get('revision')).toBe(SAMPLE_REVISION);
      expect(parsed.searchParams.has('diff')).toBe(false);
      expect(parsed.searchParams.has('offset')).toBe(false);
      expect(parsed.searchParams.has('count')).toBe(false);
      expect(parsed.searchParams.has('ipa_variant')).toBe(false);
    });

    it('enforces shared revision range and headword policy, and never throws synchronously from fetch/runner', async () => {
      const fetchMock = vi.fn<typeof fetch>();
      vi.stubGlobal('fetch', fetchMock);

      // Revision guard boundary checks (uint64 range, no leading zeros except 0).
      expect(isValidQuizRevision('q1.0')).toBe(true);
      expect(isValidQuizRevision('q1.18446744073709551615')).toBe(true);
      expect(isValidQuizRevision('q1.18446744073709551616')).toBe(false);
      expect(isValidQuizRevision('q1.00')).toBe(false);
      expect(isValidQuizRevision('q1.01')).toBe(false);

      // Shared headword policy and 5-word batching.
      expect(isValidQuizHeadword('   ')).toBe(true);
      expect(isValidQuizHeadword('😀'.repeat(128))).toBe(true);
      expect(isValidQuizHeadword('😀'.repeat(129))).toBe(false);
      expect(isValidQuizHeadword('')).toBe(false);
      expect(isValidQuizHeadword('\uD800')).toBe(false);
      expect(isValidQuizHeadword('bad\uDC00word')).toBe(false);
      expect(
        buildQuizReviewBatches([
          'harbor',
          '',
          '   ',
          'harbor',
          'bad\uD800',
          'meadow',
          'orchard',
          'corridor',
          'reluctant',
          'fragile',
        ]),
      ).toEqual([
        ['harbor', '   ', 'meadow', 'orchard', 'corridor'],
        ['reluctant', 'fragile'],
      ]);

      // Random mode URL builder assertions.
      expect(() =>
        buildQuizPageUrl({seed: SAMPLE_SEED, diff: 1, offset: 5, count: 10}),
      ).toThrow(/revision is required/);
      expect(() =>
        buildQuizPageUrl({seed: 'BAD_SEED', diff: 0, offset: 0, count: 10}),
      ).toThrow(/seed/i);
      expect(() =>
        buildQuizPageUrl({seed: SAMPLE_SEED, diff: 0, offset: 0, count: 0}),
      ).toThrow(/count/i);
      expect(() =>
        buildQuizPageUrl({seed: SAMPLE_SEED, diff: 0, offset: 0, count: 11}),
      ).toThrow(/count/i);
      expect(() =>
        buildQuizPageUrl({seed: SAMPLE_SEED, diff: 0, offset: -1, count: 5}),
      ).toThrow(/offset/i);
      expect(() =>
        buildQuizPageUrl({
          seed: SAMPLE_SEED,
          diff: 0,
          offset: 0,
          count: 5,
          revision: 'v1.42',
        }),
      ).toThrow(/revision/i);
      expect(() =>
        buildQuizPageUrl({
          seed: SAMPLE_SEED,
          diff: 0,
          offset: 0,
          count: 5,
          revision: 'q1.18446744073709551616',
        }),
      ).toThrow(/revision/i);
      expect(() =>
        buildQuizPageUrl({
          seed: SAMPLE_SEED,
          diff: 0,
          offset: 0,
          count: 5,
          revision: 'q1.01',
        }),
      ).toThrow(/revision/i);

      // Review mode URL builder assertions.
      expect(() => buildQuizReviewUrl({seed: SAMPLE_SEED, words: []})).toThrow(/between 1 and 5/);
      expect(() =>
        buildQuizReviewUrl({
          seed: SAMPLE_SEED,
          words: ['a', 'b', 'c', 'd', 'e', 'f'],
        }),
      ).toThrow(/between 1 and 5/);
      expect(() =>
        buildQuizReviewUrl({seed: SAMPLE_SEED, words: ['harbor', 'harbor']}),
      ).toThrow(/Duplicate/);
      expect(() =>
        buildQuizReviewUrl({seed: SAMPLE_SEED, words: ['']}),
      ).toThrow(/non-empty/);
      expect(() =>
        buildQuizReviewUrl({seed: SAMPLE_SEED, words: ['\uD800']}),
      ).toThrow(/well-formed/i);
      expect(() =>
        buildQuizReviewUrl({seed: SAMPLE_SEED, words: ['a'.repeat(129)]}),
      ).toThrow(/128/);

      // Async wrappers and runner never throw synchronously; invalid input returns typed error.
      const runner = createQuizRequestRunner();
      const pageInvalidPromise = fetchQuizPage({seed: SAMPLE_SEED, diff: 0, offset: 1, count: 10});
      const reviewEmptyPromise = fetchQuizReview({seed: SAMPLE_SEED, words: []});
      const reviewSurrogatePromise = fetchQuizReview({seed: SAMPLE_SEED, words: ['\uD800']});
      const runnerPagePromise = runner.fetchPage({
        seed: SAMPLE_SEED,
        diff: 0,
        offset: 0,
        count: 5,
        revision: 'q1.18446744073709551616',
      });
      const runnerReviewPromise = runner.fetchReview({seed: SAMPLE_SEED, words: ['\uDC00']});

      expect((await pageInvalidPromise).kind).toBe('error');
      expect((await reviewEmptyPromise).kind).toBe('error');
      expect((await reviewSurrogatePromise).kind).toBe('error');
      expect((await runnerPagePromise).kind).toBe('error');
      expect((await runnerReviewPromise).kind).toBe('error');
      expect(runner.inFlight.value).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('contract fixture validation and tampered payload rejection', () => {
    it('accepts both shared api/examples contract fixtures and empty-question edge cases', async () => {
      expect(isQuizRandomEnvelope(randomFixture)).toBe(true);
      expect(isQuizReviewEnvelope(reviewFixture)).toBe(true);

      // Cross-mode envelopes must fail validation.
      expect(isQuizRandomEnvelope(reviewFixture)).toBe(false);
      expect(isQuizReviewEnvelope(randomFixture)).toBe(false);

      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse(randomFixture))
        .mockResolvedValueOnce(jsonResponse(reviewFixture));
      vi.stubGlobal('fetch', fetchMock);

      const randRes = await fetchQuizPage({
        seed: SAMPLE_SEED,
        diff: 3,
        offset: 0,
        count: 10,
      });
      expect(randRes.kind).toBe('ok');
      if (randRes.kind === 'ok') {
        expect(randRes.data.questions).toHaveLength(2);
        expect(randRes.data.page.next_offset).toBe(3);
        expect(randRes.meta.revision).toBe('q1.42');
      }

      const revRes = await fetchQuizReview({
        seed: SAMPLE_SEED,
        words: ['harbor', 'Xerox', 'zyzzyvas', 'the'],
      });
      expect(revRes.kind).toBe('ok');
      if (revRes.kind === 'ok') {
        expect(revRes.data.questions).toHaveLength(1);
        expect(revRes.data.unavailable).toHaveLength(3);
        expect(revRes.meta.revision).toBe('q1.42');
      }

      // Empty random page (exhausted, next_offset: null, omitted count) is valid.
      const emptyRandom = {
        data: {
          questions: [],
          page: {offset: 1420, next_offset: null, candidate_total: 1420, skipped: 0},
        },
        meta: {
          dataset_version: 42,
          server_date: '2026-12-14',
          server_timezone: 'Asia/Shanghai',
          revision: 'q1.42',
        },
      };
      expect(isQuizRandomEnvelope(emptyRandom)).toBe(true);

      // Tolerant reader: extra additive fields on envelope/meta/data are ignored.
      const additiveRandom = cloneFixture(randomFixture) as unknown as Record<string, unknown>;
      (additiveRandom.meta as Record<string, unknown>).future_flag = true;
      (additiveRandom.data as Record<string, unknown>).extra_hint = 'v2';
      expect(isQuizRandomEnvelope(additiveRandom)).toBe(true);

      // All-unavailable review response (questions: []) is valid.
      const emptyReview = {
        data: {
          questions: [],
          unavailable: [{word: 'missing', reason: 'word_not_found'}],
        },
        meta: emptyRandom.meta,
      };
      expect(isQuizReviewEnvelope(emptyReview)).toBe(true);
    });

    it('returns kind=error (invalidResponse) for every contract violation in tampered fixtures', async () => {
      const randomTamperCases: Array<{name: string; mutate: (obj: Record<string, unknown>) => void}> = [
        {
          name: 'invalid meta.revision format',
          mutate: (obj) => {
            (obj.meta as Record<string, unknown>).revision = 'v2.42';
          },
        },
        {
          name: 'meta.revision overflows uint64',
          mutate: (obj) => {
            (obj.meta as Record<string, unknown>).revision = 'q1.18446744073709551616';
          },
        },
        {
          name: 'meta.revision has leading zeros',
          mutate: (obj) => {
            (obj.meta as Record<string, unknown>).revision = 'q1.042';
          },
        },
        {
          name: 'meta.count is 0',
          mutate: (obj) => {
            (obj.meta as Record<string, unknown>).count = 0;
          },
        },
        {
          name: 'meta.count disagrees with questions.length',
          mutate: (obj) => {
            (obj.meta as Record<string, unknown>).count = 1;
          },
        },
        {
          name: 'option diff differs from prompt diff',
          mutate: (obj) => {
            const q = (obj.data as {questions: Array<{options: Array<{diff: number}>}>}).questions[0]!;
            q.options[0]!.diff = 4;
          },
        },
        {
          name: 'missing page in random mode',
          mutate: (obj) => {
            delete (obj.data as Record<string, unknown>).page;
          },
        },
        {
          name: 'unexpected unavailable field in random mode',
          mutate: (obj) => {
            (obj.data as Record<string, unknown>).unavailable = [];
          },
        },
        {
          name: 'fewer than 4 options',
          mutate: (obj) => {
            const q = (obj.data as {questions: Array<{options: unknown[]}>}).questions[0]!;
            q.options.pop();
          },
        },
        {
          name: 'duplicate option IDs',
          mutate: (obj) => {
            const q = (obj.data as {questions: Array<{options: Array<{id: number}>}>}).questions[0]!;
            q.options[0]!.id = q.options[2]!.id;
          },
        },
        {
          name: 'answer_id does not equal prompt.id',
          mutate: (obj) => {
            const q = (obj.data as {questions: Array<{answer_id: number; options: Array<{id: number}>}>})
              .questions[0]!;
            q.answer_id = q.options[0]!.id;
          },
        },
        {
          name: 'answer_id hits no option',
          mutate: (obj) => {
            const q = (obj.data as {questions: Array<{answer_id: number; prompt: {id: number}}>}).questions[0]!;
            q.prompt.id = 999999;
            q.answer_id = 999999;
          },
        },
        {
          name: 'prompt.pos differs from correct option label_pos',
          mutate: (obj) => {
            const q = (obj.data as {questions: Array<{prompt: {pos: string}}>}).questions[0]!;
            q.prompt.pos = 'v';
          },
        },
        {
          name: 'option label does not match senses[label_sense_index].zh',
          mutate: (obj) => {
            const q = (obj.data as {questions: Array<{options: Array<{label: string}>}>}).questions[0]!;
            q.options[0]!.label = '篡改后的中文释义';
          },
        },
        {
          name: 'label_sense_index out of bounds',
          mutate: (obj) => {
            const q = (obj.data as {questions: Array<{options: Array<{label_sense_index: number}>}>})
              .questions[0]!;
            q.options[0]!.label_sense_index = 9;
          },
        },
      ];

      const baseReq: QuizPageRequest = {seed: SAMPLE_SEED, diff: 3, offset: 0, count: 10};

      for (const tc of randomTamperCases) {
        const tampered = cloneFixture(randomFixture) as unknown as Record<string, unknown>;
        tc.mutate(tampered);
        const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(tampered));
        vi.stubGlobal('fetch', fetchMock);

        const res = await fetchQuizPage(baseReq);
        expect(res, tc.name).toEqual({
          kind: 'error',
          status: 200,
          message: keyedMessage('quiz.error.invalidResponse'),
        });
      }

      // Review mode tamper: contains page or unknown unavailable reason.
      const reviewWithPage = cloneFixture(reviewFixture) as unknown as Record<string, unknown>;
      (reviewWithPage.data as Record<string, unknown>).page = {
        offset: 0,
        next_offset: null,
        candidate_total: 1,
        skipped: 0,
      };
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(reviewWithPage)));
      const revRes1 = await fetchQuizReview({seed: SAMPLE_SEED, words: ['harbor']});
      expect(revRes1).toEqual({
        kind: 'error',
        status: 200,
        message: keyedMessage('quiz.error.invalidResponse'),
      });

      const reviewBadReason = cloneFixture(reviewFixture) as unknown as Record<string, unknown>;
      (reviewBadReason.data as {unavailable: Array<{reason: string}>}).unavailable[0]!.reason = 'unknown';
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(reviewBadReason)));
      const revRes2 = await fetchQuizReview({seed: SAMPLE_SEED, words: ['harbor']});
      expect(revRes2).toEqual({
        kind: 'error',
        status: 200,
        message: keyedMessage('quiz.error.invalidResponse'),
      });

      // Non-JSON 200 response also returns invalidResponse.
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response('not-json', {status: 200})));
      const nonJsonRes = await fetchQuizPage(baseReq);
      expect(nonJsonRes).toEqual({
        kind: 'error',
        status: 200,
        message: keyedMessage('quiz.error.invalidResponse'),
      });

      // meta.count = 0 on an empty page is also rejected (must be omitted when 0 questions).
      const emptyWithZeroCount = {
        data: {
          questions: [],
          page: {offset: 1420, next_offset: null, candidate_total: 1420, skipped: 0},
        },
        meta: {
          dataset_version: 42,
          server_date: '2026-12-14',
          server_timezone: 'Asia/Shanghai',
          revision: 'q1.42',
          count: 0,
        },
      };
      expect(isQuizRandomEnvelope(emptyWithZeroCount)).toBe(false);
    });

    it('keeps isQuizPage shape-only while enforcing random-mode page relationships in fetchQuizPage and runner', async () => {
      // Shape-only guard accepts structurally valid cursors without request context.
      expect(
        isQuizPage({offset: 5, next_offset: 3, candidate_total: 1420, skipped: 1}),
      ).toBe(true);

      const baseReq: QuizPageRequest = {seed: SAMPLE_SEED, diff: 3, offset: 0, count: 10};
      const runner = createQuizRequestRunner();

      // Rejects invalid next_offset values (null, 0, 1, 2000) against the fixture page (offset=0, scanned=3, total=1420).
      for (const badNextOffset of [null, 0, 1, 2000] as const) {
        const tampered = cloneFixture(randomFixture as unknown as QuizEnvelope<QuizRandomData>);
        tampered.data.page.next_offset = badNextOffset;
        vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(tampered)));

        const directRes = await fetchQuizPage(baseReq);
        expect(directRes, `fetchQuizPage next_offset=${String(badNextOffset)}`).toEqual({
          kind: 'error',
          status: 200,
          message: keyedMessage('quiz.error.invalidResponse'),
        });

        vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(tampered)));
        const runnerRes = await runner.fetchPage(baseReq);
        expect(runnerRes, `runner.fetchPage next_offset=${String(badNextOffset)}`).toEqual({
          kind: 'error',
          status: 200,
          message: keyedMessage('quiz.error.invalidResponse'),
        });
      }

      // Rejects page.offset mismatch and scanned > requested count.
      const wrongOffset = cloneFixture(randomFixture);
      wrongOffset.data.page.offset = 1;
      wrongOffset.data.page.next_offset = 4;
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(wrongOffset)));
      expect(await fetchQuizPage(baseReq)).toEqual({
        kind: 'error',
        status: 200,
        message: keyedMessage('quiz.error.invalidResponse'),
      });

      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(randomFixture)));
      expect(await fetchQuizPage({seed: SAMPLE_SEED, diff: 3, offset: 0, count: 2})).toEqual({
        kind: 'error',
        status: 200,
        message: keyedMessage('quiz.error.invalidResponse'),
      });

      // Accepts an empty page where all scanned candidates were skipped (non-null next_offset).
      const allSkipped = {
        data: {
          questions: [],
          page: {offset: 0, next_offset: 5, candidate_total: 1420, skipped: 5},
        },
        meta: {
          dataset_version: 42,
          server_date: '2026-12-14',
          server_timezone: 'Asia/Shanghai',
          revision: 'q1.42',
        },
      };
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(allSkipped)));
      expect((await fetchQuizPage({seed: SAMPLE_SEED, diff: 3, offset: 0, count: 5})).kind).toBe('ok');

      // Exhausted final page must have next_offset === null; non-null next_offset is rejected.
      const exhaustedLast = cloneFixture(randomFixture as unknown as QuizEnvelope<QuizRandomData>);
      exhaustedLast.data.page = {
        offset: 1417,
        next_offset: null,
        candidate_total: 1420,
        skipped: 1,
      };
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(exhaustedLast)));
      expect(
        (
          await fetchQuizPage({
            seed: SAMPLE_SEED,
            diff: 3,
            offset: 1417,
            count: 10,
            revision: SAMPLE_REVISION,
          })
        ).kind,
      ).toBe('ok');

      const badExhausted = cloneFixture(exhaustedLast);
      badExhausted.data.page.next_offset = 1420;
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(badExhausted)));
      expect(
        (
          await fetchQuizPage({
            seed: SAMPLE_SEED,
            diff: 3,
            offset: 1417,
            count: 10,
            revision: SAMPLE_REVISION,
          })
        ).kind,
      ).toBe('error');

      // Offset >= candidate_total requires scanned=0 and next_offset=null.
      const pastEnd = {
        data: {
          questions: [],
          page: {offset: 1420, next_offset: null, candidate_total: 1420, skipped: 0},
        },
        meta: allSkipped.meta,
      };
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(pastEnd)));
      expect(
        (
          await fetchQuizPage({
            seed: SAMPLE_SEED,
            diff: 3,
            offset: 1420,
            count: 10,
            revision: SAMPLE_REVISION,
          })
        ).kind,
      ).toBe('ok');

      const badPastEnd = {
        data: {
          questions: [],
          page: {offset: 1420, next_offset: null, candidate_total: 1420, skipped: 1},
        },
        meta: allSkipped.meta,
      };
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(badPastEnd)));
      expect(
        (
          await fetchQuizPage({
            seed: SAMPLE_SEED,
            diff: 3,
            offset: 1420,
            count: 10,
            revision: SAMPLE_REVISION,
          })
        ).kind,
      ).toBe('error');
    });

    it('enforces exact review-mode word accounting in fetchQuizReview and runner', async () => {
      const runner = createQuizRequestRunner();
      const baseReq: QuizReviewRequest = {
        seed: SAMPLE_SEED,
        words: ['harbor', 'Xerox', 'zyzzyvas', 'the'],
      };

      // 1. Missing requested word.
      const missingWord = cloneFixture(reviewFixture);
      missingWord.data.unavailable.pop();
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(missingWord)));
      expect((await fetchQuizReview(baseReq)).kind).toBe('error');

      // 2. Foreign word in unavailable.
      const foreignUnavailable = cloneFixture(reviewFixture);
      foreignUnavailable.data.unavailable[2]!.word = 'intruder';
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(foreignUnavailable)));
      expect((await runner.fetchReview(baseReq)).kind).toBe('error');

      // 3. Duplicate word across questions and unavailable.
      const dupAcross = cloneFixture(reviewFixture);
      dupAcross.data.unavailable[0]!.word = 'harbor';
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(dupAcross)));
      expect((await fetchQuizReview(baseReq)).kind).toBe('error');

      // 4. Duplicate word within unavailable.
      const dupUnavailable = cloneFixture(reviewFixture);
      dupUnavailable.data.unavailable[1]!.word = 'Xerox';
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(dupUnavailable)));
      expect((await fetchQuizReview(baseReq)).kind).toBe('error');

      // 5. Questions out of request order.
      const twoQuestions = {
        data: {
          questions: [
            cloneFixture(randomFixture.data.questions[1]!), // reluctant
            cloneFixture(randomFixture.data.questions[0]!), // harbor
          ],
          unavailable: [],
        },
        meta: {...reviewFixture.meta, count: 2},
      };
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(twoQuestions)));
      expect(
        (await fetchQuizReview({seed: SAMPLE_SEED, words: ['harbor', 'reluctant']})).kind,
      ).toBe('error');
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(twoQuestions)));
      expect(
        (await fetchQuizReview({seed: SAMPLE_SEED, words: ['reluctant', 'harbor']})).kind,
      ).toBe('ok');

      // 6. Whitespace-only word accounted verbatim in unavailable.
      const wsReview = {
        data: {
          questions: [],
          unavailable: [{word: '   ', reason: 'word_not_found'}],
        },
        meta: {
          dataset_version: 42,
          server_date: '2026-12-14',
          server_timezone: 'Asia/Shanghai',
          revision: 'q1.42',
        },
      };
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(wsReview)));
      expect((await fetchQuizReview({seed: SAMPLE_SEED, words: ['   ']})).kind).toBe('ok');
    });
  });

  describe('HTTP 409, 503 backoff retry, 429, errors, and abort handling', () => {
    const req: QuizPageRequest = {
      seed: SAMPLE_SEED,
      diff: 3,
      offset: 10,
      count: 10,
      revision: SAMPLE_REVISION,
    };

    it('maps HTTP 409 to revision-changed without retrying', async () => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValue(jsonResponse({title: 'Quiz Revision Changed', detail: 'snapshot updated'}, 409));
      vi.stubGlobal('fetch', fetchMock);

      const res = await fetchQuizPage(req);
      expect(res).toEqual({kind: 'revision-changed', detail: 'snapshot updated'});
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('retries HTTP 503 with exponential backoff and succeeds when a retry returns 200', async () => {
      const delays: number[] = [];
      const sleep = vi.fn(async (ms: number) => {
        delays.push(ms);
      });
      const page10Fixture = cloneFixture(randomFixture);
      page10Fixture.data.page.offset = 10;
      page10Fixture.data.page.next_offset = 13;
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse({detail: 'loading'}, 503))
        .mockResolvedValueOnce(jsonResponse({detail: 'still loading'}, 503))
        .mockResolvedValueOnce(jsonResponse(page10Fixture, 200));
      vi.stubGlobal('fetch', fetchMock);

      const res = await fetchQuizPage(req, undefined, {sleep});
      expect(res.kind).toBe('ok');
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(delays).toEqual([500, 1000]);
    });

    it('returns not-ready once all HTTP 503 retries are exhausted', async () => {
      const delays: number[] = [];
      const sleep = vi.fn(async (ms: number) => {
        delays.push(ms);
      });
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockImplementation(async () => jsonResponse({detail: 'dataset unavailable'}, 503));
      vi.stubGlobal('fetch', fetchMock);

      const res = await fetchQuizPage(req, undefined, {sleep});
      expect(res).toEqual({kind: 'not-ready', detail: 'dataset unavailable'});
      expect(delays).toEqual([...DEFAULT_NOT_READY_BACKOFF_MS]);
      expect(fetchMock).toHaveBeenCalledTimes(DEFAULT_NOT_READY_BACKOFF_MS.length + 1);
    });

    it('aborts cleanly during HTTP 503 backoff without sending another request', async () => {
      const controller = new AbortController();
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValue(jsonResponse({detail: 'loading'}, 503));
      vi.stubGlobal('fetch', fetchMock);

      const sleep = vi.fn((_ms: number, signal?: AbortSignal) => {
        controller.abort();
        return new Promise<void>((_resolve, reject) => {
          if (signal?.aborted) {
            reject(new DOMException('Aborted', 'AbortError'));
          }
        });
      });

      const res = await fetchQuizPage(req, controller.signal, {sleep});
      expect(res).toEqual({kind: 'aborted'});
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('maps HTTP 429 with Retry-After, 4xx/5xx details, network errors, and aborted fetches', async () => {
      // 429 with numeric Retry-After.
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>().mockResolvedValue(
          jsonResponse({detail: 'rate limit hit'}, 429, {'Retry-After': '12'}),
        ),
      );
      const r429 = await fetchQuizPage(req);
      expect(r429).toEqual({
        kind: 'rate-limited',
        retryAfter: '12',
        retryAfterSeconds: 12,
        detail: 'rate limit hit',
      });

      // 429 without Retry-After header.
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response('', {status: 429})));
      const r429NoHeader = await fetchQuizPage(req);
      expect(r429NoHeader).toEqual({
        kind: 'rate-limited',
        retryAfter: null,
        retryAfterSeconds: null,
      });

      // 500 with Problem detail uses rawMessage; 500 without JSON detail uses keyedMessage.
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({detail: 'query timeout'}, 500)),
      );
      expect(await fetchQuizPage(req)).toEqual({
        kind: 'error',
        status: 500,
        message: rawMessage('query timeout'),
      });

      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response('boom', {status: 502})));
      expect(await fetchQuizPage(req)).toEqual({
        kind: 'error',
        status: 502,
        message: keyedMessage('quiz.error.httpStatus', {status: 502}),
      });

      // Network failure.
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch')));
      expect(await fetchQuizPage(req)).toEqual({
        kind: 'error',
        message: keyedMessage('quiz.error.network'),
      });

      // Pre-aborted signal returns aborted without calling fetch.
      const fetchMock = vi.fn<typeof fetch>();
      vi.stubGlobal('fetch', fetchMock);
      const aborted = new AbortController();
      aborted.abort();
      expect(await fetchQuizPage(req, aborted.signal)).toEqual({kind: 'aborted'});
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('createQuizRequestRunner', () => {
    it('aborts superseded requests and discards late stale responses', async () => {
      const pending: Array<{
        resolve: (resp: Response) => void;
        signal?: AbortSignal | null;
      }> = [];
      const fetchMock = vi.fn<typeof fetch>((_input, init) => {
        return new Promise<Response>((resolve) => {
          pending.push({resolve, signal: init?.signal});
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      const runner = createQuizRequestRunner();
      expect(runner.inFlight.value).toBe(false);

      const firstPromise = runner.fetchPage({
        seed: SAMPLE_SEED,
        diff: 1,
        offset: 0,
        count: 10,
      });
      expect(runner.inFlight.value).toBe(true);
      expect(pending).toHaveLength(1);
      expect(pending[0]!.signal?.aborted).toBe(false);

      // Launch second request before first settles -> aborts first.
      const secondPromise = runner.fetchPage({
        seed: SAMPLE_SEED,
        diff: 2,
        offset: 5,
        count: 10,
        revision: SAMPLE_REVISION,
      });
      expect(pending).toHaveLength(2);
      expect(pending[0]!.signal?.aborted).toBe(true);
      expect(pending[1]!.signal?.aborted).toBe(false);

      // Resolve second request first -> succeeds with matching cursor advancement.
      const secondFixture = cloneFixture(randomFixture);
      secondFixture.data.page.offset = 5;
      secondFixture.data.page.next_offset = 8;
      pending[1]!.resolve(jsonResponse(secondFixture));
      const secondResult = await secondPromise;
      expect(secondResult.kind).toBe('ok');
      if (secondResult.kind === 'ok') {
        expect(secondResult.data.page.offset).toBe(5);
        expect(secondResult.data.page.next_offset).toBe(8);
      }
      expect(runner.inFlight.value).toBe(false);

      // Even if a stubborn fetch resolves the superseded first request with 200, it is discarded as aborted.
      pending[0]!.resolve(jsonResponse(randomFixture));
      const firstResult = await firstPromise;
      expect(firstResult).toEqual({kind: 'aborted'});

      // Explicit cancel() aborts an in-flight review call and clears inFlight.
      const revReq: QuizReviewRequest = {seed: SAMPLE_SEED, words: ['harbor']};
      const thirdPromise = runner.fetchReview(revReq);
      expect(runner.inFlight.value).toBe(true);
      runner.cancel();
      expect(runner.inFlight.value).toBe(false);
      expect(pending[2]!.signal?.aborted).toBe(true);
      pending[2]!.resolve(jsonResponse(reviewFixture));
      expect(await thirdPromise).toEqual({kind: 'aborted'});
    });
  });

  describe('exam word-list tag parameter', () => {
    it('emits tag only in random mode, canonicalizes kaoyan to ky, rejects oxford/unknown tags, and never emits tag with word', async () => {
      const taggedUrl = buildQuizPageUrl({
        seed: SAMPLE_SEED,
        diff: 3,
        offset: 0,
        count: 10,
        tag: 'cet4',
      });
      expect(new URL(taggedUrl, 'http://localhost').searchParams.get('tag')).toBe('cet4');

      // Runtime alias 'kaoyan' canonicalizes to 'ky'.
      const kaoyanUrl = buildQuizPageUrl({
        seed: SAMPLE_SEED,
        diff: 0,
        offset: 0,
        count: 10,
        tag: 'kaoyan' as unknown as 'ky',
      });
      expect(new URL(kaoyanUrl, 'http://localhost').searchParams.get('tag')).toBe('ky');

      // Untagged request omits tag completely.
      const untaggedUrl = buildQuizPageUrl({
        seed: SAMPLE_SEED,
        diff: 3,
        offset: 0,
        count: 10,
      });
      expect(new URL(untaggedUrl, 'http://localhost').searchParams.has('tag')).toBe(false);

      // Review URL never emits tag even if extra property exists at runtime.
      const reviewUrl = buildQuizReviewUrl({
        seed: SAMPLE_SEED,
        words: ['harbor'],
        ...({tag: 'cet4'} as Record<string, unknown>),
      } as QuizReviewRequest);
      const reviewParams = new URL(reviewUrl, 'http://localhost').searchParams;
      expect(reviewParams.getAll('word')).toEqual(['harbor']);
      expect(reviewParams.has('tag')).toBe(false);

      // oxford and unknown tags throw in buildQuizPageUrl and map to typed error in fetchQuizPage without throwing.
      expect(() =>
        buildQuizPageUrl({
          seed: SAMPLE_SEED,
          diff: 3,
          offset: 0,
          count: 10,
          tag: 'oxford' as unknown as 'cet4',
        }),
      ).toThrow();
      const fetchSpy = vi.fn<typeof fetch>();
      vi.stubGlobal('fetch', fetchSpy);
      const errRes = await fetchQuizPage({
        seed: SAMPLE_SEED,
        diff: 3,
        offset: 0,
        count: 10,
        tag: 'oxford' as unknown as 'cet4',
      });
      expect(errRes.kind).toBe('error');
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });
});
