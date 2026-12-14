/**
 * @fileoverview Unit tests for quiz local persistence (`quiz_storage.ts`):
 * round-trip envelopes, whitelist sanitization, future-schema read-only mode,
 * SecurityError memory fallback, QuotaExceededError trimming, wrong-book
 * lifecycle & 500-cap eviction, history settlement caps/dedup, and tiered clearing.
 */

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {
  DeckCursor,
  QuizOption,
  QuizSessionData,
  QuizSessionQuestion,
  QuizStorageEnvelope,
} from '../quiz_types';
import {
  createDefaultQuizHistory,
  createDefaultQuizPrefs,
  createDefaultQuizWrongBook,
  createQuizStorage,
  formatLocalIsoDate,
  MAX_DAILY_TREND_DAYS,
  MAX_RECENT_SESSIONS,
  MAX_WRONGBOOK_ENTRIES,
  MAX_WRONGBOOK_SENSES,
  QUIZ_SCHEMA_VERSION,
  QUIZ_STORAGE_KEYS,
  QUOTA_TRIM_RECENT_SESSIONS,
  sanitizeQuizHistory,
  sanitizeQuizPrefs,
  sanitizeQuizSession,
  sanitizeQuizWrongBook,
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
      expect(store.completeSession(makeCompleteInput('round-1'))).toBe(true);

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
      expect(Object.keys(prefs.decks)).toEqual(['3']);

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
      const hist = sanitizeQuizHistory({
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
      });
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
        decks: {},
      });

      // Writes & clears must not touch localStorage in readonly mode.
      store.updatePrefs({mode: 'mixed'});
      store.recordWrong(makeWrongSnapshot('harbor'));
      store.completeSession(makeCompleteInput('sess-ro'));
      store.clearHistory();
      store.clearAllData();

      expect(setSpy).not.toHaveBeenCalled();
      expect(removeSpy).not.toHaveBeenCalled();
      expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.prefs)).toBe(futureRaw);
      expect(store.storageMode.value).toBe('readonly');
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
      store2.updatePrefs({roundSize: 30});
      expect(store2.storageMode.value).toBe('memory');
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
      expect(store.wrongBook.value.entries.orchard?.word).toBe('orchard');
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

      // Duplicate sessionId settlement is ignored.
      const firstInput = makeCompleteInput('sess-dup');
      expect(store.completeSession(firstInput)).toBe(true);
      expect(store.completeSession(firstInput)).toBe(false);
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
        expect(store.completeSession(makeCompleteInput(`sess-${day}`))).toBe(true);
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
      store.clearMasteredWrongWords();
      expect(Object.keys(store.wrongBook.value.entries)).toEqual(['active-word']);
      expect(store.history.value.aggregates.totalSessions).toBe(1);
      expect(store.prefs.value.mode).toBe('zh-en');

      // 2. Clear history only.
      store.clearHistory();
      expect(store.history.value).toEqual(createDefaultQuizHistory());
      expect(window.localStorage.getItem(QUIZ_STORAGE_KEYS.history)).toBeNull();
      expect(Object.keys(store.wrongBook.value.entries)).toEqual(['active-word']);
      expect(store.prefs.value.mode).toBe('zh-en');
      expect(store.session.value).not.toBeNull();

      // 3. Clear all quiz data.
      store.clearAllData();
      expect(store.prefs.value).toEqual(createDefaultQuizPrefs());
      expect(store.session.value).toBeNull();
      expect(store.wrongBook.value).toEqual(createDefaultQuizWrongBook());
      expect(store.history.value).toEqual(createDefaultQuizHistory());
      for (const key of Object.values(QUIZ_STORAGE_KEYS)) {
        expect(window.localStorage.getItem(key)).toBeNull();
      }
    });
  });
});
