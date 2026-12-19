/**
 * @fileoverview Component tests for QuizSummary, QuizWrongBook, and
 * QuizHistoryPanel: random/retry/0-question summaries, wrong-book filters,
 * sorts, mastery/restore/delete + focus management, practice word selection
 * priority, history totals/buckets/plain-SVG trend + accessible table,
 * two-step clear confirmations and all clear-result messages (`ok`, `partial`,
 * `failed`), empty states, word links, and strict CSP (no inline styles).
 */

import {mount} from '@vue/test-utils';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {nextTick} from 'vue';
import randomFixture from '../../../../api/examples/quiz-random.json';
import {initLocalePreference, LOCALE_STORAGE_KEY, setLocale} from '../../composables/i18n';
import {buildQuizBackupEnvelope, QUIZ_BACKUP_MAX_BYTES} from '../../composables/quiz_backup';
import {formatLocalDateTime, selectPracticeWords} from '../../composables/quiz_format';
import {
  createQuizStorage,
  MASTERED_STREAK_THRESHOLD,
  sanitizeQuizHistory,
  type QuizImportResult,
} from '../../composables/quiz_storage';
import type {
  QuizClearResult,
  QuizEnvelope,
  QuizHistoryData,
  QuizRandomData,
  QuizSessionQuestion,
  QuizSessionSummary,
  QuizWrongBookData,
  WrongBookEntry,
} from '../../quiz_types';
import QuizHistoryPanel from './QuizHistoryPanel.vue';
import QuizSummary from './QuizSummary.vue';
import QuizWrongBook from './QuizWrongBook.vue';

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function makeFixtureQuestions(): QuizSessionQuestion[] {
  const f = cloneJson(randomFixture as unknown as QuizEnvelope<QuizRandomData>);
  return f.data.questions.map((q, idx) => ({
    ...q,
    kind: idx % 2 === 0 ? 'en-zh' : 'zh-en',
  }));
}

function makeWrongEntry(overrides: Partial<WrongBookEntry> & {word: string}): WrongBookEntry {
  const {word, ...rest} = overrides;
  return {
    word,
    id: 100,
    datasetVersion: 42,
    diff: 3,
    cefr: 'B1',
    ipa: {uk: '/ˈhɑːbə/', us: '/ˈhɑːrbər/'},
    senses: [
      {pos: 'n', zh: '港口；港湾', en: 'a sheltered port'},
      {pos: 'v', zh: '庇护；怀有', en: 'give shelter to'},
      {pos: 'n', zh: '避难所', en: 'a place of refuge'},
      {pos: 'v', zh: '第四义项（应被截断）', en: 'fourth sense should not render'},
    ],
    wrongCount: 2,
    correctStreak: 0,
    status: 'active',
    firstWrongAt: '2026-12-01T10:00:00.000Z',
    lastWrongAt: '2026-12-10T10:00:00.000Z',
    lastSeenAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-10T10:00:00.000Z',
    ...rest,
  };
}

function makeFixtureHistory(): QuizHistoryData {
  return {
    aggregates: {
      totalSessions: 12,
      totalAnswered: 1200,
      totalCorrect: 960,
      byDiff: {
        1: {answered: 200, correct: 190},
        2: {answered: 250, correct: 215},
        3: {answered: 300, correct: 240},
        4: {answered: 250, correct: 195},
        5: {answered: 200, correct: 120},
      },
      byKind: {
        'en-zh': {answered: 700, correct: 595},
        'zh-en': {answered: 500, correct: 365},
        'listen-zh': {answered: 0, correct: 0},
      },
    },
    dailyTrend: [
      {date: '2026-12-12', sessions: 2, answered: 20, correct: 16},
      {date: '2026-12-13', sessions: 1, answered: 10, correct: 9},
      {date: '2026-12-14', sessions: 3, answered: 30, correct: 24},
    ],
    recentSessions: [
      {
        sessionId: 'sess-review-1',
        source: 'review',
        mode: 'mixed',
        diff: 0,
        total: 5,
        correct: 4,
        durationMs: 75_000,
        completedAt: '2026-12-14T14:30:00.000Z',
        wrongWords: ['harbor'],
      },
      {
        sessionId: 'sess-random-1',
        source: 'random',
        mode: 'en-zh',
        diff: 3,
        total: 10,
        correct: 8,
        durationMs: 42_000,
        completedAt: '2026-12-13T09:15:00.000Z',
        wrongWords: ['harbor', 'reluctant'],
      },
    ],
  };
}

function makeEmptyHistory(): QuizHistoryData {
  return {
    aggregates: {
      totalSessions: 0,
      totalAnswered: 0,
      totalCorrect: 0,
      byDiff: {
        1: {answered: 0, correct: 0},
        2: {answered: 0, correct: 0},
        3: {answered: 0, correct: 0},
        4: {answered: 0, correct: 0},
        5: {answered: 0, correct: 0},
      },
      byKind: {
        'en-zh': {answered: 0, correct: 0},
        'zh-en': {answered: 0, correct: 0},
        'listen-zh': {answered: 0, correct: 0},
      },
    },
    dailyTrend: [],
    recentSessions: [],
  };
}

describe('F7 Quiz panels', () => {
  beforeEach(() => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    Object.defineProperty(navigator, 'languages', {configurable: true, value: ['zh-CN']});
    Object.defineProperty(navigator, 'language', {configurable: true, value: 'zh-CN'});
    initLocalePreference();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    initLocalePreference();
  });

  describe('QuizSummary.vue', () => {
    it('renders score, accuracy, duration, notice, missed words with tested meanings and word links, and all actions for a random round', async () => {
      const questions = makeFixtureQuestions();
      const summary: QuizSessionSummary = {
        sessionId: 'sum-1',
        source: 'random',
        mode: 'en-zh',
        diff: 3,
        total: 10,
        correct: 8,
        durationMs: 95_000,
        completedAt: '2026-12-14T10:00:00.000Z',
        wrongWords: ['harbor'],
      };

      const wrapper = mount(QuizSummary, {
        props: {
          summary,
          wrongQuestions: [questions[0]!],
          noticeText: '当前难度词库已全部抽完，下一轮将重新洗牌。',
          canRetryWrong: true,
          hasActiveWrongWords: true,
        },
      });

      expect(wrapper.find('.quiz-summary-title').text()).toBe('本轮完成');
      expect(wrapper.find('.quiz-summary-retry-notice').exists()).toBe(false);
      expect(wrapper.find('.quiz-summary-notice').text()).toContain('下一轮将重新洗牌');
      expect(wrapper.find('.quiz-summary-score').text()).toBe('8 / 10');
      expect(wrapper.find('.quiz-summary-accuracy').text()).toBe('80%');
      expect(wrapper.find('.quiz-summary-duration').text()).toBe('1 分 35 秒');

      const wrongItems = wrapper.findAll('.quiz-summary-wrong-item');
      expect(wrongItems).toHaveLength(1);
      expect(wrongItems[0]!.find('.quiz-summary-wrong-word').text()).toBe('harbor');
      expect(wrongItems[0]!.find('.quiz-option-pos').text()).toBe('n');
      expect(wrongItems[0]!.find('.quiz-summary-wrong-meaning').text()).toBe('港口；港湾');

      // Word link: modified click falls through, plain primary click emits open-word.
      const link = wrongItems[0]!.find('.quiz-summary-word-link');
      expect(link.attributes('href')).toBe('/?view=explore&word=harbor');

      const ctrlEv = new MouseEvent('click', {bubbles: true, cancelable: true, button: 0, ctrlKey: true});
      link.element.dispatchEvent(ctrlEv);
      expect(ctrlEv.defaultPrevented).toBe(false);
      expect(wrapper.emitted('open-word')).toBeUndefined();

      const plainEv = new MouseEvent('click', {bubbles: true, cancelable: true, button: 0});
      link.element.dispatchEvent(plainEv);
      expect(plainEv.defaultPrevented).toBe(true);
      expect(wrapper.emitted('open-word')).toEqual([['harbor']]);

      // All 4 actions render and emit their events.
      await wrapper.find('.quiz-summary-retry-wrong-btn').trigger('click');
      await wrapper.find('.quiz-summary-next-btn').trigger('click');
      await wrapper.find('.quiz-summary-practice-btn').trigger('click');
      await wrapper.find('.quiz-summary-setup-btn').trigger('click');
      expect(wrapper.emitted('retry-wrong')).toHaveLength(1);
      expect(wrapper.emitted('next-round')).toHaveLength(1);
      expect(wrapper.emitted('practice-wrong-book')).toHaveLength(1);
      expect(wrapper.emitted('back-to-setup')).toHaveLength(1);

      // Strict CSP check.
      expect(wrapper.findAll('[style]')).toHaveLength(0);
      wrapper.unmount();
    });

    it('states plainly that a retry round is not counted in history or wrong book in both locales', async () => {
      const summary: QuizSessionSummary = {
        sessionId: 'sum-retry',
        source: 'retry',
        mode: 'en-zh',
        diff: 3,
        total: 2,
        correct: 2,
        durationMs: 12_000,
        completedAt: '2026-12-14T10:05:00.000Z',
        wrongWords: [],
      };
      const wrapper = mount(QuizSummary, {
        props: {
          summary,
          wrongQuestions: [],
          canRetryWrong: false,
          hasActiveWrongWords: false,
        },
      });

      expect(wrapper.find('.quiz-summary-retry-notice').text()).toContain('不计入成绩历史');
      expect(wrapper.find('.quiz-summary-retry-notice').text()).toContain('错题本');
      expect(wrapper.find('.quiz-summary-retry-wrong-btn').exists()).toBe(false);
      expect(wrapper.find('.quiz-summary-practice-btn').exists()).toBe(false);
      expect(wrapper.find('.quiz-summary-wrong-section').exists()).toBe(false);

      setLocale('en');
      await nextTick();
      const enDisclaimer = wrapper.find('.quiz-summary-retry-notice').text();
      expect(enDisclaimer).toContain('not counted in your history or wrong book');
      expect(wrapper.find('.quiz-summary-duration').text()).toBe('12s');
      wrapper.unmount();
    });

    it('shows only notice plus next-round and settings actions for a 0-question summary', () => {
      const summary: QuizSessionSummary = {
        sessionId: 'sum-zero',
        source: 'review',
        mode: 'en-zh',
        diff: 0,
        total: 0,
        correct: 0,
        durationMs: 0,
        completedAt: '2026-12-14T10:10:00.000Z',
        wrongWords: [],
      };
      const wrapper = mount(QuizSummary, {
        props: {
          summary,
          wrongQuestions: [],
          noticeText: '以下单词暂无法出题，仍保留在错题本中：zyzzyvas（词库未收录）',
          canRetryWrong: true,
          hasActiveWrongWords: true,
        },
      });

      expect(wrapper.find('.quiz-summary-title').text()).toBe('本轮暂无可用题目');
      expect(wrapper.find('.quiz-summary-notice').text()).toContain('zyzzyvas');
      expect(wrapper.find('.quiz-summary-metrics').exists()).toBe(false);
      expect(wrapper.find('.quiz-summary-wrong-section').exists()).toBe(false);
      expect(wrapper.find('.quiz-summary-retry-notice').exists()).toBe(false);
      expect(wrapper.find('.quiz-summary-retry-wrong-btn').exists()).toBe(false);
      expect(wrapper.find('.quiz-summary-practice-btn').exists()).toBe(false);
      expect(wrapper.find('.quiz-summary-next-btn').exists()).toBe(true);
      expect(wrapper.find('.quiz-summary-setup-btn').exists()).toBe(true);
      wrapper.unmount();
    });
  });

  describe('QuizWrongBook.vue', () => {
    it('supports active/mastered/all filters, recent/frequent sort, mastery/restore/delete confirmation + focus, word links, and practice word priority', async () => {
      const wrongBook: QuizWrongBookData = {
        entries: {
          alpha: makeWrongEntry({
            word: 'alpha',
            cefr: 'A2',
            wrongCount: 1,
            correctStreak: 1,
            status: 'active',
            lastWrongAt: '2026-12-14T09:00:00.000Z',
            lastSeenAt: '2026-12-10T09:00:00.000Z',
          }),
          beta: makeWrongEntry({
            word: 'beta',
            cefr: 'B2',
            wrongCount: 5,
            correctStreak: 0,
            status: 'active',
            lastWrongAt: '2026-12-12T09:00:00.000Z',
            lastSeenAt: '2026-12-12T09:00:00.000Z',
          }),
          gamma: makeWrongEntry({
            word: 'gamma',
            cefr: 'B1',
            wrongCount: 5,
            correctStreak: 0,
            status: 'active',
            lastWrongAt: '2026-12-11T09:00:00.000Z',
            lastSeenAt: '2026-12-08T09:00:00.000Z',
          }),
          delta: makeWrongEntry({
            word: 'delta',
            cefr: 'C1',
            wrongCount: 3,
            correctStreak: MASTERED_STREAK_THRESHOLD,
            status: 'mastered',
            lastWrongAt: '2026-12-13T09:00:00.000Z',
            lastSeenAt: '2026-12-13T09:00:00.000Z',
          }),
        },
      };

      const onClearMastered = vi.fn<() => QuizClearResult>(() => 'ok');
      const wrapper = mount(QuizWrongBook, {
        attachTo: document.body,
        props: {
          wrongBook,
          roundSize: 10,
          onClearMastered,
        },
      });

      try {
        // Default filter is active, sorted by most recently missed: alpha -> beta -> gamma.
        expect(wrapper.find('.quiz-filter-btn[data-filter="active"]').attributes('aria-pressed')).toBe('true');
        expect(wrapper.findAll('.quiz-wrongbook-word').map((el) => el.text())).toEqual([
          'alpha',
          'beta',
          'gamma',
        ]);

        // Entry displays CEFR, US-then-UK IPA, max 3 senses (4th truncated), wrongCount, streak/MASTERED_STREAK_THRESHOLD, local lastWrongAt.
        const firstCard = wrapper.findAll('.quiz-wrongbook-item')[0]!;
        expect(firstCard.find('.meta-badge[data-cefr="A2"]').text()).toBe('A2');
        expect(firstCard.findAll('.ipa-region').map((el) => el.text())).toEqual(['US', 'UK']);
        expect(firstCard.findAll('.quiz-wrongbook-senses .sense-item')).toHaveLength(3);
        expect(firstCard.text()).not.toContain('第四义项');
        expect(firstCard.find('.quiz-wrongbook-wrong-count').text()).toContain('1');
        expect(firstCard.find('.quiz-wrongbook-streak').text()).toContain(
          `1/${MASTERED_STREAK_THRESHOLD}`,
        );
        expect(firstCard.find('.quiz-wrongbook-last-missed').text()).toContain(
          formatLocalDateTime('2026-12-14T09:00:00.000Z', 'zh-CN'),
        );

        // Sort by most often missed -> beta (5, newer), gamma (5, older), alpha (1).
        await wrapper.find('#quiz-wrongbook-sort-select').setValue('frequent');
        expect(wrapper.findAll('.quiz-wrongbook-word').map((el) => el.text())).toEqual([
          'beta',
          'gamma',
          'alpha',
        ]);

        // Practice prioritizes lowest correctStreak, then highest wrongCount, then oldest lastSeenAt:
        // gamma (streak 0, wrong 5, seen Dec 8) -> beta (streak 0, wrong 5, seen Dec 12) -> alpha (streak 1, wrong 1).
        // Mastered 'delta' is excluded.
        await wrapper.find('.quiz-wrongbook-practice-btn').trigger('click');
        expect(wrapper.emitted('practice')).toEqual([[['gamma', 'beta', 'alpha']]]);

        // Also check selectPracticeWords respects roundSize cap directly.
        expect(selectPracticeWords(wrongBook.entries, 2)).toEqual(['gamma', 'beta']);

        // Mark mastered action on first active item ('beta').
        await wrapper.findAll('.quiz-wrongbook-master-btn')[0]!.trigger('click');
        expect(wrapper.emitted('mark-mastered')).toEqual([['beta']]);

        // Switch filter to mastered -> shows 'delta' with Restore action.
        await wrapper.find('.quiz-filter-btn[data-filter="mastered"]').trigger('click');
        expect(wrapper.findAll('.quiz-wrongbook-word').map((el) => el.text())).toEqual(['delta']);
        await wrapper.find('.quiz-wrongbook-restore-btn').trigger('click');
        expect(wrapper.emitted('restore-active')).toEqual([['delta']]);

        // Switch filter to all -> shows all 4 entries.
        await wrapper.find('.quiz-filter-btn[data-filter="all"]').trigger('click');
        expect(wrapper.findAll('.quiz-wrongbook-item')).toHaveLength(4);

        // Delete confirmation: Escape cancels and restores focus; Confirm emits delete-word and moves focus to neighbor.
        const firstDeleteBtn = wrapper.findAll('.quiz-wrongbook-delete-btn')[0]!;
        await firstDeleteBtn.trigger('click');
        await nextTick();
        const confirmBtn = wrapper.find('.quiz-wrongbook-confirm-delete-btn');
        expect(confirmBtn.exists()).toBe(true);
        expect(document.activeElement).toBe(confirmBtn.element);

        await wrapper.find('.quiz-inline-confirm').trigger('keydown', {key: 'Escape'});
        await nextTick();
        expect(wrapper.find('.quiz-inline-confirm').exists()).toBe(false);
        expect(document.activeElement).toBe(wrapper.findAll('.quiz-wrongbook-delete-btn')[0]!.element);

        await wrapper.findAll('.quiz-wrongbook-delete-btn')[0]!.trigger('click');
        await nextTick();
        await wrapper.find('.quiz-wrongbook-confirm-delete-btn').trigger('click');
        await nextTick();
        expect(wrapper.emitted('delete-word')).toEqual([['beta']]);
        // Focus moved sensibly to the next entry ('gamma') link.
        const gammaItem = wrapper.find('.quiz-wrongbook-item[data-entry-word="gamma"]');
        expect(document.activeElement).toBe(gammaItem.find('.quiz-wrongbook-word-link').element);

        // Word link plain click emits open-word; modified click falls through.
        const gammaLink = gammaItem.find('.quiz-wrongbook-word-link');
        expect(gammaLink.attributes('href')).toBe('/?view=explore&word=gamma');
        const shiftClick = new MouseEvent('click', {bubbles: true, cancelable: true, button: 0, shiftKey: true});
        gammaLink.element.dispatchEvent(shiftClick);
        expect(shiftClick.defaultPrevented).toBe(false);
        expect(wrapper.emitted('open-word')).toBeUndefined();

        const plainClick = new MouseEvent('click', {bubbles: true, cancelable: true, button: 0});
        gammaLink.element.dispatchEvent(plainClick);
        expect(plainClick.defaultPrevented).toBe(true);
        expect(wrapper.emitted('open-word')).toEqual([['gamma']]);

        // Strict CSP check.
        expect(wrapper.findAll('[style]')).toHaveLength(0);
      } finally {
        wrapper.unmount();
      }
    });

    it.each<[QuizClearResult, string, string]>([
      ['ok', '已清除所有已掌握的错题', 'Cleared all mastered entries'],
      ['partial', '部分已掌握错题已清除', 'did not finish updating'],
      ['failed', '清除已掌握错题失败', 'Could not clear mastered entries'],
    ])(
      'displays clear-mastered result message for %s in both locales',
      async (result, zhFragment, enFragment) => {
        const wrongBook: QuizWrongBookData = {
          entries: {
            done: makeWrongEntry({
              word: 'done',
              status: 'mastered',
              correctStreak: MASTERED_STREAK_THRESHOLD,
            }),
          },
        };
        const onClearMastered = vi.fn<() => QuizClearResult>(() => result);
        const wrapper = mount(QuizWrongBook, {
          attachTo: document.body,
          props: {wrongBook, roundSize: 10, onClearMastered},
        });

        try {
          await wrapper.find('.quiz-wrongbook-clear-mastered-btn').trigger('click');
          await nextTick();
          expect(onClearMastered).toHaveBeenCalledTimes(1);
          const banner = wrapper.find('.quiz-clear-banner');
          expect(banner.text()).toContain(zhFragment);
          expect(document.activeElement).toBe(banner.element);

          setLocale('en');
          await nextTick();
          expect(wrapper.find('.quiz-clear-banner').text()).toContain(enFragment);
        } finally {
          wrapper.unmount();
        }
      },
    );

    it('renders global empty state and per-filter empty state cleanly', async () => {
      // 1. Global empty state (0 entries)
      const emptyWrapper = mount(QuizWrongBook, {
        props: {
          wrongBook: {entries: {}},
          roundSize: 10,
          onClearMastered: () => 'ok',
        },
      });
      expect(emptyWrapper.find('.quiz-wrongbook-empty').text()).toContain('错题本还是空的');
      await emptyWrapper.find('.quiz-wrongbook-empty-cta').trigger('click');
      expect(emptyWrapper.emitted('go-to-start')).toHaveLength(1);
      emptyWrapper.unmount();

      // 2. Per-filter empty state (only mastered entry, default filter = active)
      const filteredWrapper = mount(QuizWrongBook, {
        props: {
          wrongBook: {
            entries: {
              solo: makeWrongEntry({
                word: 'solo',
                status: 'mastered',
                correctStreak: MASTERED_STREAK_THRESHOLD,
              }),
            },
          },
          roundSize: 10,
          onClearMastered: () => 'ok',
        },
      });
      expect(filteredWrapper.find('.quiz-wrongbook-empty-filter').text()).toContain('当前筛选下暂无错题');
      await filteredWrapper.find('.quiz-wrongbook-show-all-btn').trigger('click');
      expect(filteredWrapper.findAll('.quiz-wrongbook-item')).toHaveLength(1);
      expect(filteredWrapper.find('.quiz-wrongbook-word').text()).toBe('solo');
      filteredWrapper.unmount();
    });

    it('falls back to the English text for a sense without Chinese', () => {
      // Live data: got's "phrase" sense has only an English gloss.
      const wrapper = mount(QuizWrongBook, {
        props: {
          wrongBook: {
            entries: {
              got: makeWrongEntry({
                word: 'got',
                senses: [
                  {pos: 'n', zh: 'get的过去式和过去分词', en: 'come into the possession of'},
                  {pos: 'phrase', en: 'attract and fix'},
                ],
              }),
            },
          },
          roundSize: 10,
          onClearMastered: () => 'ok',
        },
      });
      const senses = wrapper.findAll('.quiz-wrongbook-senses .sense-item');
      expect(senses).toHaveLength(2);
      expect(senses[0]!.find('.sense-zh').text()).toBe('get的过去式和过去分词');
      expect(senses[0]!.find('.sense-en').exists()).toBe(false);
      expect(senses[1]!.find('.sense-en').text()).toBe('attract and fix');
      wrapper.unmount();
    });

    it('keeps sensible keyboard focus after mark-mastered and restore-active move rows out of the active filter', async () => {
      const entries: Record<string, WrongBookEntry> = {
        alpha: makeWrongEntry({
          word: 'alpha',
          status: 'active',
          lastWrongAt: '2026-12-14T10:00:00.000Z',
        }),
        beta: makeWrongEntry({
          word: 'beta',
          status: 'active',
          lastWrongAt: '2026-12-13T10:00:00.000Z',
        }),
      };

      const wrapper = mount(QuizWrongBook, {
        attachTo: document.body,
        props: {
          wrongBook: {entries: {...entries}},
          roundSize: 10,
          onClearMastered: () => 'ok',
          onMarkMastered: (word: string) => {
            entries[word] = {...entries[word]!, status: 'mastered'};
            void wrapper.setProps({wrongBook: {entries: {...entries}}});
          },
          onRestoreActive: (word: string) => {
            entries[word] = {...entries[word]!, status: 'active'};
            void wrapper.setProps({wrongBook: {entries: {...entries}}});
          },
        },
      });

      try {
        // 1. Mark 'alpha' mastered while filtered to 'active' -> focus moves to neighbour 'beta' link.
        const alphaBtn = wrapper.find('.quiz-wrongbook-item[data-entry-word="alpha"] .quiz-wrongbook-master-btn');
        (alphaBtn.element as HTMLElement).focus();
        await alphaBtn.trigger('click');
        await nextTick();
        await nextTick();
        expect(document.activeElement).toBe(
          wrapper.find('.quiz-wrongbook-item[data-entry-word="beta"] .quiz-wrongbook-word-link').element,
        );

        // 2. Mark the last active word 'beta' mastered -> focus moves to the empty-filter state card.
        await wrapper.find('.quiz-wrongbook-item[data-entry-word="beta"] .quiz-wrongbook-master-btn').trigger('click');
        await nextTick();
        await nextTick();
        expect(document.activeElement).toBe(wrapper.find('.quiz-wrongbook-empty-filter').element);

        // 3. Switch to 'mastered' and restore 'alpha' -> focus moves to neighbour 'beta'.
        await wrapper.find('.quiz-filter-btn[data-filter="mastered"]').trigger('click');
        await nextTick();
        await wrapper.find('.quiz-wrongbook-item[data-entry-word="alpha"] .quiz-wrongbook-restore-btn').trigger('click');
        await nextTick();
        await nextTick();
        expect(document.activeElement).toBe(
          wrapper.find('.quiz-wrongbook-item[data-entry-word="beta"] .quiz-wrongbook-word-link').element,
        );

        // 4. Switch to 'all' and restore 'beta' -> row stays rendered, focus moves to its swapped mark-mastered button.
        await wrapper.find('.quiz-filter-btn[data-filter="all"]').trigger('click');
        await nextTick();
        await wrapper.find('.quiz-wrongbook-item[data-entry-word="beta"] .quiz-wrongbook-restore-btn').trigger('click');
        await nextTick();
        await nextTick();
        expect(document.activeElement).toBe(
          wrapper.find('.quiz-wrongbook-item[data-entry-word="beta"] .quiz-wrongbook-master-btn').element,
        );
      } finally {
        wrapper.unmount();
      }
    });

    it('moves focus to the All filter button when Show all removes the filtered empty state', async () => {
      const wrongBook: QuizWrongBookData = {
        entries: {
          alpha: makeWrongEntry({word: 'alpha', status: 'mastered', correctStreak: 3}),
        },
      };
      const wrapper = mount(QuizWrongBook, {
        attachTo: document.body,
        props: {wrongBook, roundSize: 10, onClearMastered: () => 'ok'},
      });
      try {
        const showAllBtn = wrapper.get<HTMLButtonElement>('.quiz-wrongbook-show-all-btn');
        showAllBtn.element.focus();
        await showAllBtn.trigger('click');
        await nextTick();
        expect(wrapper.find('.quiz-wrongbook-show-all-btn').exists()).toBe(false);
        expect(document.activeElement).toBe(
          wrapper.get('.quiz-filter-btn[data-filter="all"]').element,
        );
      } finally {
        wrapper.unmount();
      }
    });
  });

  describe('QuizHistoryPanel.vue', () => {
    const fixedNow = () => new Date(2026, 11, 14, 12, 0, 0);

    it('renders totals, difficulty buckets (no Mixed), direction buckets, plain SVG trend with accessible table, and recent rounds (omitting difficulty on practice rounds)', async () => {
      const history = makeFixtureHistory();
      const wrapper = mount(QuizHistoryPanel, {
        props: {
          history,
          onClearHistory: () => 'ok',
          onClearAllData: () => 'ok',
          now: fixedNow,
        },
      });

      // Totals formatted with locale-aware integer and percent formatting.
      expect(wrapper.find('[data-kpi="sessions"]').text()).toBe('12');
      expect(wrapper.find('[data-kpi="answered"]').text()).toBe('1,200');
      expect(wrapper.find('[data-kpi="correct"]').text()).toBe('960');
      expect(wrapper.find('[data-kpi="accuracy"]').text()).toBe('80%');

      // Difficulty buckets: A1, A2, B1, B2, C1–C2 only (no Mixed bucket).
      const diffBuckets = wrapper.findAll('[data-diff-bucket]');
      expect(diffBuckets).toHaveLength(5);
      expect(diffBuckets.map((el) => el.find('.quiz-bucket-name').text())).toEqual([
        'A1',
        'A2',
        'B1',
        'B2',
        'C1–C2',
      ]);
      expect(diffBuckets[0]!.find('.quiz-bucket-pct').text()).toBe('95%');
      expect(diffBuckets[4]!.find('.quiz-bucket-pct').text()).toBe('60%');
      expect(wrapper.find('.quiz-bucket-card').text()).not.toContain('混合');

      // Direction buckets: EN->ZH, ZH->EN, and Listening.
      const kindBuckets = wrapper.findAll('[data-kind-bucket]');
      expect(kindBuckets).toHaveLength(3);
      expect(kindBuckets[0]!.find('.quiz-bucket-name').text()).toBe('英→中');
      expect(kindBuckets[0]!.find('.quiz-bucket-pct').text()).toBe('85%');
      expect(kindBuckets[1]!.find('.quiz-bucket-name').text()).toBe('中→英');
      expect(kindBuckets[1]!.find('.quiz-bucket-pct').text()).toBe('73%');
      expect(kindBuckets[2]!.find('.quiz-bucket-name').text()).toBe('听音选义');
      expect(kindBuckets[2]!.find('.quiz-bucket-pct').text()).toBe('—');

      // Plain SVG daily trend (default 640px fallback without ResizeObserver) + accessible sr-only table.
      const svg = wrapper.find('svg.quiz-trend-svg');
      expect(svg.exists()).toBe(true);
      expect(svg.attributes('viewBox')).toBe('0 0 640 180');
      expect(svg.attributes('role')).toBe('img');
      expect(svg.attributes('aria-label')).toContain('3');
      expect(svg.findAll('rect.quiz-trend-bar')).toHaveLength(3);
      // 3 consecutive active days (Dec 12, 13, 14) form 1 contiguous line segment.
      expect(svg.findAll('polyline.quiz-trend-line')).toHaveLength(1);
      expect(svg.findAll('circle.quiz-trend-dot')).toHaveLength(3);

      const srTable = wrapper.find('table.sr-only.quiz-trend-table');
      expect(srTable.exists()).toBe(true);
      const rows = srTable.findAll('tbody tr');
      expect(rows).toHaveLength(3);
      expect(rows[0]!.findAll('td').map((td) => td.text())).toEqual([
        '2026-12-12',
        '2',
        '20',
        '16',
        '80%',
      ]);
      expect(rows[1]!.findAll('td').map((td) => td.text())).toEqual([
        '2026-12-13',
        '1',
        '10',
        '9',
        '90%',
      ]);

      // Recent rounds: practice round omits difficulty chip; random round keeps it.
      const recentItems = wrapper.findAll('.quiz-recent-item');
      expect(recentItems).toHaveLength(2);
      expect(recentItems[0]!.find('.quiz-recent-date').text()).toBe(
        formatLocalDateTime('2026-12-14T14:30:00.000Z', 'zh-CN'),
      );
      expect(recentItems[0]!.text()).toContain('错题复习');
      expect(recentItems[0]!.text()).toContain('题型：混合');
      expect(recentItems[0]!.find('[data-recent-chip="diff"]').exists()).toBe(false);
      expect(recentItems[0]!.text()).not.toContain('难度：');
      expect(recentItems[0]!.find('.quiz-recent-score').text()).toBe('4 / 5');
      expect(recentItems[0]!.find('.quiz-recent-duration').text()).toBe('1 分 15 秒');

      expect(recentItems[1]!.text()).toContain('随机测验');
      expect(recentItems[1]!.find('[data-recent-chip="diff"]').text()).toBe('难度：B1');
      expect(recentItems[1]!.find('.quiz-recent-duration').text()).toBe('42 秒');

      setLocale('en');
      await nextTick();
      expect(recentItems[0]!.text()).toContain('Direction: Mixed');
      expect(recentItems[0]!.find('[data-recent-chip="diff"]').exists()).toBe(false);
      expect(recentItems[0]!.text()).not.toContain('Difficulty:');
      expect(recentItems[1]!.find('[data-recent-chip="diff"]').text()).toBe('Difficulty: B1');

      // Strict CSP check: zero inline styles anywhere.
      expect(wrapper.findAll('[style]')).toHaveLength(0);
      wrapper.unmount();
    });

    it('plots active days on a true 90-day local-calendar axis without drawing lines across gaps', () => {
      const base = makeFixtureHistory();
      // 1. Two active days exactly 30 calendar days apart: Nov 14 (slot 59) and Dec 14 (today, slot 89).
      const gappedHistory: QuizHistoryData = {
        ...base,
        dailyTrend: [
          {date: '2026-11-14', sessions: 1, answered: 10, correct: 7},
          {date: '2026-12-14', sessions: 2, answered: 20, correct: 18},
        ],
      };

      const wrapper = mount(QuizHistoryPanel, {
        props: {
          history: gappedHistory,
          onClearHistory: () => 'ok',
          onClearAllData: () => 'ok',
          now: fixedNow,
        },
      });

      const svg = wrapper.find('svg.quiz-trend-svg');
      const bars = svg.findAll('rect.quiz-trend-bar');
      const dots = svg.findAll('circle.quiz-trend-dot');
      expect(bars).toHaveLength(2);
      expect(dots).toHaveLength(2);

      // Today (2026-12-14) lands on the last slot (89); 30 days earlier (2026-11-14) lands on slot 59.
      expect(bars[0]!.attributes('data-date')).toBe('2026-11-14');
      expect(bars[0]!.attributes('data-slot')).toBe('59');
      expect(bars[1]!.attributes('data-date')).toBe('2026-12-14');
      expect(bars[1]!.attributes('data-slot')).toBe('89');

      // Horizontal spacing between dot 0 and dot 1 equals 30/90 of the plot width.
      const gridLine = svg.find('line.quiz-trend-grid');
      const plotLeft = Number(gridLine.attributes('x1'));
      const plotRight = Number(gridLine.attributes('x2'));
      const slotWidth = (plotRight - plotLeft) / 90;
      const cx0 = Number(dots[0]!.attributes('cx'));
      const cx1 = Number(dots[1]!.attributes('cx'));
      expect(cx1 - cx0).toBeCloseTo(30 * slotWidth, 1);
      // Today's dot sits at the center of the final (90th) calendar slot.
      expect(cx1).toBeCloseTo(plotLeft + 89.5 * slotWidth, 1);

      // No polyline is drawn across the 30-day gap.
      expect(svg.findAll('polyline.quiz-trend-line')).toHaveLength(0);

      // X-axis ticks show first day (today - 89 = 2026-09-16), middle (slot 44 = 2026-10-30), and today (2026-12-14).
      const xTicks = svg.findAll('text.quiz-trend-axis-label[data-date]');
      expect(xTicks.map((el) => el.attributes('data-date'))).toEqual([
        '2026-09-16',
        '2026-10-30',
        '2026-12-14',
      ]);
      expect(xTicks.map((el) => el.text())).toEqual(['09-16', '10-30', '12-14']);

      // Visually hidden table and aria summary list only the 2 active days, not all 90 slots.
      expect(svg.attributes('aria-label')).toContain('2');
      expect(wrapper.findAll('table.sr-only.quiz-trend-table tbody tr')).toHaveLength(2);
      wrapper.unmount();

      // 2. Two separate consecutive runs separated by a gap produce 2 disjoint polylines (never bridging the gap).
      const splitRunsHistory: QuizHistoryData = {
        ...base,
        dailyTrend: [
          {date: '2026-11-13', sessions: 1, answered: 10, correct: 6},
          {date: '2026-11-14', sessions: 1, answered: 10, correct: 8},
          {date: '2026-12-13', sessions: 1, answered: 10, correct: 9},
          {date: '2026-12-14', sessions: 2, answered: 20, correct: 18},
        ],
      };
      const splitWrapper = mount(QuizHistoryPanel, {
        props: {
          history: splitRunsHistory,
          onClearHistory: () => 'ok',
          onClearAllData: () => 'ok',
          now: fixedNow,
        },
      });
      const lines = splitWrapper.findAll('polyline.quiz-trend-line');
      expect(lines).toHaveLength(2);
      for (const line of lines) {
        expect(line.attributes('points')!.trim().split(/\s+/)).toHaveLength(2);
      }
      splitWrapper.unmount();
    });

    it('tracks container width with ResizeObserver, clamps narrow viewBox widths, keeps bars legible, and disconnects on unmount', async () => {
      const observedElements: Element[] = [];
      let activeCallback: ResizeObserverCallback | null = null;
      const disconnectSpy = vi.fn();

      class MockResizeObserver implements ResizeObserver {
        constructor(callback: ResizeObserverCallback) {
          activeCallback = callback;
        }
        observe(target: Element): void {
          observedElements.push(target);
        }
        unobserve(): void {}
        disconnect(): void {
          disconnectSpy();
        }
      }

      vi.stubGlobal('ResizeObserver', MockResizeObserver);
      try {
        const wrapper = mount(QuizHistoryPanel, {
          props: {
            history: makeFixtureHistory(),
            onClearHistory: () => 'ok',
            onClearAllData: () => 'ok',
            now: fixedNow,
          },
        });
        await nextTick();

        const wrapEl = wrapper.find('.quiz-trend-chart-wrap').element;
        expect(observedElements).toEqual([wrapEl]);
        expect(activeCallback).not.toBeNull();

        // Phone container width (326 px) -> viewBox width follows container 1:1.
        activeCallback!(
          [{contentRect: {width: 326} as DOMRectReadOnly} as ResizeObserverEntry],
          {} as ResizeObserver,
        );
        await nextTick();

        const svg = wrapper.find('svg.quiz-trend-svg');
        expect(svg.attributes('viewBox')).toBe('0 0 326 180');
        expect(svg.attributes('width')).toBe('326');
        const narrowBars = svg.findAll('rect.quiz-trend-bar');
        expect(narrowBars).toHaveLength(3);
        for (const bar of narrowBars) {
          const w = Number(bar.attributes('width'));
          expect(w).toBeGreaterThanOrEqual(1.5);
          expect(w).toBeLessThanOrEqual(6);
        }

        // Ultra-narrow container (180 px) clamps to MIN_CHART_WIDTH (280).
        activeCallback!(
          [{contentRect: {width: 180} as DOMRectReadOnly} as ResizeObserverEntry],
          {} as ResizeObserver,
        );
        await nextTick();
        expect(svg.attributes('viewBox')).toBe('0 0 280 180');
        expect(wrapper.findAll('[style]')).toHaveLength(0);

        // Unmount disconnects the ResizeObserver.
        wrapper.unmount();
        expect(disconnectSpy).toHaveBeenCalledTimes(1);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it.each<[QuizClearResult, string, string]>([
      ['ok', '已清空成绩历史', 'Cleared quiz history'],
      ['partial', '成绩历史仅部分清除', 'Only part of your quiz history was cleared'],
      ['failed', '清空成绩历史失败', 'Could not clear quiz history'],
    ])(
      'requires two-step confirmation for Clear history and reports %s in both locales',
      async (result, zhFragment, enFragment) => {
        const onClearHistory = vi.fn<() => QuizClearResult>(() => result);
        const wrapper = mount(QuizHistoryPanel, {
          attachTo: document.body,
          props: {
            history: makeFixtureHistory(),
            onClearHistory,
            onClearAllData: () => 'ok',
          },
        });

        try {
          // Step 1 opens confirmation without calling onClearHistory; Escape cancels and returns focus.
          await wrapper.find('.quiz-clear-history-btn').trigger('click');
          await nextTick();
          expect(onClearHistory).not.toHaveBeenCalled();
          expect(document.activeElement).toBe(wrapper.find('.quiz-confirm-submit-btn').element);

          await wrapper.find('.quiz-confirm-box').trigger('keydown', {key: 'Escape'});
          await nextTick();
          expect(wrapper.find('.quiz-confirm-box').exists()).toBe(false);
          expect(document.activeElement).toBe(wrapper.find('.quiz-clear-history-btn').element);

          // Step 2 confirms and focuses result banner.
          await wrapper.find('.quiz-clear-history-btn').trigger('click');
          await nextTick();
          await wrapper.find('.quiz-confirm-submit-btn').trigger('click');
          await nextTick();
          expect(onClearHistory).toHaveBeenCalledTimes(1);
          const banner = wrapper.find('.quiz-clear-banner');
          expect(banner.text()).toContain(zhFragment);
          expect(document.activeElement).toBe(banner.element);

          setLocale('en');
          await nextTick();
          expect(wrapper.find('.quiz-clear-banner').text()).toContain(enFragment);
        } finally {
          wrapper.unmount();
        }
      },
    );

    it.each<[QuizClearResult, string, string]>([
      ['ok', '已清除全部本地测验数据', 'Cleared all local quiz data'],
      ['partial', '仅清除了部分本地测验数据', 'one or more keys could not be removed'],
      ['failed', '清除全部测验数据失败', 'Could not remove quiz data'],
    ])(
      'warns clearly for Clear all quiz data and reports %s in both locales',
      async (result, zhFragment, enFragment) => {
        const onClearAllData = vi.fn<() => QuizClearResult>(() => result);
        const wrapper = mount(QuizHistoryPanel, {
          attachTo: document.body,
          props: {
            history: makeFixtureHistory(),
            onClearHistory: () => 'ok',
            onClearAllData,
          },
        });

        try {
          await wrapper.find('.quiz-clear-all-btn').trigger('click');
          await nextTick();
          expect(onClearAllData).not.toHaveBeenCalled();

          // Prompt explicitly mentions wrong book, preferences, deck positions, and unfinished round.
          const zhPrompt = wrapper.find('.quiz-confirm-prompt').text();
          expect(zhPrompt).toContain('错题本');
          expect(zhPrompt).toContain('偏好设置');
          expect(zhPrompt).toContain('抽题进度');
          expect(zhPrompt).toContain('未完成的测验');

          setLocale('en');
          await nextTick();
          const enPrompt = wrapper.find('.quiz-confirm-prompt').text();
          expect(enPrompt).toContain('wrong book');
          expect(enPrompt).toContain('preferences');
          expect(enPrompt).toContain('deck positions');
          expect(enPrompt).toContain('unfinished round');

          await wrapper.find('.quiz-confirm-submit-btn').trigger('click');
          await nextTick();
          expect(onClearAllData).toHaveBeenCalledTimes(1);
          expect(wrapper.find('.quiz-clear-banner').text()).toContain(enFragment);

          setLocale('zh-CN');
          await nextTick();
          expect(wrapper.find('.quiz-clear-banner').text()).toContain(zhFragment);
        } finally {
          wrapper.unmount();
        }
      },
    );

    it('renders empty state when there is no history while keeping Clear all available', async () => {
      const wrapper = mount(QuizHistoryPanel, {
        props: {
          history: makeEmptyHistory(),
          onClearHistory: () => 'ok',
          onClearAllData: () => 'ok',
        },
      });

      expect(wrapper.find('.quiz-history-empty').text()).toContain('还没有测验记录');
      expect(wrapper.find('.quiz-history-kpis').exists()).toBe(false);
      expect(wrapper.find('.quiz-clear-history-btn').attributes('disabled')).toBeDefined();
      expect(wrapper.find('.quiz-clear-all-btn').attributes('disabled')).toBeUndefined();

      await wrapper.find('.quiz-history-empty-cta').trigger('click');
      expect(wrapper.emitted('go-to-start')).toHaveLength(1);
      wrapper.unmount();
    });

    it('refreshes the 90-day calendar window at local midnight, on visibilitychange to visible, and when history changes, and clears timer on unmount', async () => {
      vi.useFakeTimers();
      try {
        // Start 2 seconds before local midnight on 2026-12-14.
        vi.setSystemTime(new Date(2026, 11, 14, 23, 59, 58));

        const wrapper = mount(QuizHistoryPanel, {
          props: {
            history: makeFixtureHistory(),
            onClearHistory: () => 'ok',
            onClearAllData: () => 'ok',
          },
        });

        const getLastTickDate = () => {
          const ticks = wrapper.findAll('text.quiz-trend-axis-label[data-date]');
          return ticks[ticks.length - 1]?.attributes('data-date');
        };
        expect(getLastTickDate()).toBe('2026-12-14');

        // 1. Midnight timer advances the 90-day window automatically to 2026-12-15.
        await vi.advanceTimersByTimeAsync(2500);
        await nextTick();
        expect(getLastTickDate()).toBe('2026-12-15');

        // 2. visibilitychange to visible refreshes immediately when wall clock moved to 2026-12-16.
        vi.setSystemTime(new Date(2026, 11, 16, 8, 0, 0));
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          value: 'visible',
        });
        document.dispatchEvent(new Event('visibilitychange'));
        await nextTick();
        expect(getLastTickDate()).toBe('2026-12-16');

        // 3. History prop change refreshes immediately when wall clock moved to 2026-12-17.
        vi.setSystemTime(new Date(2026, 11, 17, 9, 0, 0));
        await wrapper.setProps({
          history: {
            ...makeFixtureHistory(),
            dailyTrend: [
              ...makeFixtureHistory().dailyTrend,
              {date: '2026-12-17', sessions: 1, answered: 10, correct: 10},
            ],
          },
        });
        await nextTick();
        expect(getLastTickDate()).toBe('2026-12-17');

        // 4. Unmount clears the scheduled midnight timer and removes visibilitychange listener.
        const removeDocSpy = vi.spyOn(document, 'removeEventListener');
        wrapper.unmount();
        expect(removeDocSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it('renders the listen-zh history bucket and recent-round chip in both locales, and defaults legacy fixtures to 0/0', async () => {
      // 1. Legacy schema-1 history JSON lacking byKind['listen-zh'] defaults to 0/0 cleanly.
      const legacyRaw = {
        aggregates: {
          totalSessions: 2,
          totalAnswered: 20,
          totalCorrect: 16,
          byDiff: {
            1: {answered: 20, correct: 16},
            2: {answered: 0, correct: 0},
            3: {answered: 0, correct: 0},
            4: {answered: 0, correct: 0},
            5: {answered: 0, correct: 0},
          },
          byKind: {
            'en-zh': {answered: 10, correct: 8},
            'zh-en': {answered: 10, correct: 8},
          },
        },
        dailyTrend: [{date: '2026-12-14', sessions: 2, answered: 20, correct: 16}],
        recentSessions: [],
      };
      const sanitizedLegacy = sanitizeQuizHistory(
        legacyRaw,
        () => new Date(2026, 11, 14, 12, 0, 0),
      );
      expect(sanitizedLegacy.aggregates.byKind['listen-zh']).toEqual({answered: 0, correct: 0});

      const legacyWrapper = mount(QuizHistoryPanel, {
        props: {
          history: sanitizedLegacy,
          onClearHistory: () => 'ok',
          onClearAllData: () => 'ok',
        },
      });
      const legacyListenRow = legacyWrapper.find('[data-kind-bucket="listen-zh"]');
      expect(legacyListenRow.exists()).toBe(true);
      expect(legacyListenRow.find('.quiz-bucket-name').text()).toBe('听音选义');
      expect(legacyListenRow.find('.quiz-bucket-counts').text()).toBe('0/0 题');
      expect(legacyListenRow.find('.quiz-bucket-pct').text()).toBe('—');
      legacyWrapper.unmount();

      // 2. Active listen-zh bucket + listening recent round chip in zh-CN and en.
      const listenHistory: QuizHistoryData = {
        ...makeFixtureHistory(),
        aggregates: {
          ...makeFixtureHistory().aggregates,
          byKind: {
            'en-zh': {answered: 700, correct: 595},
            'zh-en': {answered: 500, correct: 365},
            'listen-zh': {answered: 10, correct: 8},
          },
        },
        recentSessions: [
          {
            sessionId: 'sess-listen-1',
            source: 'random',
            mode: 'listen-zh',
            diff: 2,
            total: 10,
            correct: 8,
            durationMs: 55_000,
            completedAt: '2026-12-14T15:00:00.000Z',
            wrongWords: ['harbor', 'meadow'],
          },
        ],
      };

      const wrapper = mount(QuizHistoryPanel, {
        props: {
          history: listenHistory,
          onClearHistory: () => 'ok',
          onClearAllData: () => 'ok',
        },
      });
      const listenRow = wrapper.find('[data-kind-bucket="listen-zh"]');
      expect(listenRow.find('.quiz-bucket-name').text()).toBe('听音选义');
      expect(listenRow.find('.quiz-bucket-counts').text()).toBe('8/10 题');
      expect(listenRow.find('.quiz-bucket-pct').text()).toBe('80%');
      expect(wrapper.find('[data-recent-chip="mode"]').text()).toBe('题型：听音选义');

      setLocale('en');
      await nextTick();
      expect(listenRow.find('.quiz-bucket-name').text()).toBe('Listening');
      expect(listenRow.find('.quiz-bucket-counts').text()).toBe('8/10');
      expect(wrapper.find('[data-recent-chip="mode"]').text()).toBe('Direction: Listening');
      wrapper.unmount();
    });

    it('renders backup export/import preview, focuses Cancel first, changes nothing on Cancel, shows localized errors, and confirms Replace All in both locales', async () => {
      const fixedNow = () => new Date(2026, 11, 14, 15, 30, 0);
      const sourceStore = createQuizStorage({storage: null, now: fixedNow});
      sourceStore.recordWrong({
        word: 'harbor',
        id: 1,
        datasetVersion: 42,
        diff: 2,
        senses: [{pos: 'n', zh: '港口', en: 'port'}],
      });
      sourceStore.recordWrong({
        word: 'resilient',
        id: 2,
        datasetVersion: 42,
        diff: 4,
        senses: [{pos: 'adj', zh: '坚韧的', en: 'strong'}],
      });
      sourceStore.markMastered('resilient');
      sourceStore.completeSession({
        sessionId: 'sess-preview',
        source: 'random',
        mode: 'en-zh',
        diff: 2,
        durationMs: 30_000,
        completedAt: fixedNow().toISOString(),
        outcomes: [
          {diff: 2, kind: 'en-zh', correct: true},
          {diff: 2, kind: 'en-zh', correct: true},
          {diff: 2, kind: 'en-zh', correct: true},
          {diff: 2, kind: 'en-zh', correct: false},
        ],
        wrongWords: ['harbor'],
      });
      const validEnvelope = buildQuizBackupEnvelope(sourceStore.exportSnapshot(), {
        datasetVersion: 42,
        now: fixedNow,
      });

      const onExportBackup = vi.fn(() => true);
      let nextImportResult: QuizImportResult = 'ok';
      const onImportBackup = vi.fn(() => nextImportResult);

      const wrapper = mount(QuizHistoryPanel, {
        props: {
          history: makeEmptyHistory(),
          onClearHistory: () => 'ok',
          onClearAllData: () => 'ok',
          onExportBackup,
          onImportBackup,
          now: fixedNow,
        },
        attachTo: document.body,
      });

      async function selectFile(file: {size: number; text: () => Promise<string>}): Promise<void> {
        wrapper.get<HTMLButtonElement>('.quiz-import-backup-btn').element.focus();
        const input = wrapper.find('.quiz-import-file-input').element as HTMLInputElement;
        Object.defineProperty(input, 'files', {configurable: true, value: [file]});
        await wrapper.find('.quiz-import-file-input').trigger('change');
        await Promise.resolve();
        await nextTick();
        await nextTick();
      }

      try {
        // 1. Export triggers callback and shows success banner.
        await wrapper.find('.quiz-export-backup-btn').trigger('click');
        expect(onExportBackup).toHaveBeenCalledTimes(1);
        expect(wrapper.find('.quiz-backup-banner').text()).toContain('已导出测验备份文件');

        // 2. Oversized file (> 2 MiB) shows error without reading file.
        const oversizeText = vi.fn(async () => '{}');
        await selectFile({size: QUIZ_BACKUP_MAX_BYTES + 1, text: oversizeText});
        expect(oversizeText).not.toHaveBeenCalled();
        expect(wrapper.find('.quiz-backup-banner').attributes('role')).toBe('alert');
        expect(wrapper.find('.quiz-backup-banner').text()).toContain('2 MiB');

        // 3. Invalid JSON shows error; switch locale to verify English too.
        await selectFile({size: 12, text: async () => '{bad-json'});
        expect(wrapper.find('.quiz-backup-banner').text()).toContain('无法解析');
        setLocale('en');
        await nextTick();
        expect(wrapper.find('.quiz-backup-banner').text()).toContain('Could not parse');
        setLocale('zh-CN');
        await nextTick();

        // 4. Valid file opens preview with accurate counts, replacement warning, and Cancel focused first.
        const jsonText = JSON.stringify(validEnvelope);
        await selectFile({size: jsonText.length, text: async () => jsonText});
        expect(wrapper.find('.quiz-import-confirm-box').exists()).toBe(true);
        expect(wrapper.find('[data-import-preview="wrongBook"]').text()).toBe('2 词（已掌握 1 词）');
        expect(wrapper.find('[data-import-preview="sessions"]').text()).toBe('1');
        expect(wrapper.find('[data-import-preview="accuracy"]').text()).toBe('75%');
        expect(wrapper.find('.quiz-import-confirm-box').text()).toContain('未完成的测验');
        expect(document.activeElement).toBe(
          wrapper.find('.quiz-import-confirm-cancel-btn').element,
        );

        // 4b. If the reader moves focus outside while a slow backup file is being read, focus is not stolen.
        await wrapper.find('.quiz-import-confirm-cancel-btn').trigger('click');
        await nextTick();
        const outsideBtn = document.createElement('button');
        document.body.append(outsideBtn);
        try {
          let resolveRead!: (text: string) => void;
          const slowFile = {
            size: jsonText.length,
            text: () =>
              new Promise<string>((resolve) => {
                resolveRead = resolve;
              }),
          };
          const input = wrapper.find('.quiz-import-file-input').element as HTMLInputElement;
          Object.defineProperty(input, 'files', {configurable: true, value: [slowFile]});
          await wrapper.find('.quiz-import-file-input').trigger('change');
          outsideBtn.focus();
          expect(document.activeElement).toBe(outsideBtn);
          resolveRead(jsonText);
          await Promise.resolve();
          await nextTick();
          await nextTick();
          expect(wrapper.find('.quiz-import-confirm-box').exists()).toBe(true);
          expect(document.activeElement).toBe(outsideBtn);
        } finally {
          outsideBtn.remove();
        }

        // 4c. Tabbing to a sibling control inside the same manage card ("Export backup") while reading
        // must disarm importFocus so the resolved preview does not steal focus back.
        await wrapper.find('.quiz-import-confirm-cancel-btn').trigger('click');
        await nextTick();
        {
          let resolveSlow2!: (text: string) => void;
          const slowFile2 = {
            size: jsonText.length,
            text: () =>
              new Promise<string>((resolve) => {
                resolveSlow2 = resolve;
              }),
          };
          const importBtn = wrapper.get<HTMLButtonElement>('.quiz-import-backup-btn').element;
          const exportBtn = wrapper.get<HTMLButtonElement>('.quiz-export-backup-btn').element;
          importBtn.focus();
          const input = wrapper.find('.quiz-import-file-input').element as HTMLInputElement;
          Object.defineProperty(input, 'files', {configurable: true, value: [slowFile2]});
          await wrapper.find('.quiz-import-file-input').trigger('change');

          exportBtn.focus();
          expect(document.activeElement).toBe(exportBtn);

          resolveSlow2(jsonText);
          await Promise.resolve();
          await nextTick();
          await nextTick();
          expect(wrapper.find('.quiz-import-confirm-box').exists()).toBe(true);
          expect(document.activeElement).toBe(exportBtn);
        }

        // 4d. A superseded import read (cancelled by opening a clear confirmation) must disarm cleanly.
        await wrapper.find('.quiz-import-confirm-cancel-btn').trigger('click');
        await nextTick();
        {
          let resolveSuperseded!: (text: string) => void;
          const slowFile3 = {
            size: jsonText.length,
            text: () =>
              new Promise<string>((resolve) => {
                resolveSuperseded = resolve;
              }),
          };
          const importBtn = wrapper.get<HTMLButtonElement>('.quiz-import-backup-btn').element;
          importBtn.focus();
          const input = wrapper.find('.quiz-import-file-input').element as HTMLInputElement;
          Object.defineProperty(input, 'files', {configurable: true, value: [slowFile3]});
          await wrapper.find('.quiz-import-file-input').trigger('change');

          await wrapper.find('.quiz-clear-all-btn').trigger('click');
          await nextTick();
          const confirmSubmit = wrapper.get<HTMLButtonElement>('.quiz-confirm-submit-btn').element;
          expect(document.activeElement).toBe(confirmSubmit);

          resolveSuperseded(jsonText);
          await Promise.resolve();
          await nextTick();
          await nextTick();
          expect(wrapper.find('.quiz-import-confirm-box').exists()).toBe(false);
          expect(document.activeElement).toBe(confirmSubmit);
          await wrapper.find('.quiz-confirm-cancel-btn').trigger('click');
          await nextTick();
        }
        await selectFile({size: jsonText.length, text: async () => jsonText});

        // Verify English preview labels and warning too.
        setLocale('en');
        await nextTick();
        expect(wrapper.find('[data-import-preview="wrongBook"]').text()).toBe('2 words (1 mastered)');
        expect(wrapper.find('.quiz-import-confirm-box').text()).toContain('unfinished round');
        setLocale('zh-CN');
        await nextTick();

        // 5. Cancel changes nothing and returns focus to the Import button.
        await wrapper.find('.quiz-import-confirm-cancel-btn').trigger('click');
        await nextTick();
        expect(onImportBackup).not.toHaveBeenCalled();
        expect(wrapper.find('.quiz-import-confirm-box').exists()).toBe(false);
        expect(document.activeElement).toBe(wrapper.find('.quiz-import-backup-btn').element);

        // 6. Confirm with write failure shows error banner.
        nextImportResult = 'failed';
        await selectFile({size: jsonText.length, text: async () => jsonText});
        await wrapper.find('.quiz-import-confirm-submit-btn').trigger('click');
        await nextTick();
        expect(onImportBackup).toHaveBeenCalledTimes(1);
        expect(wrapper.find('.quiz-backup-banner').attributes('role')).toBe('alert');
        expect(wrapper.find('.quiz-backup-banner').text()).toContain('写入本地存储失败');

        // 7. Confirm with ok shows success banner in both locales and zero inline styles.
        nextImportResult = 'ok';
        await selectFile({size: jsonText.length, text: async () => jsonText});
        await wrapper.find('.quiz-import-confirm-submit-btn').trigger('click');
        await nextTick();
        expect(onImportBackup).toHaveBeenCalledTimes(2);
        expect(wrapper.find('.quiz-backup-banner').text()).toContain('备份导入成功');
        setLocale('en');
        await nextTick();
        expect(wrapper.find('.quiz-backup-banner').text()).toContain('Backup imported');
        expect(wrapper.findAll('[style]')).toHaveLength(0);
      } finally {
        wrapper.unmount();
      }
    });

    it('renders word-list chips in Summary and History for tagged random rounds only, while untagged and review rounds omit them', async () => {
      const taggedSummary: QuizSessionSummary = {
        sessionId: 'sess-tag-1',
        source: 'random',
        mode: 'en-zh',
        diff: 3,
        tag: 'cet4',
        total: 10,
        correct: 9,
        durationMs: 40_000,
        completedAt: '2026-12-14T15:00:00.000Z',
        wrongWords: [],
      };
      const summaryWrap = mount(QuizSummary, {
        props: {
          summary: taggedSummary,
          canRetryWrong: false,
          hasActiveWrongWords: false,
        },
      });
      expect(summaryWrap.find('[data-summary-chip="tag"]').text()).toBe('词表：四级');
      setLocale('en');
      await nextTick();
      expect(summaryWrap.find('[data-summary-chip="tag"]').text()).toBe('Word list: CET-4');
      setLocale('zh-CN');
      await nextTick();
      summaryWrap.unmount();

      // History with tagged random, untagged random, and review rounds.
      const historyWithTag: QuizHistoryData = {
        ...makeFixtureHistory(),
        recentSessions: [
          taggedSummary,
          {
            sessionId: 'sess-untagged',
            source: 'random',
            mode: 'en-zh',
            diff: 2,
            total: 10,
            correct: 7,
            durationMs: 30_000,
            completedAt: '2026-12-14T14:00:00.000Z',
            wrongWords: [],
          },
          {
            sessionId: 'sess-review',
            source: 'review',
            mode: 'mixed',
            diff: 0,
            total: 5,
            correct: 5,
            durationMs: 20_000,
            completedAt: '2026-12-14T13:00:00.000Z',
            wrongWords: [],
          },
        ],
      };
      const histWrap = mount(QuizHistoryPanel, {
        props: {
          history: historyWithTag,
          onClearHistory: () => 'ok',
          onClearAllData: () => 'ok',
        },
      });
      const items = histWrap.findAll('.quiz-recent-item');
      expect(items[0]!.find('[data-recent-chip="tag"]').text()).toBe('词表：四级');
      expect(items[1]!.find('[data-recent-chip="tag"]').exists()).toBe(false);
      expect(items[2]!.find('[data-recent-chip="tag"]').exists()).toBe(false);
      setLocale('en');
      await nextTick();
      expect(items[0]!.find('[data-recent-chip="tag"]').text()).toBe('Word list: CET-4');
      histWrap.unmount();
    });

    it('handles partial rollback error, export-too-large error, and latest-wins async import reads (clearing prior preview)', async () => {
      const fixedNow = () => new Date(2026, 11, 14, 15, 30, 0);
      const makeEnvelopeJson = (word: string) => {
        const s = createQuizStorage({storage: null, now: fixedNow});
        s.recordWrong({
          word,
          id: 1,
          datasetVersion: 42,
          diff: 2,
          senses: [{pos: 'n', zh: '词义', en: 'meaning'}],
        });
        return JSON.stringify(buildQuizBackupEnvelope(s.exportSnapshot(), {now: fixedNow}));
      };

      const json1 = makeEnvelopeJson('first-word');
      const json2 = makeEnvelopeJson('second-word');
      let exportRes: 'ok' | 'too-large' | 'failed' = 'too-large';
      let importRes: QuizImportResult = 'partial';

      const wrapper = mount(QuizHistoryPanel, {
        props: {
          history: makeEmptyHistory(),
          onClearHistory: () => 'ok',
          onClearAllData: () => 'ok',
          onExportBackup: () => exportRes,
          onImportBackup: () => importRes,
          now: fixedNow,
        },
        attachTo: document.body,
      });

      const pickFile = async (file: {size: number; text: () => Promise<string>}) => {
        const input = wrapper.find('.quiz-import-file-input').element as HTMLInputElement;
        Object.defineProperty(input, 'files', {configurable: true, value: [file]});
        await wrapper.find('.quiz-import-file-input').trigger('change');
        await Promise.resolve();
        await nextTick();
      };

      try {
        // 1. Export exceeding 2 MiB shows localized error alert in both locales.
        await wrapper.find('.quiz-export-backup-btn').trigger('click');
        await nextTick();
        expect(wrapper.find('.quiz-backup-banner').attributes('role')).toBe('alert');
        expect(wrapper.find('.quiz-backup-banner').text()).toContain('2 MiB');
        setLocale('en');
        await nextTick();
        expect(wrapper.find('.quiz-backup-banner').text()).toContain('2 MiB');
        setLocale('zh-CN');
        await nextTick();

        // 2. Partial rollback failure displays honest warning (not "your data was kept") in both locales.
        await pickFile({size: json1.length, text: async () => json1});
        await nextTick();
        expect(wrapper.find('.quiz-import-confirm-box').exists()).toBe(true);
        await wrapper.find('.quiz-import-confirm-submit-btn').trigger('click');
        await nextTick();
        expect(wrapper.find('.quiz-backup-banner').text()).toContain('部分原有数据未能恢复');
        expect(wrapper.find('.quiz-backup-banner').text()).not.toContain('原有数据已保留');
        setLocale('en');
        await nextTick();
        expect(wrapper.find('.quiz-backup-banner').text()).toContain('could not be restored');
        expect(wrapper.find('.quiz-backup-banner').text()).not.toContain('existing data was kept');
        setLocale('zh-CN');
        await nextTick();

        // 3. Latest-wins file reads: open preview with file A, then start slow file B -> preview clears while loading;
        // pick fast file C -> file C wins, and slow file B resolving later is ignored.
        exportRes = 'ok';
        importRes = 'ok';
        await pickFile({size: json1.length, text: async () => json1});
        await nextTick();
        expect(wrapper.find('.quiz-import-confirm-box').exists()).toBe(true);

        let resolveSlow!: (v: string) => void;
        const slowPromise = new Promise<string>((r) => {
          resolveSlow = r;
        });
        await pickFile({size: json1.length, text: () => slowPromise});
        // Previous preview cleared immediately while slow file is loading.
        expect(wrapper.find('.quiz-import-confirm-box').exists()).toBe(false);

        // Pick fast invalid file -> shows error immediately.
        await pickFile({size: 10, text: async () => '{bad'});
        await nextTick();
        expect(wrapper.find('.quiz-backup-banner').text()).toContain('无法解析');

        // Late resolution of the older slow valid file must be ignored (must not overwrite banner with stale preview).
        resolveSlow(json2);
        await Promise.resolve();
        await nextTick();
        await nextTick();
        expect(wrapper.find('.quiz-import-confirm-box').exists()).toBe(false);
        expect(wrapper.find('.quiz-backup-banner').text()).toContain('无法解析');
      } finally {
        wrapper.unmount();
      }
    });

    it('blocks repeated Enter and Space keydowns on every history and wrong-book confirmation submit button while keeping focus targets', async () => {
      const dispatchKey = (el: Element, key: string, repeat: boolean): KeyboardEvent => {
        const event = new KeyboardEvent('keydown', {
          key,
          repeat,
          bubbles: true,
          cancelable: true,
        });
        el.dispatchEvent(event);
        return event;
      };

      // 1. QuizHistoryPanel: clear history, clear all, and import backup confirmations.
      const historyWrapper = mount(QuizHistoryPanel, {
        attachTo: document.body,
        props: {
          history: makeFixtureHistory(),
          onClearHistory: vi.fn(() => 'ok' as const),
          onClearAllData: vi.fn(() => 'ok' as const),
          onImportBackup: vi.fn(() => 'ok' as const),
          now: () => new Date('2026-12-14T12:00:00.000Z'),
        },
      });
      try {
        // Clear history
        await historyWrapper.find('.quiz-clear-history-btn').trigger('click');
        await nextTick();
        const clearHistSubmit = historyWrapper.find('.quiz-confirm-submit-btn').element;
        expect(document.activeElement).toBe(clearHistSubmit);
        expect(dispatchKey(clearHistSubmit, 'Enter', true).defaultPrevented).toBe(true);
        expect(dispatchKey(clearHistSubmit, ' ', true).defaultPrevented).toBe(true);
        expect(dispatchKey(clearHistSubmit, 'Enter', false).defaultPrevented).toBe(false);
        await historyWrapper.find('.quiz-confirm-cancel-btn').trigger('click');
        await nextTick();

        // Clear all
        await historyWrapper.find('.quiz-clear-all-btn').trigger('click');
        await nextTick();
        const clearAllSubmit = historyWrapper.find('.quiz-confirm-submit-btn').element;
        expect(document.activeElement).toBe(clearAllSubmit);
        expect(dispatchKey(clearAllSubmit, 'Enter', true).defaultPrevented).toBe(true);
        expect(dispatchKey(clearAllSubmit, ' ', true).defaultPrevented).toBe(true);
        expect(dispatchKey(clearAllSubmit, 'Enter', false).defaultPrevented).toBe(false);
        await historyWrapper.find('.quiz-confirm-cancel-btn').trigger('click');
        await nextTick();

        // Import backup (keeps focus on Cancel, blocks repeated Enter/Space on Submit)
        const fixedNow = () => new Date('2026-12-14T12:00:00.000Z');
        const json = JSON.stringify(
          buildQuizBackupEnvelope(
            createQuizStorage({storage: null, now: fixedNow}).exportSnapshot(),
            {now: fixedNow},
          ),
        );
        historyWrapper.get<HTMLButtonElement>('.quiz-import-backup-btn').element.focus();
        const inputEl = historyWrapper.find('.quiz-import-file-input').element as HTMLInputElement;
        Object.defineProperty(inputEl, 'files', {
          configurable: true,
          value: [{size: json.length, text: async () => json}],
        });
        inputEl.dispatchEvent(new Event('change'));
        await Promise.resolve();
        await Promise.resolve();
        await nextTick();
        await nextTick();
        expect(document.activeElement).toBe(
          historyWrapper.find('.quiz-import-confirm-cancel-btn').element,
        );
        const importSubmit = historyWrapper.find('.quiz-import-confirm-submit-btn').element;
        expect(dispatchKey(importSubmit, 'Enter', true).defaultPrevented).toBe(true);
        expect(dispatchKey(importSubmit, ' ', true).defaultPrevented).toBe(true);
        expect(dispatchKey(importSubmit, 'Enter', false).defaultPrevented).toBe(false);
      } finally {
        historyWrapper.unmount();
      }

      // 2. QuizWrongBook: delete word confirmation.
      const wrongBookWrapper = mount(QuizWrongBook, {
        attachTo: document.body,
        props: {
          wrongBook: {entries: {harbor: makeWrongEntry({word: 'harbor'})}},
          roundSize: 10,
          onClearMastered: vi.fn(() => 'ok' as const),
        },
      });
      try {
        await wrongBookWrapper.find('.quiz-wrongbook-delete-btn').trigger('click');
        await nextTick();
        const deleteSubmit = wrongBookWrapper.find('.quiz-wrongbook-confirm-delete-btn').element;
        expect(document.activeElement).toBe(deleteSubmit);
        expect(dispatchKey(deleteSubmit, 'Enter', true).defaultPrevented).toBe(true);
        expect(dispatchKey(deleteSubmit, ' ', true).defaultPrevented).toBe(true);
        expect(dispatchKey(deleteSubmit, 'Enter', false).defaultPrevented).toBe(false);
      } finally {
        wrongBookWrapper.unmount();
      }
    });

    it('renders manually added 0-miss entries, paused entries under All only, safe sorting, and updated empty-book copy in both locales', async () => {
      const manualEntry: WrongBookEntry = {
        word: 'serendipity',
        id: 201,
        datasetVersion: 42,
        diff: 4,
        cefr: 'C1',
        senses: [{pos: 'n', zh: '机缘巧合'}],
        wrongCount: 0,
        correctStreak: 0,
        status: 'active',
        lastSeenAt: '2026-12-15T10:00:00.000Z',
        updatedAt: '2026-12-15T10:00:00.000Z',
      };
      const missedEntry = makeWrongEntry({
        word: 'harbor',
        wrongCount: 3,
        correctStreak: 0,
        lastWrongAt: '2026-12-14T10:00:00.000Z',
        updatedAt: '2026-12-14T10:00:00.000Z',
      });
      const pausedEntry = makeWrongEntry({
        word: 'meadow',
        wrongCount: 2,
        correctStreak: 1,
        status: 'active',
        paused: true,
        lastWrongAt: '2026-12-13T10:00:00.000Z',
        updatedAt: '2026-12-13T10:00:00.000Z',
      });

      const wrapper = mount(QuizWrongBook, {
        attachTo: document.body,
        props: {
          wrongBook: {
            entries: {
              serendipity: manualEntry,
              harbor: missedEntry,
              meadow: pausedEntry,
            },
          },
          roundSize: 10,
          onClearMastered: vi.fn(() => 'ok' as const),
        },
      });
      try {
        // Filter counts: Active=2 (serendipity + harbor), Mastered=0, All=3 (includes paused meadow).
        expect(wrapper.find('.quiz-filter-btn[data-filter="active"]').text()).toContain('2');
        expect(wrapper.find('.quiz-filter-btn[data-filter="mastered"]').text()).toContain('0');
        expect(wrapper.find('.quiz-filter-btn[data-filter="all"]').text()).toContain('3');
        expect(
          (wrapper.find('.quiz-wrongbook-clear-mastered-btn').element as HTMLButtonElement).disabled,
        ).toBe(true);

        // Default "recent" sort: manual entry (Dec 15) first, missed entry (Dec 14) second, paused hidden.
        expect(wrapper.findAll('.quiz-wrongbook-word').map((el) => el.text())).toEqual([
          'serendipity',
          'harbor',
        ]);

        // Manual entry displays "手动加入" / "Added manually" with NO "Missed 0×" or "Last missed" date.
        const manualCard = wrapper.find('[data-entry-word="serendipity"]');
        expect(manualCard.find('.quiz-wrongbook-manual-added').text()).toBe('手动加入');
        expect(manualCard.find('.quiz-wrongbook-wrong-count').exists()).toBe(false);
        expect(manualCard.find('.quiz-wrongbook-last-missed').exists()).toBe(false);

        // "Most missed" sort puts words without a miss strictly last.
        await wrapper.find('#quiz-wrongbook-sort-select').setValue('frequent');
        expect(wrapper.findAll('.quiz-wrongbook-word').map((el) => el.text())).toEqual([
          'harbor',
          'serendipity',
        ]);

        // Paused entry is visible under "All" with paused badge and Put-back button.
        await wrapper.find('.quiz-filter-btn[data-filter="all"]').trigger('click');
        const pausedCard = wrapper.find('[data-entry-word="meadow"]');
        expect(pausedCard.exists()).toBe(true);
        expect(pausedCard.find('.quiz-status-badge').classes()).toContain('is-paused');
        expect(pausedCard.find('.quiz-status-badge').text()).toBe('已移出待练');
        expect(pausedCard.find('.quiz-wrongbook-requeue-btn').text()).toBe('重新加入待练');

        // English labels check.
        setLocale('en');
        await nextTick();
        expect(manualCard.find('.quiz-wrongbook-manual-added').text()).toBe('Added manually');
        expect(pausedCard.find('.quiz-status-badge').text()).toBe('Not in practice');
        expect(pausedCard.find('.quiz-wrongbook-requeue-btn').text()).toBe('Put back in practice');

        // Clicking Put back in practice emits restore-active.
        await pausedCard.find('.quiz-wrongbook-requeue-btn').trigger('click');
        expect(wrapper.emitted('restore-active')).toEqual([['meadow']]);

        // When only paused entries exist, Active filter shows paused-aware empty body (not "all mastered") and disables Practice.
        await wrapper.setProps({wrongBook: {entries: {meadow: pausedEntry}}});
        await wrapper.find('.quiz-filter-btn[data-filter="active"]').trigger('click');
        expect(
          (wrapper.find('.quiz-wrongbook-practice-btn').element as HTMLButtonElement).disabled,
        ).toBe(true);
        expect(wrapper.find('.quiz-wrongbook-empty-filter').text()).toContain('removed from practice');
        setLocale('zh-CN');
        await nextTick();
        expect(wrapper.find('.quiz-wrongbook-empty-filter').text()).toContain('已移出待练');

        // Empty word book body mentions manually added Practice words in both locales.
        await wrapper.setProps({wrongBook: {entries: {}}});
        expect(wrapper.find('.quiz-wrongbook-empty').text()).toContain('手动加入');
        setLocale('en');
        await nextTick();
        expect(wrapper.find('.quiz-wrongbook-empty').text()).toContain('Practice');
      } finally {
        wrapper.unmount();
      }
    });

    it('interleaves manually added words with missed words in selectPracticeWords so manual words never starve and excludes paused entries', () => {
      const entries: Record<string, WrongBookEntry> = {};
      // 15 missed words (wrongCount 1..15, streak 0)
      for (let i = 1; i <= 15; i += 1) {
        entries[`missed-${i}`] = makeWrongEntry({
          word: `missed-${i}`,
          wrongCount: i,
          correctStreak: 0,
          lastSeenAt: `2026-12-${String(i).padStart(2, '0')}T10:00:00.000Z`,
        });
      }
      // 3 manually added words (wrongCount 0, streak 0)
      for (let i = 1; i <= 3; i += 1) {
        entries[`manual-${i}`] = {
          word: `manual-${i}`,
          id: 500 + i,
          datasetVersion: 42,
          diff: 3,
          senses: [{pos: 'n', zh: '手动'}],
          wrongCount: 0,
          correctStreak: 0,
          status: 'active',
          lastSeenAt: `2026-12-${String(i).padStart(2, '0')}T08:00:00.000Z`,
          updatedAt: `2026-12-${String(i).padStart(2, '0')}T08:00:00.000Z`,
        };
      }
      // Paused and mastered entries must never be selected.
      entries['paused-high'] = makeWrongEntry({
        word: 'paused-high',
        wrongCount: 99,
        correctStreak: 0,
        status: 'active',
        paused: true,
      });
      entries['mastered-high'] = makeWrongEntry({
        word: 'mastered-high',
        wrongCount: 99,
        correctStreak: 2,
        status: 'mastered',
      });

      const picked10 = selectPracticeWords(entries, 10);
      expect(picked10).toEqual([
        'missed-15',
        'manual-1',
        'missed-14',
        'manual-2',
        'missed-13',
        'manual-3',
        'missed-12',
        'missed-11',
        'missed-10',
        'missed-9',
      ]);
      expect(picked10).not.toContain('paused-high');
      expect(picked10).not.toContain('mastered-high');

      // When both queues exceed limit (15 missed + 10 manual, limit 10), each gets 5 balanced slots.
      for (let i = 4; i <= 10; i += 1) {
        entries[`manual-${i}`] = {
          word: `manual-${i}`,
          id: 500 + i,
          datasetVersion: 42,
          diff: 3,
          senses: [{pos: 'n', zh: '手动'}],
          wrongCount: 0,
          correctStreak: 0,
          status: 'active',
          lastSeenAt: `2026-12-${String(i).padStart(2, '0')}T08:00:00.000Z`,
          updatedAt: `2026-12-${String(i).padStart(2, '0')}T08:00:00.000Z`,
        };
      }
      expect(selectPracticeWords(entries, 10)).toEqual([
        'missed-15',
        'manual-1',
        'missed-14',
        'manual-2',
        'missed-13',
        'manual-3',
        'missed-12',
        'manual-4',
        'missed-11',
        'manual-5',
      ]);

      // Untested (streak 0) manual words precede partially mastered (streak 1) missed words.
      const mixedStreak: Record<string, WrongBookEntry> = {
        mStreak1: makeWrongEntry({word: 'mStreak1', wrongCount: 5, correctStreak: 1}),
        uStreak0: {
          word: 'uStreak0',
          id: 900,
          datasetVersion: 42,
          diff: 3,
          senses: [],
          wrongCount: 0,
          correctStreak: 0,
          status: 'active',
          lastSeenAt: '2026-12-15T08:00:00.000Z',
          updatedAt: '2026-12-15T08:00:00.000Z',
        },
      };
      expect(selectPracticeWords(mixedStreak, 2)).toEqual(['uStreak0', 'mStreak1']);
    });
  });
});
