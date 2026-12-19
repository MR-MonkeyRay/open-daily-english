/**
 * @fileoverview Unit tests for quiz local persistence (`quiz_storage.ts`):
 * round-trip envelopes, whitelist sanitization, future-schema read-only mode,
 * SecurityError memory fallback, QuotaExceededError trimming, wrong-book
 * lifecycle & 500-cap eviction, history settlement caps/dedup, and tiered clearing.
 */

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import randomFixture from '../../../api/examples/quiz-random.json';
import reviewFixture from '../../../api/examples/quiz-review.json';
import type {
  DeckCursor,
  QuizOption,
  QuizQuestion,
  QuizSessionData,
  QuizSessionQuestion,
  QuizStorageEnvelope,
} from '../quiz_types';
import {
  addWrongBookPracticeWord,
  createDefaultQuizHistory,
  createDefaultQuizPrefs,
  createDefaultQuizWrongBook,
  createQuizStorage,
  formatLocalIsoDate,
  getWrongBookEntryState,
  hasWrongBookQuizRecord,
  isWrongBookEntryActive,
  MAX_DAILY_TREND_DAYS,
  MAX_RECENT_SESSIONS,
  MAX_WRONGBOOK_ENTRIES,
  MAX_WRONGBOOK_SENSES,
  QUIZ_SCHEMA_VERSION,
  QUIZ_STORAGE_KEYS,
  QUOTA_TRIM_RECENT_SESSIONS,
  recordCompletedSession,
  removeWrongBookPracticeWord,
  resetSharedQuizStorage,
  sanitizeQuizHistory,
  sanitizeQuizPrefs,
  sanitizeQuizSession,
  sanitizeQuizWrongBook,
  useQuizStorage,
  type CompleteSessionInput,
  type WrongWordSnapshot,
} from './quiz_storage';

const SAMPLE_SEED = '0123456789abcdef0123456789abcdef';
const SAMPLE_REVISION = 'q1.42';

function makeClock(initialIso = '2026-12-14T08:00:00.000Z'): {
  now: () => Date;
  set: (iso: string) => void;
  advanceMs: (ms: number) => void;
} {
  let currentMs = Date.parse(initialIso);
  return {
    now: () => new Date(currentMs),
    set: (iso: string) => {
      currentMs = Date.parse(iso);
    },
    advanceMs: (ms: number) => {
      currentMs += ms;
    },
  };
}

function makeOption(
  id: number,
  word: string,
  label: string,
  extraSenses = false,
): QuizOption {
  return {
    id,
    word,
    label,
    label_pos: 'n',
    label_sense_index: 0,
    diff: 3,
    cefr: 'B1',
    cefr_source: 'cefrj',
    ipa: {uk: `/${word}/`, us: `/${word}/`},
    senses: extraSenses
      ? [
          {pos: 'n', zh: label, en: `${word} primary`},
          {pos: 'v', zh: `${label}（动词）`, en: `${word} verb`},
        ]
      : [{pos: 'n', zh: label, en: `${word} gloss`}],
  };
}

function makeSessionQuestion(kind: 'en-zh' | 'zh-en' = 'en-zh'): QuizSessionQuestion {
  return {
    kind,
    prompt: {
      id: 10421,
      word: 'harbor',
      pos: 'n',
      diff: 3,
      cefr: 'B1',
      cefr_source: 'cefrj',
      ipa: {uk: '/ˈhɑː.bə/', us: '/ˈhɑːr.bɚ/'},
    },
    options: [
      makeOption(22507, 'meadow', '草地；牧场'),
      makeOption(10421, 'harbor', '港口；港湾', true),
      makeOption(7316, 'corridor', '走廊；通道'),
      makeOption(24980, 'orchard', '果园'),
    ],
    answer_id: 10421,
  };
}

function makeSampleSession(overrides: Partial<QuizSessionData> = {}): QuizSessionData {
  return {
    sessionId: 'sess-1',
    source: 'random',
    mode: 'mixed',
    diff: 3,
    roundSize: 10,
    deck: {
      seed: SAMPLE_SEED,
      revision: SAMPLE_REVISION,
      nextOffset: 10,
      candidateTotal: 1420,
    },
    questions: [makeSessionQuestion('en-zh')],
    answers: [
      {
        selectedOptionId: 10421,
        correct: true,
        answeredAt: '2026-12-14T08:01:00.000Z',
      },
    ],
    currentIndex: 0,
    revealed: true,
    pendingReviewWords: [],
    startedAt: '2026-12-14T08:00:00.000Z',
    updatedAt: '2026-12-14T08:01:00.000Z',
    datasetVersion: 42,
    ...overrides,
  };
}

function makeWrongSnapshot(word: string, overrides: Partial<WrongWordSnapshot> = {}): WrongWordSnapshot {
  return {
    word,
    id: 1001,
    datasetVersion: 42,
    diff: 3,
    cefr: 'B1',
    ipa: {uk: '/test/', us: '/test/'},
    senses: [
      {pos: 'n', zh: '释义 1', en: 'sense 1'},
      {pos: 'v', zh: '释义 2', en: 'sense 2'},
    ],
    ...overrides,
  };
}

function makeCompleteInput(
  sessionId: string,
  overrides: Partial<CompleteSessionInput> = {},
): CompleteSessionInput {
  return {
    sessionId,
    source: 'random',
    mode: 'mixed',
    diff: 0,
    durationMs: 42_000,
    outcomes: [
      {diff: 1, kind: 'en-zh', correct: true},
      {diff: 3, kind: 'zh-en', correct: false},
      {diff: 3, kind: 'en-zh', correct: true},
    ],
    wrongWords: ['harbor'],
    ...overrides,
  };
}

function clearQuizKeys(): void {
  for (const key of Object.values(QUIZ_STORAGE_KEYS)) {
    window.localStorage.removeItem(key);
  }
}

describe('quiz_storage', () => {
  beforeEach(() => {
    clearQuizKeys();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearQuizKeys();
  });

  describe('defaults and 4-key persistence round-trip', () => {
    it('loads default state in persistent mode when storage is empty', () => {
      const store = createQuizStorage();
      expect(store.storageMode.value).toBe('persistent');
      expect(store.prefs.value).toEqual(createDefaultQuizPrefs());
      expect(store.session.value).toBeNull();
      expect(store.wrongBook.value).toEqual(createDefaultQuizWrongBook());
      expect(store.history.value).toEqual(createDefaultQuizHistory());
    });

    it('round-trips prefs, deck cursors, session, wrongBook, and history with versioned envelopes', () => {
      const clock = makeClock('2026-12-14T10:00:00.000Z');
      const store = createQuizStorage({now: clock.now});

      store.updatePrefs({mode: 'zh-en', diff: 3, roundSize: 20});
      const cursor: DeckCursor = {
        seed: SAMPLE_SEED,
        revision: SAMPLE_REVISION,
        nextOffset: 20,
        candidateTotal: 1420,
        updatedAt: clock.now().toISOString(),
      };
      store.saveDeckCursor(3, cursor);
      expect(store.getDeckCursor(3)).toEqual(cursor);
      expect(store.getDeckCursor(1)).toBeNull();

      const sampleSession = makeSampleSession();
      store.saveSession(sampleSession);
      store.recordWrong(makeWrongSnapshot('harbor'));
      expect(store.completeSession(makeCompleteInput('round-1'))).toEqual({
        recorded: true,
        persisted: true,
      });

      // Verify persisted envelope structure for all 4 keys.
      for (const key of Object.values(QUIZ_STORAGE_KEYS)) {
        const raw = window.localStorage.getItem(key);
        expect(raw).not.toBeNull();
        const env = JSON.parse(raw!) as QuizStorageEnvelope<unknown>;
        expect(env.schemaVersion).toBe(QUIZ_SCHEMA_VERSION);
        expect(env.updatedAt).toBe('2026-12-14T10:00:00.000Z');
      }

      // Fresh instance reads back identical data.
      const reloaded = createQuizStorage({now: clock.now});
      expect(reloaded.storageMode.value).toBe('persistent');
      expect(reloaded.prefs.value).toEqual(store.prefs.value);
      expect(reloaded.getDeckCursor(3)).toEqual(cursor);
      expect(reloaded.session.value).toEqual(sampleSession);
      expect(reloaded.wrongBook.value).toEqual(store.wrongBook.value);
      expect(reloaded.history.value).toEqual(store.history.value);

      // Clearing deck cursor & session removes them cleanly.
      reloaded.saveDeckCursor(3, null);
      expect(reloaded.getDeckCursor(3)).toBeNull();
      reloaded.clearSession();
      expect(reloaded.session.value).toBeNull();
      expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.session)).toBeNull();
    });
  });

  describe('whitelist sanitization and corruption resilience', () => {
    it('falls back to defaults on broken JSON or invalid envelopes without throwing', () => {
      window.localStorage.setItem(QUIZ_STORAGE_KEYS.prefs, '{broken-json');
      window.localStorage.setItem(QUIZ_STORAGE_KEYS.session, 'null');
      window.localStorage.setItem(
        QUIZ_STORAGE_KEYS.wrongBook,
        JSON.stringify({schemaVersion: 0, updatedAt: 'bad', data: {}}),
      );
      window.localStorage.setItem(QUIZ_STORAGE_KEYS.history, JSON.stringify('not-an-envelope'));

      const store = createQuizStorage();
      expect(store.storageMode.value).toBe('persistent');
      expect(store.prefs.value).toEqual(createDefaultQuizPrefs());
      expect(store.session.value).toBeNull();
      expect(store.wrongBook.value).toEqual(createDefaultQuizWrongBook());
      expect(store.history.value).toEqual(createDefaultQuizHistory());
    });

    it('sanitizes invalid enums, out-of-range numbers, mismatched keys, and oversized senses', () => {
      const prefs = sanitizeQuizPrefs({
        mode: 'invalid-mode',
        diff: 9,
        roundSize: 15,
        decks: {
          '3': {
            seed: SAMPLE_SEED,
            revision: SAMPLE_REVISION,
            nextOffset: 10,
            candidateTotal: 500,
            updatedAt: '2026-12-14T00:00:00.000Z',
          },
          '0': {
            seed: SAMPLE_SEED,
            revision: 'q1.0',
            nextOffset: 0,
            candidateTotal: 500,
            updatedAt: '2026-12-14T00:00:00.000Z',
          },
          '1': {
            seed: SAMPLE_SEED,
            revision: 'q1.18446744073709551615',
            nextOffset: 0,
            candidateTotal: 500,
            updatedAt: '2026-12-14T00:00:00.000Z',
          },
          '4': {
            seed: SAMPLE_SEED,
            revision: 'q1.18446744073709551616',
            nextOffset: 0,
            candidateTotal: 500,
            updatedAt: '2026-12-14T00:00:00.000Z',
          },
          '5': {
            seed: SAMPLE_SEED,
            revision: 'q1.01',
            nextOffset: 0,
            candidateTotal: 500,
            updatedAt: '2026-12-14T00:00:00.000Z',
          },
          '2': {
            seed: 'not-a-32-hex-seed',
            revision: SAMPLE_REVISION,
            nextOffset: -1,
            candidateTotal: 100,
            updatedAt: '2026-12-14T00:00:00.000Z',
          },
          '99': {
            seed: SAMPLE_SEED,
            revision: SAMPLE_REVISION,
            nextOffset: 0,
            candidateTotal: 10,
            updatedAt: '2026-12-14T00:00:00.000Z',
          },
        },
      });
      expect(prefs.mode).toBe('en-zh');
      expect(prefs.diff).toBe(0);
      expect(prefs.roundSize).toBe(10);
      expect(Object.keys(prefs.decks).sort()).toEqual(['0', '1', '3']);

      // Corrupt session cases drop to null.
      expect(sanitizeQuizSession({...makeSampleSession(), currentIndex: 99})).toBeNull();
      expect(sanitizeQuizSession({...makeSampleSession(), questions: [], pendingReviewWords: []})).toBeNull();
      const badQuestion = makeSessionQuestion('en-zh');
      badQuestion.options[1]!.label = '不匹配释义';
      expect(sanitizeQuizSession({...makeSampleSession(), questions: [badQuestion]})).toBeNull();

      // WrongBook drops bad entries, caps senses to 3, and handles prototype-sensitive headwords safely.
      const book = sanitizeQuizWrongBook({
        entries: {
          constructor: {
            word: 'constructor',
            id: 77,
            datasetVersion: 42,
            diff: 4,
            cefr: 'INVALID',
            ipa: {uk: '/kənˈstrʌk.tə/', us: ''},
            senses: [
              {pos: 'n', zh: '一', source: 'ecdict'},
              {pos: 'n', zh: '二'},
              {pos: 'n', zh: '三'},
              {pos: 'n', zh: '四'},
            ],
            wrongCount: 2,
            correctStreak: 1,
            status: 'active',
            firstWrongAt: '2026-12-14T00:00:00.000Z',
            lastWrongAt: '2026-12-14T01:00:00.000Z',
            lastSeenAt: '2026-12-14T01:00:00.000Z',
            updatedAt: '2026-12-14T01:00:00.000Z',
          },
          mismatch: {
            word: 'other',
            id: 78,
            datasetVersion: 42,
            diff: 2,
            senses: [],
            wrongCount: 1,
            correctStreak: 0,
            status: 'active',
            firstWrongAt: '2026-12-14T00:00:00.000Z',
            lastWrongAt: '2026-12-14T00:00:00.000Z',
            lastSeenAt: '2026-12-14T00:00:00.000Z',
            updatedAt: '2026-12-14T00:00:00.000Z',
          },
          badStatus: {
            word: 'badStatus',
            id: 79,
            datasetVersion: 42,
            diff: 6,
            senses: [],
            wrongCount: 0,
            correctStreak: -1,
            status: 'deleted',
            firstWrongAt: '2026-12-14T00:00:00.000Z',
            lastWrongAt: '2026-12-14T00:00:00.000Z',
            lastSeenAt: '2026-12-14T00:00:00.000Z',
            updatedAt: '2026-12-14T00:00:00.000Z',
          },
        },
      });
      expect(Object.keys(book.entries)).toEqual(['constructor']);
      const constructorEntry = book.entries['constructor']!;
      expect(constructorEntry.cefr).toBeUndefined();
      expect(constructorEntry.ipa).toEqual({uk: '/kənˈstrʌk.tə/'});
      expect(constructorEntry.senses).toHaveLength(MAX_WRONGBOOK_SENSES);
      expect(constructorEntry.senses[0]).toEqual({pos: 'n', zh: '一'});

      // History clamps correct <= answered, drops invalid dates, and deduplicates sessionId.
      const fixedNow = () => new Date(2026, 11, 14, 12, 0, 0);
      const hist = sanitizeQuizHistory(
        {
          aggregates: {
            totalSessions: 5,
            totalAnswered: 10,
            totalCorrect: 99,
            byDiff: {
              '1': {answered: 4, correct: 10},
              '3': {answered: -2, correct: 1},
            },
            byKind: {
              'en-zh': {answered: 6, correct: 5},
              'zh-en': {answered: 4, correct: 9},
            },
          },
          dailyTrend: [
            {date: '2026-02-30', sessions: 1, answered: 5, correct: 5},
            {date: '2026-12-14', sessions: 2, answered: 10, correct: 15},
            {date: '2026-12-10', sessions: 1, answered: 5, correct: 4},
          ],
          recentSessions: [
            {
              sessionId: 'dup',
              source: 'random',
              mode: 'en-zh',
              diff: 1,
              total: 10,
              correct: 12,
              durationMs: 5000,
              completedAt: '2026-12-14T00:00:00.000Z',
              wrongWords: ['harbor', 'harbor', ''],
            },
            {
              sessionId: 'dup',
              source: 'random',
              mode: 'en-zh',
              diff: 1,
              total: 5,
              correct: 5,
              durationMs: 2000,
              completedAt: '2026-12-14T01:00:00.000Z',
              wrongWords: [],
            },
            {
              sessionId: 'bad',
              source: 'unknown',
              mode: 'en-zh',
              diff: 1,
              total: 5,
              correct: 5,
              durationMs: 1000,
              completedAt: 'not-a-date',
              wrongWords: [],
            },
          ],
        },
        fixedNow,
      );
      expect(hist.aggregates.totalCorrect).toBe(10);
      expect(hist.aggregates.byDiff[1]).toEqual({answered: 4, correct: 4});
      expect(hist.aggregates.byDiff[3]).toEqual({answered: 0, correct: 0});
      expect(hist.aggregates.byKind['zh-en']).toEqual({answered: 4, correct: 4});
      expect(hist.dailyTrend).toEqual([
        {date: '2026-12-10', sessions: 1, answered: 5, correct: 4},
        {date: '2026-12-14', sessions: 2, answered: 10, correct: 10},
      ]);
      expect(hist.recentSessions).toHaveLength(1);
      expect(hist.recentSessions[0]!.correct).toBe(10);
      expect(hist.recentSessions[0]!.wrongWords).toEqual(['harbor']);
    });

    it('enforces shared API question invariants, answer derivation, progress consistency, and review headword policy on stored sessions using api/examples fixtures', () => {
      const randomQuestions = (randomFixture.data.questions as unknown as QuizQuestion[]).map(
        (q, idx): QuizSessionQuestion => ({
          ...(JSON.parse(JSON.stringify(q)) as QuizQuestion),
          kind: idx === 0 ? 'en-zh' : 'zh-en',
        }),
      );
      const reviewQuestion: QuizSessionQuestion = {
        ...(JSON.parse(JSON.stringify(reviewFixture.data.questions[0])) as QuizQuestion),
        kind: 'en-zh',
      };

      // Valid sessions built directly from api/examples/quiz-random.json and quiz-review.json pass.
      const randomSession = makeSampleSession({
        questions: randomQuestions,
        answers: [
          {
            selectedOptionId: 22507, // distractor ("meadow"), NOT answer_id 10421
            correct: true, // forged true must be overridden to false
            answeredAt: '2026-12-14T08:01:00.000Z',
          },
          {
            selectedOptionId: 28811, // exact answer_id ("reluctant")
            correct: false, // forged false must be overridden to true
            answeredAt: '2026-12-14T08:02:00.000Z',
          },
        ],
        currentIndex: 1,
        revealed: true,
      });
      const sanitizedRandom = sanitizeQuizSession(randomSession);
      expect(sanitizedRandom).not.toBeNull();
      expect(sanitizedRandom!.answers[0]!.correct).toBe(false);
      expect(sanitizedRandom!.answers[1]!.correct).toBe(true);

      // Review fixture session drops invalid pendingReviewWords while keeping valid verbatim words.
      const reviewSession = makeSampleSession({
        source: 'review',
        deck: null,
        questions: [reviewQuestion],
        answers: [],
        currentIndex: 0,
        revealed: false,
        pendingReviewWords: [
          'Xerox',
          '',
          '   ',
          '\uD800',
          'bad\uDC00',
          '😀'.repeat(128),
          '😀'.repeat(129),
          'the',
        ],
      });
      const sanitizedReview = sanitizeQuizSession(reviewSession);
      expect(sanitizedReview).not.toBeNull();
      expect(sanitizedReview!.pendingReviewWords).toEqual([
        'Xerox',
        '   ',
        '😀'.repeat(128),
        'the',
      ]);

      // Inconsistent saved sessions are rejected cleanly as null (no crash, no resume card).
      // 1. questions.length + pendingReviewWords.length > roundSize.
      expect(
        sanitizeQuizSession(
          makeSampleSession({
            source: 'review',
            deck: null,
            roundSize: 10,
            questions: [reviewQuestion],
            answers: [],
            currentIndex: 0,
            revealed: false,
            pendingReviewWords: Array.from({length: 10}, (_, i) => `extra-${i}`),
          }),
        ),
      ).toBeNull();

      // 2. Duplicate prompt headword across loaded questions.
      const dupQuestionCopy: QuizSessionQuestion = JSON.parse(
        JSON.stringify(randomQuestions[0]),
      ) as QuizSessionQuestion;
      expect(
        sanitizeQuizSession(
          makeSampleSession({
            questions: [randomQuestions[0]!, dupQuestionCopy],
            answers: [],
            currentIndex: 0,
            revealed: false,
          }),
        ),
      ).toBeNull();

      // 3. Repeated pendingReviewWords.
      expect(
        sanitizeQuizSession(
          makeSampleSession({
            source: 'review',
            deck: null,
            questions: [reviewQuestion],
            answers: [],
            currentIndex: 0,
            revealed: false,
            pendingReviewWords: ['Xerox', 'Xerox'],
          }),
        ),
      ).toBeNull();

      // 4. pendingReviewWords overlaps a loaded question's prompt word.
      expect(
        sanitizeQuizSession(
          makeSampleSession({
            source: 'review',
            deck: null,
            questions: [reviewQuestion],
            answers: [],
            currentIndex: 0,
            revealed: false,
            pendingReviewWords: [reviewQuestion.prompt.word, 'the'],
          }),
        ),
      ).toBeNull();

      // Question invariant tamper checks on stored sessions.
      const cloneRandomQ = (): QuizSessionQuestion =>
        JSON.parse(JSON.stringify(randomQuestions[0])) as QuizSessionQuestion;

      // 1. Duplicate option IDs.
      const dupOptQ = cloneRandomQ();
      dupOptQ.options[0]!.id = dupOptQ.options[2]!.id;
      expect(
        sanitizeQuizSession(
          makeSampleSession({questions: [dupOptQ], answers: [], currentIndex: 0, revealed: false}),
        ),
      ).toBeNull();

      // 2. option.diff !== prompt.diff.
      const diffMismatchQ = cloneRandomQ();
      diffMismatchQ.options[0]!.diff = 4;
      expect(
        sanitizeQuizSession(
          makeSampleSession({
            questions: [diffMismatchQ],
            answers: [],
            currentIndex: 0,
            revealed: false,
          }),
        ),
      ).toBeNull();

      // 3. prompt.pos !== answer option's label_pos.
      const posMismatchQ = cloneRandomQ();
      posMismatchQ.prompt.pos = 'v';
      expect(
        sanitizeQuizSession(
          makeSampleSession({
            questions: [posMismatchQ],
            answers: [],
            currentIndex: 0,
            revealed: false,
          }),
        ),
      ).toBeNull();

      // 4. answer_id !== prompt.id.
      const answerIdMismatchQ = cloneRandomQ();
      answerIdMismatchQ.answer_id = answerIdMismatchQ.options[0]!.id;
      expect(
        sanitizeQuizSession(
          makeSampleSession({
            questions: [answerIdMismatchQ],
            answers: [],
            currentIndex: 0,
            revealed: false,
          }),
        ),
      ).toBeNull();

      // 5. Stored answer selectedOptionId not in question's options (or null) -> rejected.
      expect(
        sanitizeQuizSession(
          makeSampleSession({
            questions: [cloneRandomQ()],
            answers: [{selectedOptionId: 999999, correct: false, answeredAt: '2026-12-14T08:01:00.000Z'}],
            currentIndex: 0,
            revealed: true,
          }),
        ),
      ).toBeNull();
      expect(
        sanitizeQuizSession({
          ...makeSampleSession({
            questions: [cloneRandomQ()],
            currentIndex: 0,
            revealed: true,
          }),
          answers: [{selectedOptionId: null, correct: false, answeredAt: '2026-12-14T08:01:00.000Z'}],
        }),
      ).toBeNull();

      // 6. Progress index / revealed / answer count inconsistencies -> rejected.
      expect(
        sanitizeQuizSession(
          makeSampleSession({
            questions: [cloneRandomQ()],
            answers: [],
            currentIndex: 0,
            revealed: true,
          }),
        ),
      ).toBeNull();
      expect(
        sanitizeQuizSession(
          makeSampleSession({
            questions: [cloneRandomQ()],
            answers: [{selectedOptionId: 10421, correct: true, answeredAt: '2026-12-14T08:01:00.000Z'}],
            currentIndex: 0,
            revealed: false,
          }),
        ),
      ).toBeNull();
      expect(
        sanitizeQuizSession(
          makeSampleSession({
            questions: [cloneRandomQ()],
            answers: [{selectedOptionId: 10421, correct: true, answeredAt: '2026-12-14T08:01:00.000Z'}],
            currentIndex: 1,
            revealed: true,
          }),
        ),
      ).toBeNull();
      expect(
        sanitizeQuizSession(
          makeSampleSession({
            questions: randomQuestions,
            answers: [],
            currentIndex: 1,
            revealed: false,
          }),
        ),
      ).toBeNull();
      // Valid completed-all-loaded-questions state (currentIndex === questions.length, revealed === false).
      expect(
        sanitizeQuizSession(
          makeSampleSession({
            questions: [cloneRandomQ()],
            answers: [{selectedOptionId: 10421, correct: true, answeredAt: '2026-12-14T08:01:00.000Z'}],
            currentIndex: 1,
            revealed: false,
          }),
        ),
      ).not.toBeNull();

      // 7. Deck revision > uint64 max is rejected.
      expect(
        sanitizeQuizSession(
          makeSampleSession({
            deck: {
              seed: SAMPLE_SEED,
              revision: 'q1.18446744073709551616',
              nextOffset: 10,
            },
          }),
        ),
      ).toBeNull();
    });
  });

  describe('degradation modes: future schemaVersion, SecurityError, QuotaExceededError', () => {
    it('enters readonly mode on higher schemaVersion, exposes read data, and never overwrites localStorage', () => {
      const futureRaw = JSON.stringify({
        schemaVersion: QUIZ_SCHEMA_VERSION + 1,
        updatedAt: '2027-01-01T00:00:00.000Z',
        data: {
          mode: 'zh-en',
          diff: 4,
          roundSize: 30,
          decks: {},
          futureField: 'keep-me',
        },
      });
      window.localStorage.setItem(QUIZ_STORAGE_KEYS.prefs, futureRaw);

      const setSpy = vi.spyOn(Storage.prototype, 'setItem');
      const removeSpy = vi.spyOn(Storage.prototype, 'removeItem');

      const store = createQuizStorage();
      expect(store.storageMode.value).toBe('readonly');
      expect(store.prefs.value).toEqual({
        mode: 'zh-en',
        diff: 4,
        roundSize: 30,
        avoidMastered: true,
        tag: null,
        decks: {},
      });

      // Normal writes and session cleanup must not touch localStorage in readonly mode.
      store.updatePrefs({mode: 'mixed'});
      store.recordWrong(makeWrongSnapshot('harbor'));
      store.completeSession(makeCompleteInput('sess-ro'));
      expect(store.clearMasteredWrongWords()).toBe('failed');
      expect(store.clearSession()).toBe('failed');

      expect(setSpy).not.toHaveBeenCalled();
      expect(removeSpy).not.toHaveBeenCalled();
      expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.prefs)).toBe(futureRaw);
      expect(store.storageMode.value).toBe('readonly');
      expect(store.storageReason.value).toBe('future-version');

      // In readonly mode, clearHistory clears only in-memory history without touching localStorage or leaving readonly.
      expect(store.clearHistory()).toBe('failed');
      expect(removeSpy).not.toHaveBeenCalled();
      expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.prefs)).toBe(futureRaw);
      expect(store.storageMode.value).toBe('readonly');

      // Explicit clearAllData is allowed to delete even a future-version key and recovers persistence.
      expect(store.clearAllData()).toBe('ok');
      expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.prefs)).toBeNull();
      expect(store.storageMode.value).toBe('persistent');
      expect(store.storageReason.value).toBe('none');
    });

    it('detects a newer-version envelope written after load and switches to readonly without overwriting it', () => {
      const store = createQuizStorage();
      expect(store.storageMode.value).toBe('persistent');

      const futureWrongBook = JSON.stringify({
        schemaVersion: QUIZ_SCHEMA_VERSION + 1,
        updatedAt: '2027-01-01T00:00:00.000Z',
        data: {entries: {}, futureFlag: true},
      });
      window.localStorage.setItem(QUIZ_STORAGE_KEYS.wrongBook, futureWrongBook);

      const setSpy = vi.spyOn(Storage.prototype, 'setItem');
      store.recordWrong(makeWrongSnapshot('harbor'));

      expect(setSpy).not.toHaveBeenCalled();
      expect(store.storageMode.value).toBe('readonly');
      expect(store.storageReason.value).toBe('future-version');
      expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.wrongBook)).toBe(futureWrongBook);

      // Also guard saveSession against a newer-version session envelope written after load.
      setSpy.mockRestore();
      window.localStorage.removeItem(QUIZ_STORAGE_KEYS.wrongBook);
      const store2 = createQuizStorage();
      const futureSession = JSON.stringify({
        schemaVersion: QUIZ_SCHEMA_VERSION + 1,
        updatedAt: '2027-01-01T00:00:00.000Z',
        data: {futureSession: true},
      });
      window.localStorage.setItem(QUIZ_STORAGE_KEYS.session, futureSession);

      const setSpy2 = vi.spyOn(Storage.prototype, 'setItem');
      const removeSpy2 = vi.spyOn(Storage.prototype, 'removeItem');
      store2.saveSession(makeSampleSession());
      expect(setSpy2).not.toHaveBeenCalled();
      expect(store2.storageMode.value).toBe('readonly');
      expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.session)).toBe(futureSession);

      expect(store2.clearSession()).toBe('failed');
      expect(removeSpy2).not.toHaveBeenCalled();
      expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.session)).toBe(futureSession);

      // Quota-recovery trim must not overwrite a future-version history envelope written after load.
      setSpy2.mockRestore();
      removeSpy2.mockRestore();
      window.localStorage.removeItem(QUIZ_STORAGE_KEYS.session);
      const store3 = createQuizStorage();
      const futureHistory = JSON.stringify({
        schemaVersion: QUIZ_SCHEMA_VERSION + 1,
        updatedAt: '2027-01-01T00:00:00.000Z',
        data: {aggregates: {}, dailyTrend: [], recentSessions: [], futureHistory: true},
      });
      window.localStorage.setItem(QUIZ_STORAGE_KEYS.history, futureHistory);
      const quotaSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key: string) => {
        if (key === QUIZ_STORAGE_KEYS.wrongBook) {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
      });
      store3.recordWrong(makeWrongSnapshot('harbor'));
      expect(store3.storageMode.value).toBe('readonly');
      expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.history)).toBe(futureHistory);
      expect(quotaSpy).toHaveBeenCalledTimes(1);
    });

    it('preserves concurrent updates across two controllers on one backend for wrongBook, history, and prefs', () => {
      const clock = makeClock('2026-12-14T08:00:00.000Z');
      const tabA = createQuizStorage({now: clock.now});
      const tabB = createQuizStorage({now: clock.now});

      // Two controllers each record a different wrong word -> both survive.
      tabA.recordWrong(makeWrongSnapshot('harbor', {id: 1}));
      clock.advanceMs(1000);
      tabB.recordWrong(makeWrongSnapshot('meadow', {id: 2}));

      expect(Object.keys(tabB.wrongBook.value.entries).sort()).toEqual(['harbor', 'meadow']);
      tabA.reload();
      expect(Object.keys(tabA.wrongBook.value.entries).sort()).toEqual(['harbor', 'meadow']);

      // Two controllers each settle a different history round -> both survive.
      clock.advanceMs(1000);
      expect(tabA.completeSession(makeCompleteInput('round-tab-a'))).toEqual({
        recorded: true,
        persisted: true,
      });
      clock.advanceMs(1000);
      expect(tabB.completeSession(makeCompleteInput('round-tab-b'))).toEqual({
        recorded: true,
        persisted: true,
      });

      expect(tabB.history.value.aggregates.totalSessions).toBe(2);
      expect(tabB.history.value.recentSessions.map((s) => s.sessionId)).toEqual([
        'round-tab-b',
        'round-tab-a',
      ]);
      tabA.reload();
      expect(tabA.history.value.aggregates.totalSessions).toBe(2);
      expect(tabA.history.value.recentSessions.map((s) => s.sessionId)).toEqual([
        'round-tab-b',
        'round-tab-a',
      ]);

      // Two controllers update prefs and deck cursors independently -> both survive.
      const cursor: DeckCursor = {
        seed: SAMPLE_SEED,
        revision: SAMPLE_REVISION,
        nextOffset: 10,
        candidateTotal: 1420,
        updatedAt: clock.now().toISOString(),
      };
      tabA.updatePrefs({mode: 'zh-en', roundSize: 20});
      tabB.saveDeckCursor(3, cursor);
      expect(tabB.prefs.value.mode).toBe('zh-en');
      expect(tabB.prefs.value.roundSize).toBe(20);
      expect(tabB.getDeckCursor(3)).toEqual(cursor);
    });

    it('falls back to memory mode when Storage.prototype.getItem or setItem throws SecurityError', () => {
      const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new DOMException('Blocked', 'SecurityError');
      });
      const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('Blocked', 'SecurityError');
      });

      const store = createQuizStorage();
      expect(store.storageMode.value).toBe('memory');
      expect(store.storageReason.value).toBe('unavailable');
      store.updatePrefs({mode: 'mixed', diff: 2});
      store.recordWrong(makeWrongSnapshot('meadow'));
      expect(store.prefs.value.mode).toBe('mixed');
      expect(store.wrongBook.value.entries.meadow?.wrongCount).toBe(1);
      expect(setSpy).not.toHaveBeenCalled();

      getSpy.mockRestore();
      setSpy.mockRestore();

      // Also test SecurityError occurring only on first write (getItem works, setItem blocked).
      const writeBlockedSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('Blocked', 'SecurityError');
      });
      const store2 = createQuizStorage();
      expect(store2.storageMode.value).toBe('persistent');
      expect(store2.storageReason.value).toBe('none');
      store2.updatePrefs({roundSize: 30});
      expect(store2.storageMode.value).toBe('memory');
      expect(store2.storageReason.value).toBe('write-failed');
      expect(store2.prefs.value.roundSize).toBe(30);
      expect(writeBlockedSpy).toHaveBeenCalledTimes(1);
    });

    it('trims recent history on QuotaExceededError and retries once; falls back to memory if retry fails', () => {
      const clock = makeClock('2026-12-01T00:00:00.000Z');
      const store = createQuizStorage({now: clock.now});

      // Seed 45 sessions into history so trimming to 30 frees space.
      for (let i = 1; i <= 45; i += 1) {
        clock.advanceMs(60_000);
        store.completeSession(makeCompleteInput(`s-${i}`));
      }
      expect(store.history.value.recentSessions).toHaveLength(45);
      expect(store.history.value.aggregates.totalSessions).toBe(45);

      // 1. First setItem for wrongBook throws QuotaExceededError; trim + retry succeeds.
      const originalSetItem = Storage.prototype.setItem;
      let failedOnce = false;
      const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        if (key === QUIZ_STORAGE_KEYS.wrongBook && !failedOnce) {
          failedOnce = true;
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
        return originalSetItem.call(this, key, value);
      });

      store.recordWrong(makeWrongSnapshot('harbor'));
      expect(store.storageMode.value).toBe('persistent');
      expect(store.history.value.recentSessions).toHaveLength(QUOTA_TRIM_RECENT_SESSIONS);
      expect(store.history.value.aggregates.totalSessions).toBe(45);
      expect(store.wrongBook.value.entries.harbor?.word).toBe('harbor');
      expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.wrongBook)).toContain('"harbor"');
      setSpy.mockRestore();

      // 2. Seed back up to 40 sessions, then make ALL setItem calls throw QuotaExceededError -> memory mode.
      for (let i = 46; i <= 55; i += 1) {
        clock.advanceMs(60_000);
        store.completeSession(makeCompleteInput(`s-${i}`));
      }
      expect(store.history.value.recentSessions).toHaveLength(40);

      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('Quota permanently full', 'QuotaExceededError');
      });

      store.recordWrong(makeWrongSnapshot('orchard'));
      expect(store.storageMode.value).toBe('memory');
      expect(store.storageReason.value).toBe('write-failed');
      expect(store.wrongBook.value.entries.orchard?.word).toBe('orchard');
    });

    it('retries once on transient QuotaExceededError with <=30 history entries, and still removes backend keys on clearAllData() even in memory mode', () => {
      const clock = makeClock('2026-12-14T08:00:00.000Z');
      const store = createQuizStorage({now: clock.now});

      store.updatePrefs({mode: 'zh-en', diff: 3});
      store.saveSession(makeSampleSession());
      for (let i = 1; i <= 5; i += 1) {
        clock.advanceMs(60_000);
        store.completeSession(makeCompleteInput(`short-${i}`));
      }
      expect(store.history.value.recentSessions).toHaveLength(5);

      // 1. Transient quota error with <=30 history entries retries once and stays persistent.
      const originalSetItem = Storage.prototype.setItem;
      let failedOnce = false;
      const transientSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        if (key === QUIZ_STORAGE_KEYS.wrongBook && !failedOnce) {
          failedOnce = true;
          throw new DOMException('Transient quota hit', 'QuotaExceededError');
        }
        return originalSetItem.call(this, key, value);
      });

      store.recordWrong(makeWrongSnapshot('harbor'));
      expect(store.storageMode.value).toBe('persistent');
      expect(store.storageReason.value).toBe('none');
      expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.wrongBook)).toContain('"harbor"');
      transientSpy.mockRestore();

      // 2. Persistent quota failure with <=30 history entries degrades to memory ('write-failed'),
      // yet clearAllData() still removes all keys from localStorage so reload() finds nothing.
      const permSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('Quota full', 'QuotaExceededError');
      });
      store.recordWrong(makeWrongSnapshot('meadow'));
      expect(store.storageMode.value).toBe('memory');
      expect(store.storageReason.value).toBe('write-failed');
      permSpy.mockRestore();

      expect(store.clearAllData()).toBe('ok');
      store.reload();
      expect(store.storageMode.value).toBe('persistent');
      expect(store.prefs.value).toEqual(createDefaultQuizPrefs());
      expect(store.session.value).toBeNull();
      expect(store.wrongBook.value).toEqual(createDefaultQuizWrongBook());
      expect(store.history.value).toEqual(createDefaultQuizHistory());
      for (const key of Object.values(QUIZ_STORAGE_KEYS)) {
        expect(window.localStorage.getItem(key)).toBeNull();
      }
    });

    it('reports partial and failed clear results when removeItem throws', () => {
      const store = createQuizStorage();
      store.updatePrefs({mode: 'zh-en'});
      store.saveSession(makeSampleSession());
      store.recordWrong(makeWrongSnapshot('harbor'));
      store.completeSession(makeCompleteInput('sess-fail-clear'));

      const originalRemoveItem = Storage.prototype.removeItem;
      const partialSpy = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (
        this: Storage,
        key: string,
      ) {
        if (key === QUIZ_STORAGE_KEYS.history) {
          throw new DOMException('Blocked remove', 'SecurityError');
        }
        return originalRemoveItem.call(this, key);
      });

      expect(store.clearHistory()).toBe('failed');
      expect(store.clearAllData()).toBe('partial');
      expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.prefs)).toBeNull();
      expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.history)).not.toBeNull();
      partialSpy.mockRestore();

      const allFailSpy = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
        throw new DOMException('Blocked remove', 'SecurityError');
      });
      expect(store.clearSession()).toBe('failed');
      expect(store.clearAllData()).toBe('failed');
      allFailSpy.mockRestore();
    });
  });

  describe('wrong-book lifecycle and 500-entry eviction order', () => {
    it('tracks wrongCount, promotes to mastered after 2 consecutive corrects, reverts on miss, and supports manual actions', () => {
      const clock = makeClock('2026-12-14T08:00:00.000Z');
      const store = createQuizStorage({now: clock.now});

      // Recording correct for a word NOT in the wrong book is a no-op.
      store.recordCorrect('harbor');
      expect(store.wrongBook.value.entries).toEqual({});

      // Miss #1 creates entry with at most 3 senses.
      store.recordWrong(
        makeWrongSnapshot('harbor', {
          datasetVersion: 42,
          senses: [
            {pos: 'n', zh: '一'},
            {pos: 'v', zh: '二'},
            {pos: 'adj', zh: '三'},
            {pos: 'adv', zh: '四'},
          ],
        }),
      );
      let entry = store.wrongBook.value.entries.harbor!;
      expect(entry.wrongCount).toBe(1);
      expect(entry.correctStreak).toBe(0);
      expect(entry.status).toBe('active');
      expect(entry.senses).toHaveLength(3);
      expect(entry.firstWrongAt).toBe('2026-12-14T08:00:00.000Z');

      // Correct #1: streak 1, still active.
      clock.advanceMs(60_000);
      store.recordCorrect('harbor');
      entry = store.wrongBook.value.entries.harbor!;
      expect(entry.correctStreak).toBe(1);
      expect(entry.status).toBe('active');
      expect(entry.lastSeenAt).toBe('2026-12-14T08:01:00.000Z');

      // Correct #2: streak 2 -> mastered.
      clock.advanceMs(60_000);
      store.recordCorrect('harbor');
      entry = store.wrongBook.value.entries.harbor!;
      expect(entry.correctStreak).toBe(2);
      expect(entry.status).toBe('mastered');

      // Miss again: reverts to active, resets streak, bumps wrongCount, refreshes senses & datasetVersion, keeps firstWrongAt.
      clock.advanceMs(60_000);
      store.recordWrong(
        makeWrongSnapshot('harbor', {
          datasetVersion: 43,
          senses: [{pos: 'n', zh: '港口（新）'}],
        }),
      );
      entry = store.wrongBook.value.entries.harbor!;
      expect(entry.wrongCount).toBe(2);
      expect(entry.correctStreak).toBe(0);
      expect(entry.status).toBe('active');
      expect(entry.datasetVersion).toBe(43);
      expect(entry.senses).toEqual([{pos: 'n', zh: '港口（新）'}]);
      expect(entry.firstWrongAt).toBe('2026-12-14T08:00:00.000Z');
      expect(entry.lastWrongAt).toBe('2026-12-14T08:03:00.000Z');

      // Manual markMastered -> restoreActive -> deleteWrongWord.
      clock.advanceMs(60_000);
      store.markMastered('harbor');
      expect(store.wrongBook.value.entries.harbor!.status).toBe('mastered');

      clock.advanceMs(60_000);
      store.restoreActive('harbor');
      expect(store.wrongBook.value.entries.harbor!.status).toBe('active');
      expect(store.wrongBook.value.entries.harbor!.correctStreak).toBe(0);

      store.deleteWrongWord('harbor');
      expect(store.wrongBook.value.entries.harbor).toBeUndefined();
    });

    it('evicts oldest mastered entries before oldest active entries when exceeding 500 entries', () => {
      const clock = makeClock('2026-01-01T00:00:00.000Z');
      const store = createQuizStorage({now: clock.now});

      // Add oldest active entry first.
      store.recordWrong(makeWrongSnapshot('active-oldest', {id: 1}));

      // Add two mastered entries with NEWER timestamps than active-oldest.
      clock.set('2026-02-01T00:00:00.000Z');
      store.recordWrong(makeWrongSnapshot('mastered-older', {id: 2}));
      clock.set('2026-02-02T00:00:00.000Z');
      store.markMastered('mastered-older');

      clock.set('2026-03-01T00:00:00.000Z');
      store.recordWrong(makeWrongSnapshot('mastered-newer', {id: 3}));
      clock.set('2026-03-02T00:00:00.000Z');
      store.markMastered('mastered-newer');

      // Fill remaining 497 active entries up to 500.
      clock.set('2026-04-01T00:00:00.000Z');
      for (let i = 4; i <= MAX_WRONGBOOK_ENTRIES; i += 1) {
        clock.advanceMs(1000);
        store.recordWrong(makeWrongSnapshot(`word-${i}`, {id: i}));
      }
      expect(Object.keys(store.wrongBook.value.entries)).toHaveLength(MAX_WRONGBOOK_ENTRIES);

      // Updating an existing word at capacity does not evict anyone.
      clock.advanceMs(1000);
      store.recordWrong(makeWrongSnapshot('word-4', {id: 4}));
      expect(Object.keys(store.wrongBook.value.entries)).toHaveLength(MAX_WRONGBOOK_ENTRIES);
      expect(store.wrongBook.value.entries['mastered-older']).toBeDefined();

      // 501st word evicts mastered-older first (even though active-oldest is older!).
      clock.advanceMs(1000);
      store.recordWrong(makeWrongSnapshot('overflow-1', {id: 501}));
      expect(Object.keys(store.wrongBook.value.entries)).toHaveLength(MAX_WRONGBOOK_ENTRIES);
      expect(store.wrongBook.value.entries['mastered-older']).toBeUndefined();
      expect(store.wrongBook.value.entries['mastered-newer']).toBeDefined();
      expect(store.wrongBook.value.entries['active-oldest']).toBeDefined();

      // 502nd word evicts mastered-newer second.
      clock.advanceMs(1000);
      store.recordWrong(makeWrongSnapshot('overflow-2', {id: 502}));
      expect(store.wrongBook.value.entries['mastered-newer']).toBeUndefined();
      expect(store.wrongBook.value.entries['active-oldest']).toBeDefined();

      // 503rd word (no mastered left) evicts active-oldest third.
      clock.advanceMs(1000);
      store.recordWrong(makeWrongSnapshot('overflow-3', {id: 503}));
      expect(store.wrongBook.value.entries['active-oldest']).toBeUndefined();
      expect(store.wrongBook.value.entries['overflow-3']).toBeDefined();
    });
  });

  describe('history settlement, deduplication, and 90-day / 100-session caps', () => {
    it('deduplicates by sessionId and enforces 90-day dailyTrend and 100-session recentSessions caps', () => {
      const startDate = new Date(2026, 0, 1, 12, 0, 0); // local noon on 2026-01-01
      let current = new Date(startDate.getTime());
      const store = createQuizStorage({now: () => new Date(current.getTime())});

      // Duplicate sessionId settlement is ignored (already durably persisted).
      const firstInput = makeCompleteInput('sess-dup');
      expect(store.completeSession(firstInput)).toEqual({recorded: true, persisted: true});
      expect(store.completeSession(firstInput)).toEqual({recorded: false, persisted: true});
      expect(store.history.value.aggregates.totalSessions).toBe(1);
      expect(store.history.value.aggregates.totalAnswered).toBe(3);
      expect(store.history.value.aggregates.totalCorrect).toBe(2);
      expect(store.history.value.aggregates.byDiff[1]).toEqual({answered: 1, correct: 1});
      expect(store.history.value.aggregates.byDiff[3]).toEqual({answered: 2, correct: 1});
      expect(store.history.value.aggregates.byKind['en-zh']).toEqual({answered: 2, correct: 2});
      expect(store.history.value.aggregates.byKind['zh-en']).toEqual({answered: 1, correct: 0});

      // Add 105 more sessions across 105 consecutive local days (total 106 sessions, 106 days).
      for (let day = 1; day <= 105; day += 1) {
        current = new Date(2026, 0, 1 + day, 12, 0, 0);
        expect(store.completeSession(makeCompleteInput(`sess-${day}`))).toEqual({
          recorded: true,
          persisted: true,
        });
      }

      expect(store.history.value.aggregates.totalSessions).toBe(106);
      expect(store.history.value.dailyTrend).toHaveLength(MAX_DAILY_TREND_DAYS);
      expect(store.history.value.dailyTrend[0]!.date).toBe(
        formatLocalIsoDate(new Date(2026, 0, 1 + 16, 12, 0, 0)),
      );
      expect(store.history.value.dailyTrend[MAX_DAILY_TREND_DAYS - 1]!.date).toBe(
        formatLocalIsoDate(new Date(2026, 0, 1 + 105, 12, 0, 0)),
      );

      expect(store.history.value.recentSessions).toHaveLength(MAX_RECENT_SESSIONS);
      expect(store.history.value.recentSessions[0]!.sessionId).toBe('sess-105');
      expect(store.history.value.recentSessions[MAX_RECENT_SESSIONS - 1]!.sessionId).toBe('sess-6');
    });

    it('filters dailyTrend to the last 90 browser-local calendar days (dropping January 2025) on load and settlement without affecting lifetime aggregates', () => {
      const today = () => new Date(2026, 11, 14, 12, 0, 0); // 2026-12-14 local noon
      const cutoffDay = formatLocalIsoDate(new Date(2026, 11, 14 - 89, 12, 0, 0)); // 2026-09-16
      const oneDayBeforeCutoff = formatLocalIsoDate(new Date(2026, 11, 14 - 90, 12, 0, 0)); // 2026-09-15

      // Seed persisted history with a January 2025 entry, boundary entries, and lifetime aggregates.
      const seeded = {
        schemaVersion: QUIZ_SCHEMA_VERSION,
        updatedAt: '2026-12-14T00:00:00.000Z',
        data: {
          aggregates: {
            totalSessions: 4,
            totalAnswered: 40,
            totalCorrect: 32,
            byDiff: {
              1: {answered: 10, correct: 8},
              2: {answered: 10, correct: 8},
              3: {answered: 10, correct: 8},
              4: {answered: 10, correct: 8},
              5: {answered: 0, correct: 0},
            },
            byKind: {
              'en-zh': {answered: 20, correct: 16},
              'zh-en': {answered: 20, correct: 16},
            },
          },
          dailyTrend: [
            {date: '2025-01-15', sessions: 1, answered: 10, correct: 7},
            {date: oneDayBeforeCutoff, sessions: 1, answered: 10, correct: 8},
            {date: cutoffDay, sessions: 1, answered: 10, correct: 9},
            {date: '2026-12-14', sessions: 1, answered: 10, correct: 8},
          ],
          recentSessions: [],
        },
      };
      window.localStorage.setItem(QUIZ_STORAGE_KEYS.history, JSON.stringify(seeded));

      // On load: Jan 2025 and (today - 90d) are dropped; (today - 89d) and today remain; aggregates stay intact.
      const store = createQuizStorage({now: today});
      expect(store.history.value.dailyTrend.map((d) => d.date)).toEqual([cutoffDay, '2026-12-14']);
      expect(store.history.value.aggregates.totalSessions).toBe(4);
      expect(store.history.value.aggregates.totalAnswered).toBe(40);
      // Old schema-1 history missing byKind['listen-zh'] defaults cleanly to 0/0.
      expect(store.history.value.aggregates.byKind['listen-zh']).toEqual({
        answered: 0,
        correct: 0,
      });
      expect(store.history.value.aggregates.totalCorrect).toBe(32);

      // On settlement: pure recordCompletedSession drops Jan 2025 from dailyTrend while updating lifetime aggregates.
      const priorHistory = recordCompletedSession(
        createDefaultQuizHistory(),
        makeCompleteInput('sess-jan-2025', {
          completedAt: new Date(2025, 0, 15, 12, 0, 0).toISOString(),
        }),
        () => new Date(2025, 0, 15, 12, 0, 0),
      );
      expect(priorHistory.dailyTrend.map((d) => d.date)).toEqual(['2025-01-15']);

      const settledHistory = recordCompletedSession(
        priorHistory,
        makeCompleteInput('sess-dec-2026', {
          completedAt: new Date(2026, 11, 14, 12, 0, 0).toISOString(),
        }),
        today,
      );
      expect(settledHistory.dailyTrend.map((d) => d.date)).toEqual(['2026-12-14']);
      expect(settledHistory.aggregates.totalSessions).toBe(2);
      expect(settledHistory.aggregates.totalAnswered).toBe(6);
      expect(settledHistory.aggregates.totalCorrect).toBe(4);
    });
  });

  describe('tiered clearing', () => {
    it('supports clearing mastered wrong words only, clearing history only, and clearing all quiz data', () => {
      const clock = makeClock('2026-12-14T08:00:00.000Z');
      const store = createQuizStorage({now: clock.now});

      store.updatePrefs({mode: 'zh-en', diff: 2, roundSize: 20});
      store.saveSession(makeSampleSession());
      store.recordWrong(makeWrongSnapshot('active-word', {id: 1}));
      store.recordWrong(makeWrongSnapshot('mastered-word', {id: 2}));
      store.markMastered('mastered-word');
      store.completeSession(makeCompleteInput('sess-1'));

      // 1. Clear mastered wrong words only.
      expect(store.clearMasteredWrongWords()).toBe('ok');
      expect(Object.keys(store.wrongBook.value.entries)).toEqual(['active-word']);
      expect(store.history.value.aggregates.totalSessions).toBe(1);
      expect(store.prefs.value.mode).toBe('zh-en');

      // 2. Clear history only.
      expect(store.clearHistory()).toBe('ok');
      expect(store.history.value).toEqual(createDefaultQuizHistory());
      expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.history)).toBeNull();
      expect(Object.keys(store.wrongBook.value.entries)).toEqual(['active-word']);
      expect(store.prefs.value.mode).toBe('zh-en');
      expect(store.session.value).not.toBeNull();

      // 3. Clear all quiz data.
      expect(store.clearAllData()).toBe('ok');
      expect(store.prefs.value).toEqual(createDefaultQuizPrefs());
      expect(store.session.value).toBeNull();
      expect(store.wrongBook.value).toEqual(createDefaultQuizWrongBook());
      expect(store.history.value).toEqual(createDefaultQuizHistory());
      for (const key of Object.values(QUIZ_STORAGE_KEYS)) {
        expect(window.localStorage.getItem(key)).toBeNull();
      }
    });

    it('keeps in-memory active words and reports failed when clearing mastered in memory mode after QuotaExceededError', () => {
      const clock = makeClock('2026-12-14T08:00:00.000Z');
      const store = createQuizStorage({now: clock.now});

      // Persist one mastered word, then simulate full storage and add a new active word in memory mode.
      store.recordWrong(makeWrongSnapshot('mastered-old', {id: 1}));
      store.markMastered('mastered-old');
      const persistedBefore = window.localStorage.getItem(QUIZ_STORAGE_KEYS.wrongBook);
      expect(persistedBefore).not.toBeNull();

      const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      });
      try {
        store.recordWrong(makeWrongSnapshot('active-new', {id: 2}));
        expect(store.storageMode.value).toBe('memory');
        expect(store.storageReason.value).toBe('write-failed');
        expect(Object.keys(store.wrongBook.value.entries).sort()).toEqual([
          'active-new',
          'mastered-old',
        ]);

        // Must clear mastered-old in memory without losing active-new or falsely reporting 'ok'.
        expect(store.clearMasteredWrongWords()).toBe('failed');
        expect(Object.keys(store.wrongBook.value.entries)).toEqual(['active-new']);
        expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.wrongBook)).toBe(persistedBefore);
      } finally {
        setSpy.mockRestore();
      }

      // Explicit storage: null has no backing storage and reports ok.
      const memOnly = createQuizStorage({storage: null, now: clock.now});
      memOnly.recordWrong(makeWrongSnapshot('m1', {id: 1}));
      memOnly.markMastered('m1');
      memOnly.recordWrong(makeWrongSnapshot('a1', {id: 2}));
      expect(memOnly.clearMasteredWrongWords()).toBe('ok');
      expect(Object.keys(memOnly.wrongBook.value.entries)).toEqual(['a1']);
    });

    it('reports persisted=false from completeSession when writing history fails', () => {
      const store = createQuizStorage();
      const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      });

      const outcome = store.completeSession(makeCompleteInput('sess-write-fail'));
      expect(outcome).toEqual({recorded: true, persisted: false});
      expect(store.storageMode.value).toBe('memory');
      expect(store.storageReason.value).toBe('write-failed');
      setSpy.mockRestore();
    });

    it('defaults avoidMastered to true, persists false, and rejects non-boolean values', () => {
      // Missing field in legacy schema-1 payload defaults to true.
      expect(sanitizeQuizPrefs({mode: 'en-zh', diff: 1, roundSize: 10, decks: {}}).avoidMastered).toBe(
        true,
      );
      // Non-boolean values fall back to default (true).
      expect(sanitizeQuizPrefs({avoidMastered: 'false'}).avoidMastered).toBe(true);
      expect(sanitizeQuizPrefs({avoidMastered: 0}).avoidMastered).toBe(true);
      expect(sanitizeQuizPrefs({avoidMastered: null}).avoidMastered).toBe(true);
      expect(sanitizeQuizPrefs({avoidMastered: false}).avoidMastered).toBe(false);

      const store = createQuizStorage();
      expect(store.prefs.value.avoidMastered).toBe(true);
      store.updatePrefs({avoidMastered: false});
      expect(store.prefs.value.avoidMastered).toBe(false);

      // Runtime non-boolean patch is ignored, keeping current value.
      store.updatePrefs({avoidMastered: 'yes' as unknown as boolean});
      expect(store.prefs.value.avoidMastered).toBe(false);

      // Persists across reload.
      const reloaded = createQuizStorage();
      expect(reloaded.prefs.value.avoidMastered).toBe(false);
    });
  });

  describe('backup exportSnapshot and atomic importBackup', () => {
    it('replaces prefs, wrongBook, and history while clearing any saved session', () => {
      const clock = makeClock('2026-12-14T08:00:00.000Z');
      const source = createQuizStorage({storage: null, now: clock.now});
      source.updatePrefs({mode: 'listen-zh', diff: 4, roundSize: 30, avoidMastered: false});
      source.recordWrong(makeWrongSnapshot('exported-word', {id: 501}));
      source.markMastered('exported-word');
      source.completeSession(makeCompleteInput('sess-exported'));
      const snapshot = source.exportSnapshot();

      // Target store has different data plus an active session.
      const target = createQuizStorage({now: clock.now});
      target.updatePrefs({mode: 'zh-en', diff: 1, roundSize: 10});
      target.recordWrong(makeWrongSnapshot('old-word', {id: 1}));
      target.saveSession(makeSampleSession());
      expect(target.session.value).not.toBeNull();

      expect(target.importBackup(snapshot)).toBe('ok');
      expect(target.prefs.value).toEqual(snapshot.prefs);
      expect(target.wrongBook.value).toEqual(snapshot.wrongBook);
      expect(target.history.value).toEqual(snapshot.history);
      expect(target.session.value).toBeNull();
      expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.session)).toBeNull();

      // Reload from localStorage confirms all keys persisted cleanly.
      const reloaded = createQuizStorage({now: clock.now});
      expect(reloaded.prefs.value).toEqual(snapshot.prefs);
      expect(reloaded.wrongBook.value).toEqual(snapshot.wrongBook);
      expect(reloaded.history.value).toEqual(snapshot.history);
      expect(reloaded.session.value).toBeNull();
    });

    it('rolls back all keys atomically when writing the 2nd key throws', () => {
      const clock = makeClock('2026-12-14T08:00:00.000Z');
      const target = createQuizStorage({now: clock.now});
      target.updatePrefs({mode: 'zh-en', diff: 2, roundSize: 20});
      target.recordWrong(makeWrongSnapshot('keep-me', {id: 10}));
      target.completeSession(makeCompleteInput('sess-original'));
      target.saveSession(makeSampleSession());

      const beforeRaw = {
        prefs: window.localStorage.getItem(QUIZ_STORAGE_KEYS.prefs),
        session: window.localStorage.getItem(QUIZ_STORAGE_KEYS.session),
        wrongBook: window.localStorage.getItem(QUIZ_STORAGE_KEYS.wrongBook),
        history: window.localStorage.getItem(QUIZ_STORAGE_KEYS.history),
      };

      const incoming = createQuizStorage({storage: null, now: clock.now});
      incoming.updatePrefs({mode: 'mixed', diff: 5, roundSize: 30, avoidMastered: false});
      incoming.recordWrong(makeWrongSnapshot('incoming-word', {id: 99}));
      incoming.completeSession(makeCompleteInput('sess-incoming'));

      // Fail on the 2nd key write (history) after wrongBook has already been written.
      const originalSetItem = Storage.prototype.setItem;
      let writeCount = 0;
      const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        writeCount += 1;
        if (writeCount === 2) {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
        return originalSetItem.call(this, key, value);
      });

      expect(target.importBackup(incoming.exportSnapshot())).toBe('failed');
      setSpy.mockRestore();

      // Every single key in localStorage and reactive state must match pre-import values.
      expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.prefs)).toBe(beforeRaw.prefs);
      expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.session)).toBe(beforeRaw.session);
      expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.wrongBook)).toBe(beforeRaw.wrongBook);
      expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.history)).toBe(beforeRaw.history);
      expect(Object.keys(target.wrongBook.value.entries)).toEqual(['keep-me']);
      expect(target.prefs.value.mode).toBe('zh-en');
      expect(target.session.value).not.toBeNull();
    });

    it('refuses importBackup with readonly when a future-version key exists', () => {
      const clock = makeClock('2026-12-14T08:00:00.000Z');
      const store = createQuizStorage({now: clock.now});
      const futureRaw = JSON.stringify({
        schemaVersion: QUIZ_SCHEMA_VERSION + 1,
        updatedAt: '2028-01-01T00:00:00.000Z',
        data: {entries: {}},
      });
      window.localStorage.setItem(QUIZ_STORAGE_KEYS.wrongBook, futureRaw);

      const incoming = createQuizStorage({storage: null, now: clock.now}).exportSnapshot();
      expect(store.importBackup(incoming)).toBe('readonly');
      expect(store.storageMode.value).toBe('readonly');
      expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.wrongBook)).toBe(futureRaw);
    });

    it('returns partial and reloads reactive state when rollback setItem throws', () => {
      const clock = makeClock('2026-12-14T08:00:00.000Z');
      const target = createQuizStorage({now: clock.now});
      target.updatePrefs({mode: 'zh-en', diff: 2, roundSize: 20});
      target.recordWrong(makeWrongSnapshot('keep-me', {id: 10}));

      const incoming = createQuizStorage({storage: null, now: clock.now});
      incoming.updatePrefs({mode: 'mixed', diff: 5, roundSize: 30});
      incoming.recordWrong(makeWrongSnapshot('incoming-word', {id: 99}));

      // Key 1 (wrongBook) writes; Key 2 (history) throws; rollback of Key 1 ALSO throws.
      const originalSetItem = Storage.prototype.setItem;
      let calls = 0;
      const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        calls += 1;
        if (calls >= 2) {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
        return originalSetItem.call(this, key, value);
      });

      expect(target.importBackup(incoming.exportSnapshot())).toBe('partial');
      setSpy.mockRestore();

      // Reactive state was reloaded to honestly match what remains persisted (new wrongBook, old prefs).
      expect(Object.keys(target.wrongBook.value.entries)).toEqual(['incoming-word']);
      expect(target.prefs.value.mode).toBe('zh-en');
    });

    it('exports sanitized reactive state when in memory fallback mode instead of stale localStorage', () => {
      const clock = makeClock('2026-12-14T08:00:00.000Z');
      const store = createQuizStorage({now: clock.now});
      store.recordWrong(makeWrongSnapshot('persisted-old', {id: 1}));

      // Trigger write failure -> store enters memory mode; subsequent changes live only in memory.
      const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('Blocked', 'SecurityError');
      });
      store.recordWrong(makeWrongSnapshot('memory-only-word', {id: 2}));
      store.updatePrefs({mode: 'listen-zh', diff: 4});
      expect(store.storageMode.value).toBe('memory');
      setSpy.mockRestore();

      const snapshot = store.exportSnapshot();
      expect(Object.keys(snapshot.wrongBook.entries).sort()).toEqual([
        'memory-only-word',
        'persisted-old',
      ]);
      expect(snapshot.prefs.mode).toBe('listen-zh');
      expect(snapshot.prefs.diff).toBe(4);
    });
  });

  describe('exam word-list tag and per-(diff, tag) deck cursors', () => {
    it('sanitizes prefs tag and deck cursor keys (canonicalizing kaoyan -> ky and dropping oxford/unknown)', () => {
      const sampleCursor = {
        seed: '00000000000000000000000000000001',
        revision: 'q1.42',
        nextOffset: 10,
        candidateTotal: 1424,
        updatedAt: '2026-12-14T08:00:00.000Z',
      };
      const altCursor = {...sampleCursor, seed: '00000000000000000000000000000002', nextOffset: 20};

      // Legacy prefs without tag default tag to null and keep numeric diff deck keys.
      const legacy = sanitizeQuizPrefs({
        mode: 'en-zh',
        diff: 3,
        roundSize: 10,
        decks: {'3': sampleCursor},
      });
      expect(legacy.tag).toBeNull();
      expect(legacy.decks['3']).toEqual(sampleCursor);

      // kaoyan canonicalizes to ky for both tag and deck keys; oxford and unknown keys are dropped.
      const sanitized = sanitizeQuizPrefs({
        mode: 'en-zh',
        diff: 3,
        roundSize: 10,
        tag: 'Kaoyan',
        decks: {
          '3': sampleCursor,
          '3:cet4': altCursor,
          '3:kaoyan': altCursor,
          '3:oxford': altCursor,
          '3:unknown': altCursor,
          '6:cet4': altCursor,
          '3:': altCursor,
          bad: altCursor,
        },
      });
      expect(sanitized.tag).toBe('ky');
      expect(Object.keys(sanitized.decks).sort()).toEqual(['3', '3:cet4', '3:ky']);

      // Unknown or oxford tag value becomes null.
      expect(sanitizeQuizPrefs({tag: 'oxford'}).tag).toBeNull();
      expect(sanitizeQuizPrefs({tag: 'random-tag'}).tag).toBeNull();
      expect(sanitizeQuizPrefs({tag: ''}).tag).toBeNull();
    });

    it('isolates cursors per (diff, tag) key and preserves cursor map across concurrent tabs', () => {
      const clock = makeClock('2026-12-14T08:00:00.000Z');
      const tabA = createQuizStorage({now: clock.now});
      const tabB = createQuizStorage({now: clock.now});

      const cursorUntagged = {
        seed: '00000000000000000000000000000001',
        revision: 'q1.42',
        nextOffset: 10,
        candidateTotal: 3000,
        updatedAt: clock.now().toISOString(),
      };
      const cursorCet4 = {
        seed: '00000000000000000000000000000002',
        revision: 'q1.42',
        nextOffset: 20,
        candidateTotal: 1424,
        updatedAt: clock.now().toISOString(),
      };
      const cursorIelts = {
        seed: '00000000000000000000000000000003',
        revision: 'q1.42',
        nextOffset: 30,
        candidateTotal: 900,
        updatedAt: clock.now().toISOString(),
      };

      tabA.saveDeckCursor(3, cursorUntagged);
      tabA.saveDeckCursor(3, cursorCet4, 'cet4');
      // Tab B updates prefs.tag and writes an independent ielts cursor without wiping Tab A's cursors.
      tabB.updatePrefs({tag: 'ielts'});
      tabB.saveDeckCursor(3, cursorIelts, 'ielts');

      const reloaded = createQuizStorage({now: clock.now});
      expect(reloaded.prefs.value.tag).toBe('ielts');
      expect(reloaded.getDeckCursor(3)).toEqual(cursorUntagged);
      expect(reloaded.getDeckCursor(3, 'cet4')).toEqual(cursorCet4);
      expect(reloaded.getDeckCursor(3, 'ielts')).toEqual(cursorIelts);
    });
  });

  describe('shared storage cross-tab syncing', () => {
    it('follows storage events from creation before any quiz session engine exists', () => {
      resetSharedQuizStorage();
      const clock = makeClock('2026-12-14T08:00:00.000Z');
      const shared = useQuizStorage();
      const otherTab = createQuizStorage({now: clock.now});
      try {
        expect(shared.wrongBook.value.entries).toEqual({});
        expect(shared.session.value).toBeNull();

        otherTab.recordWrong(makeWrongSnapshot('harbor', {id: 1}));
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: QUIZ_STORAGE_KEYS.wrongBook,
            storageArea: window.localStorage,
          }),
        );
        expect(shared.wrongBook.value.entries['harbor']?.status).toBe('active');

        otherTab.saveSession(makeSampleSession({sessionId: 'other-tab-round'}));
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: QUIZ_STORAGE_KEYS.session,
            storageArea: window.localStorage,
          }),
        );
        expect(shared.session.value?.sessionId).toBe('other-tab-round');

        const removeSpy = vi.spyOn(window, 'removeEventListener');
        resetSharedQuizStorage();
        expect(removeSpy).toHaveBeenCalledWith('storage', expect.any(Function));
        removeSpy.mockRestore();
      } finally {
        resetSharedQuizStorage();
      }
    });

    it('preserves memory-only words, history, session, and degraded mode when another tab fires storage events, without overwriting the other tab later', () => {
      const clock = makeClock('2026-12-14T08:00:00.000Z');
      const tabA = createQuizStorage({syncAcrossTabs: true, now: clock.now});
      const tabB = createQuizStorage({now: clock.now});
      const origSetItem = Storage.prototype.setItem;
      const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        if (key === QUIZ_STORAGE_KEYS.wrongBook) {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
        return origSetItem.call(this, key, value);
      });

      try {
        // Tab A fails to persist a wrong-book write and enters memory mode with unsaved data.
        tabA.addToPractice(makeWrongSnapshot('serendipity', {id: 1}));
        tabA.saveSession(makeSampleSession({sessionId: 'mem-only-round'}));
        tabA.completeSession(makeCompleteInput('mem-only-hist'));
        expect(tabA.storageMode.value).toBe('memory');
        expect(tabA.storageReason.value).toBe('write-failed');

        // Tab B changes prefs and writes to localStorage, triggering a cross-tab storage event on Tab A.
        tabB.updatePrefs({roundSize: 30, mode: 'zh-en'});
        const rawPrefsFromB = window.localStorage.getItem(QUIZ_STORAGE_KEYS.prefs);
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: QUIZ_STORAGE_KEYS.prefs,
            storageArea: window.localStorage,
          }),
        );
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: QUIZ_STORAGE_KEYS.session,
            storageArea: window.localStorage,
          }),
        );

        // 1 & 2: Tab A keeps all memory-only data visible & exportable and remains in memory mode.
        expect(tabA.storageMode.value).toBe('memory');
        expect(tabA.storageReason.value).toBe('write-failed');
        expect(tabA.wrongBook.value.entries['serendipity']).toBeDefined();
        expect(tabA.session.value?.sessionId).toBe('mem-only-round');
        expect(tabA.history.value.aggregates.totalSessions).toBe(1);
        const exported = tabA.exportSnapshot();
        expect(exported.wrongBook.entries['serendipity']).toBeDefined();
        expect(exported.history.aggregates.totalSessions).toBe(1);

        // 3: Later changes in Tab A stay in memory and never overwrite Tab B's newer localStorage prefs.
        tabA.updatePrefs({roundSize: 10, mode: 'en-zh'});
        expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.prefs)).toBe(rawPrefsFromB);

        // 4: Clearing session in memory mode clears only in-memory state, never deleting localStorage's session.
        tabB.saveSession(makeSampleSession({sessionId: 'tab-b-persisted'}));
        const rawSessionFromB = window.localStorage.getItem(QUIZ_STORAGE_KEYS.session);
        expect(tabA.clearSession()).toBe('failed');
        expect(tabA.session.value).toBeNull();
        expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.session)).toBe(rawSessionFromB);
      } finally {
        setSpy.mockRestore();
        tabA.dispose();
        tabB.dispose();
      }
    });

    it('clears only visible in-memory history on clearHistory in memory and readonly modes without deleting unseen data or overwriting another tab', () => {
      const clock = makeClock('2026-12-16T10:00:00.000Z');

      // Part 1: Memory mode — Tab A degrades to memory mode with unsaved data while Tab B writes newer history.
      const tabA = createQuizStorage({syncAcrossTabs: true, now: clock.now});
      const tabB = createQuizStorage({syncAcrossTabs: true, now: clock.now});
      const origSetItem = Storage.prototype.setItem;
      let failA = true;
      const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        if (failA && key === QUIZ_STORAGE_KEYS.wrongBook) {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
        return origSetItem.call(this, key, value);
      });
      try {
        tabA.addToPractice(makeWrongSnapshot('memory-only', {id: 1}));
        tabA.completeSession(makeCompleteInput('tab-a-mem-round'));
        expect(tabA.storageMode.value).toBe('memory');
        expect(tabA.history.value.aggregates.totalSessions).toBe(1);

        // Storage frees up and Tab B records a newer round that Tab A never displays.
        failA = false;
        tabB.completeSession(makeCompleteInput('tab-b-stored-round'));
        const rawHistoryFromB = window.localStorage.getItem(QUIZ_STORAGE_KEYS.history);
        expect(rawHistoryFromB).toContain('tab-b-stored-round');

        // Clear history in Tab A clears only Tab A's visible in-memory history;
        // Tab B's stored history, Tab A's memory-only word, and memory mode all stay intact.
        expect(tabA.clearHistory()).toBe('failed');
        expect(tabA.history.value.aggregates.totalSessions).toBe(0);
        expect(tabA.wrongBook.value.entries['memory-only']).toBeDefined();
        expect(tabA.storageMode.value).toBe('memory');
        expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.history)).toBe(rawHistoryFromB);
      } finally {
        setSpy.mockRestore();
        tabA.dispose();
        tabB.dispose();
      }

      // Part 2: Readonly mode where ode-quiz-history is the ONLY future-version key.
      window.localStorage.clear();
      const futureHistoryRaw = JSON.stringify({
        schemaVersion: QUIZ_SCHEMA_VERSION + 1,
        updatedAt: '2027-01-01T00:00:00.000Z',
        data: createDefaultQuizHistory(),
      });
      window.localStorage.setItem(QUIZ_STORAGE_KEYS.history, futureHistoryRaw);

      const roTabA = createQuizStorage({syncAcrossTabs: true, now: clock.now});
      const roTabB = createQuizStorage({syncAcrossTabs: true, now: clock.now});
      try {
        expect(roTabA.storageMode.value).toBe('readonly');
        // Tab A makes a memory-only wrong-book addition while readonly.
        roTabA.addToPractice(makeWrongSnapshot('ro-local-word', {id: 2}));

        // Another tab updates v1 prefs (deck cursor) and wrongBook in localStorage directly.
        const cursorFromB: DeckCursor = {
          seed: '11223344556677889900aabbccddeeff',
          revision: 'q1.50',
          nextOffset: 20,
          candidateTotal: 100,
          updatedAt: clock.now().toISOString(),
        };
        window.localStorage.setItem(
          QUIZ_STORAGE_KEYS.prefs,
          JSON.stringify({
            schemaVersion: QUIZ_SCHEMA_VERSION,
            updatedAt: clock.now().toISOString(),
            data: {...createDefaultQuizPrefs(), decks: {'3': cursorFromB}},
          }),
        );
        const prefsBeforeClear = window.localStorage.getItem(QUIZ_STORAGE_KEYS.prefs);

        // Clear history in readonly Tab A must NOT delete the future-version history key,
        // must NOT switch to persistent with stale prefs/wrongBook, and must keep ro-local-word.
        expect(roTabA.clearHistory()).toBe('failed');
        expect(roTabA.storageMode.value).toBe('readonly');
        expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.history)).toBe(futureHistoryRaw);
        expect(roTabA.wrongBook.value.entries['ro-local-word']).toBeDefined();

        // Subsequent deck cursor writes in Tab A still stay in memory and never overwrite Tab B's cursor.
        roTabA.saveDeckCursor(3, {
          seed: 'ffeeddccbbaa99887766554433221100',
          revision: 'q1.1',
          nextOffset: 5,
          candidateTotal: 100,
          updatedAt: clock.now().toISOString(),
        });
        expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.prefs)).toBe(prefsBeforeClear);
      } finally {
        roTabA.dispose();
        roTabB.dispose();
      }

      // Part 3: Persistent tab encounters a future-version history written after load -> refuses to delete it.
      window.localStorage.clear();
      const persistentTab = createQuizStorage({now: clock.now});
      try {
        expect(persistentTab.storageMode.value).toBe('persistent');
        window.localStorage.setItem(QUIZ_STORAGE_KEYS.history, futureHistoryRaw);
        expect(persistentTab.clearHistory()).toBe('failed');
        expect(persistentTab.storageMode.value).toBe('readonly');
        expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.history)).toBe(futureHistoryRaw);
      } finally {
        persistentTab.dispose();
      }
    });
  });

  describe('manual practice queue and paused entries', () => {
    it('adds manual words with zero misses and no miss dates, deletes unanswered entries on remove, and pauses answered entries preserving all records', () => {
      const clock = makeClock('2026-12-14T08:00:00.000Z');
      const store = createQuizStorage({now: clock.now});

      // 1. Adding a new word manually records 0 misses and no miss dates.
      store.addToPractice(makeWrongSnapshot('serendipity', {id: 10}));
      const added = store.wrongBook.value.entries['serendipity']!;
      expect(added.wrongCount).toBe(0);
      expect(added.correctStreak).toBe(0);
      expect(added.status).toBe('active');
      expect(added.paused).toBeUndefined();
      expect(added.firstWrongAt).toBeUndefined();
      expect(added.lastWrongAt).toBeUndefined();
      expect(getWrongBookEntryState(added)).toBe('active');
      expect(isWrongBookEntryActive(added)).toBe(true);
      expect(hasWrongBookQuizRecord(added)).toBe(false);

      // Removing a never-answered entry deletes it completely.
      store.removeFromPractice('serendipity');
      expect(store.wrongBook.value.entries['serendipity']).toBeUndefined();

      // 2. Manual word answered right once has real progress (streak=1) -> removing pauses it, putting back keeps streak=1.
      store.addToPractice(makeWrongSnapshot('harbor', {id: 11}));
      clock.advanceMs(60_000);
      store.recordCorrect('harbor');
      expect(store.wrongBook.value.entries['harbor']?.correctStreak).toBe(1);
      expect(store.wrongBook.value.entries['harbor']?.wrongCount).toBe(0);

      clock.advanceMs(60_000);
      store.removeFromPractice('harbor');
      const pausedManual = store.wrongBook.value.entries['harbor']!;
      expect(pausedManual.status).toBe('active');
      expect(pausedManual.paused).toBe(true);
      expect(pausedManual.wrongCount).toBe(0);
      expect(pausedManual.correctStreak).toBe(1);
      expect(pausedManual.firstWrongAt).toBeUndefined();
      expect(getWrongBookEntryState(pausedManual)).toBe('paused');
      expect(isWrongBookEntryActive(pausedManual)).toBe(false);

      clock.advanceMs(60_000);
      store.addToPractice(makeWrongSnapshot('harbor', {id: 11}));
      const resumedManual = store.wrongBook.value.entries['harbor']!;
      expect(resumedManual.paused).toBeUndefined();
      expect(resumedManual.correctStreak).toBe(1);
      expect(resumedManual.wrongCount).toBe(0);

      // Second correct answer masters the manually added word.
      clock.advanceMs(60_000);
      store.recordCorrect('harbor');
      expect(store.wrongBook.value.entries['harbor']?.status).toBe('mastered');
      expect(store.wrongBook.value.entries['harbor']?.wrongCount).toBe(0);

      // 3. First real miss on a manually added word sets wrongCount=1 and both miss dates.
      store.addToPractice(makeWrongSnapshot('meadow', {id: 12}));
      clock.advanceMs(60_000);
      const firstMissTs = clock.now().toISOString();
      store.recordWrong(makeWrongSnapshot('meadow', {id: 12}));
      const missed = store.wrongBook.value.entries['meadow']!;
      expect(missed.wrongCount).toBe(1);
      expect(missed.firstWrongAt).toBe(firstMissTs);
      expect(missed.lastWrongAt).toBe(firstMissTs);

      // Answer once right (streak=1), then removeFromPractice -> paused with misses, dates, and streak intact.
      clock.advanceMs(60_000);
      store.recordCorrect('meadow');
      clock.advanceMs(60_000);
      store.removeFromPractice('meadow');
      const pausedMissed = store.wrongBook.value.entries['meadow']!;
      expect(pausedMissed.paused).toBe(true);
      expect(pausedMissed.wrongCount).toBe(1);
      expect(pausedMissed.correctStreak).toBe(1);
      expect(pausedMissed.firstWrongAt).toBe(firstMissTs);
      expect(pausedMissed.lastWrongAt).toBe(firstMissTs);

      // Clear mastered leaves paused entries untouched and removes mastered entries.
      expect(store.clearMasteredWrongWords()).toBe('ok');
      expect(store.wrongBook.value.entries['harbor']).toBeUndefined();
      expect(store.wrongBook.value.entries['meadow']?.paused).toBe(true);

      // Putting back via restoreActive preserves streak and miss dates.
      clock.advanceMs(60_000);
      store.restoreActive('meadow');
      expect(store.wrongBook.value.entries['meadow']?.paused).toBeUndefined();
      expect(store.wrongBook.value.entries['meadow']?.correctStreak).toBe(1);
      expect(store.wrongBook.value.entries['meadow']?.firstWrongAt).toBe(firstMissTs);

      // Pause again, then miss in a quiz -> puts back into active practice and bumps wrongCount.
      clock.advanceMs(60_000);
      store.removeFromPractice('meadow');
      clock.advanceMs(60_000);
      const secondMissTs = clock.now().toISOString();
      store.recordWrong(makeWrongSnapshot('meadow', {id: 12}));
      const reMissed = store.wrongBook.value.entries['meadow']!;
      expect(reMissed.paused).toBeUndefined();
      expect(reMissed.wrongCount).toBe(2);
      expect(reMissed.correctStreak).toBe(0);
      expect(reMissed.firstWrongAt).toBe(firstMissTs);
      expect(reMissed.lastWrongAt).toBe(secondMissTs);

      // Works identically in memory mode (storage: null) and reloads cleanly from localStorage.
      const reloaded = createQuizStorage({now: clock.now});
      expect(reloaded.wrongBook.value.entries['meadow']).toEqual(reMissed);
      const memStore = createQuizStorage({storage: null, now: clock.now});
      memStore.addToPractice(makeWrongSnapshot('ephemeral', {id: 13}));
      expect(memStore.wrongBook.value.entries['ephemeral']?.wrongCount).toBe(0);
      memStore.removeFromPractice('ephemeral');
      expect(memStore.wrongBook.value.entries['ephemeral']).toBeUndefined();
    });

    it('rejects invalid wrong-book field mixtures during sanitization and evicts mastered before paused before active at 500 entries', () => {
      const ts = '2026-12-14T08:00:00.000Z';
      const base = {
        id: 1,
        datasetVersion: 42,
        diff: 3,
        senses: [{pos: 'n', zh: '词义'}],
        lastSeenAt: ts,
        updatedAt: ts,
      };
      const cleaned = sanitizeQuizWrongBook({
        entries: {
          validManual: {...base, word: 'validManual', wrongCount: 0, correctStreak: 0, status: 'active'},
          validPausedMissed: {
            ...base,
            word: 'validPausedMissed',
            wrongCount: 2,
            correctStreak: 1,
            status: 'active',
            paused: true,
            firstWrongAt: ts,
            lastWrongAt: ts,
          },
          validPausedStreak: {
            ...base,
            word: 'validPausedStreak',
            wrongCount: 0,
            correctStreak: 1,
            status: 'active',
            paused: true,
          },
          badZeroWithDate: {
            ...base,
            word: 'badZeroWithDate',
            wrongCount: 0,
            correctStreak: 0,
            status: 'active',
            firstWrongAt: ts,
            lastWrongAt: ts,
          },
          badMissedNoDate: {
            ...base,
            word: 'badMissedNoDate',
            wrongCount: 1,
            correctStreak: 0,
            status: 'active',
          },
          badPausedMastered: {
            ...base,
            word: 'badPausedMastered',
            wrongCount: 1,
            correctStreak: 2,
            status: 'mastered',
            paused: true,
            firstWrongAt: ts,
            lastWrongAt: ts,
          },
          badPausedUnanswered: {
            ...base,
            word: 'badPausedUnanswered',
            wrongCount: 0,
            correctStreak: 0,
            status: 'active',
            paused: true,
          },
          badPausedType: {
            ...base,
            word: 'badPausedType',
            wrongCount: 1,
            correctStreak: 0,
            status: 'active',
            paused: 'yes',
            firstWrongAt: ts,
            lastWrongAt: ts,
          },
        },
      });
      expect(Object.keys(cleaned.entries).sort()).toEqual([
        'validManual',
        'validPausedMissed',
        'validPausedStreak',
      ]);

      // 500-entry eviction order: mastered -> paused -> active.
      const clock = makeClock('2026-01-01T00:00:00.000Z');
      const store = createQuizStorage({storage: null, now: clock.now});
      store.recordWrong(makeWrongSnapshot('oldest-active', {id: 1}));
      clock.advanceMs(1000);
      store.recordWrong(makeWrongSnapshot('oldest-paused', {id: 2}));
      store.removeFromPractice('oldest-paused');
      clock.advanceMs(1000);
      store.recordWrong(makeWrongSnapshot('oldest-mastered', {id: 3}));
      store.markMastered('oldest-mastered');
      for (let i = 4; i <= MAX_WRONGBOOK_ENTRIES; i += 1) {
        clock.advanceMs(1000);
        store.addToPractice(makeWrongSnapshot(`manual-${i}`, {id: i}));
      }
      expect(Object.keys(store.wrongBook.value.entries)).toHaveLength(MAX_WRONGBOOK_ENTRIES);

      // 501st entry evicts oldest-mastered first.
      clock.advanceMs(1000);
      store.addToPractice(makeWrongSnapshot('manual-501', {id: 501}));
      expect(store.wrongBook.value.entries['oldest-mastered']).toBeUndefined();
      expect(store.wrongBook.value.entries['oldest-paused']).toBeDefined();
      expect(store.wrongBook.value.entries['oldest-active']).toBeDefined();

      // 502nd entry evicts oldest-paused before oldest-active.
      clock.advanceMs(1000);
      store.addToPractice(makeWrongSnapshot('manual-502', {id: 502}));
      expect(store.wrongBook.value.entries['oldest-paused']).toBeUndefined();
      expect(store.wrongBook.value.entries['oldest-active']).toBeDefined();
    });

    it('never deletes a word answered right in a quiz when Practice is toggled off, while still deleting words only mastered by hand', () => {
      const clock = makeClock('2026-12-15T08:00:00.000Z');
      const store = createQuizStorage({now: clock.now});

      // 1. Manually added word answered right twice -> mastered -> card Practice on (streak 0) -> card Practice off -> paused, NOT deleted.
      store.addToPractice(makeWrongSnapshot('serendipity', {id: 21}));
      clock.advanceMs(60_000);
      store.recordCorrect('serendipity');
      clock.advanceMs(60_000);
      store.recordCorrect('serendipity');
      expect(store.wrongBook.value.entries['serendipity']?.status).toBe('mastered');
      expect(store.wrongBook.value.entries['serendipity']?.answered).toBe(true);

      clock.advanceMs(60_000);
      store.addToPractice(makeWrongSnapshot('serendipity', {id: 21}));
      const requeued = store.wrongBook.value.entries['serendipity']!;
      expect(requeued.status).toBe('active');
      expect(requeued.correctStreak).toBe(0);
      expect(requeued.answered).toBe(true);
      expect(hasWrongBookQuizRecord(requeued)).toBe(true);

      clock.advanceMs(60_000);
      store.removeFromPractice('serendipity');
      const pausedZeroStreak = store.wrongBook.value.entries['serendipity']!;
      expect(pausedZeroStreak).toBeDefined();
      expect(pausedZeroStreak.status).toBe('active');
      expect(pausedZeroStreak.paused).toBe(true);
      expect(pausedZeroStreak.wrongCount).toBe(0);
      expect(pausedZeroStreak.correctStreak).toBe(0);
      expect(pausedZeroStreak.answered).toBe(true);

      // Reloading from localStorage preserves the paused answered entry cleanly.
      const reloaded = createQuizStorage({now: clock.now});
      expect(reloaded.wrongBook.value.entries['serendipity']).toEqual(pausedZeroStreak);

      // 2. Marking an unanswered word as mastered by hand is NOT a quiz answer -> card on then off deletes it.
      store.addToPractice(makeWrongSnapshot('manualOnly', {id: 22}));
      clock.advanceMs(60_000);
      store.markMastered('manualOnly');
      expect(store.wrongBook.value.entries['manualOnly']?.status).toBe('mastered');
      expect(store.wrongBook.value.entries['manualOnly']?.answered).toBe(false);
      expect(hasWrongBookQuizRecord(store.wrongBook.value.entries['manualOnly']!)).toBe(false);

      clock.advanceMs(60_000);
      store.addToPractice(makeWrongSnapshot('manualOnly', {id: 22}));
      expect(store.wrongBook.value.entries['manualOnly']?.status).toBe('active');
      expect(store.wrongBook.value.entries['manualOnly']?.answered).toBeUndefined();

      clock.advanceMs(60_000);
      store.removeFromPractice('manualOnly');
      expect(store.wrongBook.value.entries['manualOnly']).toBeUndefined();

      // 3. One real right answer before manual markMastered still counts as answered -> pauses on card toggle off.
      store.addToPractice(makeWrongSnapshot('oneRight', {id: 23}));
      clock.advanceMs(60_000);
      store.recordCorrect('oneRight');
      clock.advanceMs(60_000);
      store.markMastered('oneRight');
      expect(store.wrongBook.value.entries['oneRight']?.answered).toBe(true);
      clock.advanceMs(60_000);
      store.addToPractice(makeWrongSnapshot('oneRight', {id: 23}));
      clock.advanceMs(60_000);
      store.removeFromPractice('oneRight');
      expect(store.wrongBook.value.entries['oneRight']?.paused).toBe(true);
      expect(store.wrongBook.value.entries['oneRight']?.answered).toBe(true);

      // 4. Manually mastered word later answered right in a review round (e.g. marked mastered while already in a running review round) becomes answered.
      store.addToPractice(makeWrongSnapshot('laterAnswered', {id: 24}));
      store.markMastered('laterAnswered');
      expect(store.wrongBook.value.entries['laterAnswered']?.answered).toBe(false);
      store.recordCorrect('laterAnswered');
      expect(store.wrongBook.value.entries['laterAnswered']?.answered).toBe(true);
      store.addToPractice(makeWrongSnapshot('laterAnswered', {id: 24}));
      store.removeFromPractice('laterAnswered');
      expect(store.wrongBook.value.entries['laterAnswered']?.paused).toBe(true);

      // 5. Pre-existing 0-miss mastered entry without `answered` field is treated safely as answered on restore.
      const ts = clock.now().toISOString();
      const legacyBook = sanitizeQuizWrongBook({
        entries: {
          legacyMastered: {
            word: 'legacyMastered',
            id: 25,
            datasetVersion: 42,
            diff: 3,
            senses: [{pos: 'n', zh: '词义'}],
            wrongCount: 0,
            correctStreak: 2,
            status: 'mastered',
            lastSeenAt: ts,
            updatedAt: ts,
          },
        },
      });
      const legacyRestored = addWrongBookPracticeWord(
        legacyBook,
        makeWrongSnapshot('legacyMastered', {id: 25}),
        clock.now,
      );
      expect(legacyRestored.entries['legacyMastered']?.status).toBe('active');
      expect(legacyRestored.entries['legacyMastered']?.correctStreak).toBe(0);
      expect(legacyRestored.entries['legacyMastered']?.answered).toBe(true);
      const legacyPaused = removeWrongBookPracticeWord(
        legacyRestored,
        'legacyMastered',
        clock.now,
      );
      expect(legacyPaused.entries['legacyMastered']?.paused).toBe(true);

      // 6. Sanitizer accepts valid `answered` combinations and drops contradictory ones.
      const base = {
        id: 30,
        datasetVersion: 42,
        diff: 3,
        senses: [{pos: 'n', zh: '词义'}],
        lastSeenAt: ts,
        updatedAt: ts,
      };
      const sanitized = sanitizeQuizWrongBook({
        entries: {
          validPausedAnswered: {
            ...base,
            word: 'validPausedAnswered',
            wrongCount: 0,
            correctStreak: 0,
            status: 'active',
            paused: true,
            answered: true,
          },
          validManualMastered: {
            ...base,
            word: 'validManualMastered',
            wrongCount: 0,
            correctStreak: 2,
            status: 'mastered',
            answered: false,
          },
          overThresholdMastered: {
            ...base,
            word: 'overThresholdMastered',
            wrongCount: 0,
            correctStreak: 3,
            status: 'mastered',
            answered: false,
          },
          overThresholdActive: {
            ...base,
            word: 'overThresholdActive',
            wrongCount: 0,
            correctStreak: 3,
            status: 'active',
            answered: false,
          },
          badAnsweredType: {
            ...base,
            word: 'badAnsweredType',
            wrongCount: 0,
            correctStreak: 0,
            status: 'active',
            answered: 1,
          },
          badMissedNotAnswered: {
            ...base,
            word: 'badMissedNotAnswered',
            wrongCount: 1,
            correctStreak: 0,
            status: 'active',
            answered: false,
            firstWrongAt: ts,
            lastWrongAt: ts,
          },
          badStreakNotAnswered: {
            ...base,
            word: 'badStreakNotAnswered',
            wrongCount: 0,
            correctStreak: 1,
            status: 'active',
            answered: false,
          },
          badPausedNotAnswered: {
            ...base,
            word: 'badPausedNotAnswered',
            wrongCount: 0,
            correctStreak: 0,
            status: 'active',
            paused: true,
            answered: false,
          },
        },
      });
      expect(Object.keys(sanitized.entries).sort()).toEqual([
        'overThresholdActive',
        'overThresholdMastered',
        'validManualMastered',
        'validPausedAnswered',
      ]);
      expect(sanitized.entries['validPausedAnswered']?.paused).toBe(true);
      expect(sanitized.entries['validPausedAnswered']?.answered).toBe(true);
      expect(sanitized.entries['validManualMastered']?.answered).toBe(false);
      // Streaks above the mastery threshold can only come from real answers -> normalized to answered: true, never dropped.
      expect(
        hasWrongBookQuizRecord({wrongCount: 0, correctStreak: 3, answered: false}),
      ).toBe(true);
      expect(sanitized.entries['overThresholdMastered']?.answered).toBe(true);
      expect(sanitized.entries['overThresholdActive']?.answered).toBe(true);
      const restoredOver = addWrongBookPracticeWord(
        sanitized,
        makeWrongSnapshot('overThresholdMastered', {id: 30}),
        clock.now,
      );
      const toggledOffOver = removeWrongBookPracticeWord(
        restoredOver,
        'overThresholdMastered',
        clock.now,
      );
      expect(toggledOffOver.entries['overThresholdMastered']?.paused).toBe(true);
      expect(toggledOffOver.entries['overThresholdMastered']?.answered).toBe(true);
    });
  });
});
