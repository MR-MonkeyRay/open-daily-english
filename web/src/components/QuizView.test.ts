/**
 * @fileoverview Component tests for QuizView, QuizSetupPanel, QuizArena,
 * QuizOptionDetail, QuizSummary, QuizWrongBook, and QuizHistoryPanel: setup &
 * prefs persistence, EN->ZH and ZH->EN rendering, mouse & keyboard
 * answering/reveal/expand/next/focus, input key guard, notices, errors & retry,
 * resume card, storage degradation notices, word-link click interception,
 * expansion survival across unmount, wrong-book practice handoff, and CSP.
 */

import {flushPromises, mount} from '@vue/test-utils';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {nextTick} from 'vue';
import randomFixture from '../../../api/examples/quiz-random.json';
import reviewFixture from '../../../api/examples/quiz-review.json';
import {initLocalePreference, LOCALE_STORAGE_KEY, setLocale} from '../composables/i18n';
import type {QuizApiResult} from '../composables/quiz_api';
import {buildQuizBackupEnvelope} from '../composables/quiz_backup';
import {
  createQuizSession,
  type FetchQuizPageFn,
  type FetchQuizReviewFn,
} from '../composables/quiz_session';
import {
  createQuizStorage,
  QUIZ_SCHEMA_VERSION,
  QUIZ_STORAGE_KEYS,
} from '../composables/quiz_storage';
import {
  createSpeechController,
  type SpeechSynthesisLike,
  type SpeechUtteranceCtor,
} from '../composables/speech';
import {keyedMessage, rawMessage} from '../composables/ui_message';
import type {
  QuizEnvelope,
  QuizMeta,
  QuizOption,
  QuizQuestion,
  QuizRandomData,
  QuizReviewData,
} from '../quiz_types';
import QuizView from './QuizView.vue';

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

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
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

function makeLongLabelQuestion(): QuizQuestion {
  const longLabel = '运气, 签, 抽签, 份额, 许多, 一堆, 命运, 场地';
  const answerOpt: QuizOption = {
    id: 5001,
    word: 'lot',
    label: longLabel,
    label_pos: 'n',
    label_sense_index: 1,
    diff: 1,
    cefr: 'A1',
    cefr_source: 'cefrj',
    ipa: {uk: '/lɒt/', us: '/lɑːt/'},
    senses: [
      {pos: 'pron', zh: '大量；许多', en: 'a large number or amount'},
      {pos: 'n', zh: longLabel, en: 'a person’s luck or situation in life'},
    ],
  };
  const d = (id: number, word: string, zh: string): QuizOption => ({
    id,
    word,
    label: zh,
    label_pos: 'n',
    label_sense_index: 0,
    diff: 1,
    cefr: 'A1',
    senses: [{pos: 'n', zh, en: `${word} definition`}],
  });
  return {
    prompt: {
      id: 5001,
      word: 'lot',
      pos: 'n',
      diff: 1,
      cefr: 'A1',
      cefr_source: 'cefrj',
      ipa: {uk: '/lɒt/', us: '/lɑːt/'},
    },
    options: [
      d(5002, 'portion', '部分；一份'),
      answerOpt,
      d(5003, 'chance', '机会；可能性'),
      d(5004, 'crowd', '人群；群众'),
    ],
    answer_id: 5001,
  };
}

function makeRandomFixtureOk(): QuizApiResult<QuizRandomData> {
  const f = cloneJson(randomFixture as unknown as QuizEnvelope<QuizRandomData>);
  f.data.page.next_offset = null;
  f.data.page.candidate_total = 2;
  f.data.page.skipped = 0;
  return {
    kind: 'ok',
    data: f.data,
    meta: f.meta,
  };
}

describe('QuizView.vue', () => {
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

  it('completes setup -> start -> click & key answer -> reveal marks -> expand/collapse -> Enter next with prompt focus & CSP compliance', async () => {
    const backend = createMemoryStorage();
    const storage = createQuizStorage({storage: backend});
    const fetchPage = vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk());
    const engine = createQuizSession({
      storage,
      fetchPage,
      now: () => new Date('2026-12-14T08:00:00.000Z'),
      random: () => 0.1,
    });

    const wrapper = mount(QuizView, {
      attachTo: document.body,
      props: {tab: 'start', session: engine, storage},
    });

    try {
      // 1. Setup panel persists difficulty, mode, and round size choices into storage prefs.
      expect(wrapper.find('.quiz-setup-panel').exists()).toBe(true);
      await wrapper.find('.quiz-diff-pill[data-quiz-diff="3"]').trigger('click');
      await wrapper.find('.quiz-choice-pill[data-quiz-mode="en-zh"]').trigger('click');
      await wrapper.find('.quiz-choice-pill[data-quiz-size="20"]').trigger('click');
      expect(storage.prefs.value).toMatchObject({diff: 3, mode: 'en-zh', roundSize: 20});

      // 2. Start random round -> renders EN->ZH prompt with US IPA first, then UK, pos, and CEFR pill.
      await wrapper.find('.quiz-start-btn').trigger('click');
      await flushPromises();

      expect(wrapper.find('.quiz-prompt-word').text()).toBe('harbor');
      expect(wrapper.find('.quiz-pos-tag').text()).toBe('n');
      expect(wrapper.find('.meta-badge[data-cefr="B1"]').text()).toBe('B1');
      const ipaRegions = wrapper.findAll('.quiz-prompt-card .ipa-region').map((el) => el.text());
      expect(ipaRegions).toEqual(['US', 'UK']);

      const optionBtns = wrapper.findAll('.quiz-option-btn');
      expect(optionBtns).toHaveLength(4);
      expect(optionBtns[0]!.text()).toContain('草地；牧场');
      expect(optionBtns[0]!.find('.quiz-option-pos').text()).toBe('n');

      // 3. Answer Q1 WRONG by clicking option 1 (meadow, id=22507; answer is harbor, id=10421).
      await optionBtns[0]!.trigger('click');
      await nextTick();

      // Reveal marks: colour class + icon SVG + text label on both wrong pick and correct option.
      const cards = wrapper.findAll('.quiz-option-card');
      expect(cards[0]!.classes()).toContain('is-wrong');
      expect(cards[0]!.find('.quiz-option-badge.is-wrong').text()).toContain('你的选择');
      expect(cards[0]!.find('.quiz-option-badge.is-wrong svg').exists()).toBe(true);
      expect(cards[1]!.classes()).toContain('is-correct');
      expect(cards[1]!.find('.quiz-option-badge.is-correct').text()).toContain('正确答案');
      expect(cards[1]!.find('.quiz-option-badge.is-correct svg').exists()).toBe(true);

      // Live region announces the result politely.
      const liveRegion = wrapper.find('.quiz-live-region');
      expect(liveRegion.attributes('aria-live')).toBe('polite');
      expect(liveRegion.text()).toContain('回答错误');
      expect(liveRegion.text()).toContain('harbor');

      // Correct option (idx 1) and wrong pick (idx 0) start expanded; distractors (idx 2, 3) start collapsed.
      expect(cards[0]!.find('.quiz-option-detail').exists()).toBe(true);
      expect(cards[1]!.find('.quiz-option-detail').exists()).toBe(true);
      expect(cards[2]!.find('.quiz-option-detail').exists()).toBe(false);
      expect(cards[3]!.find('.quiz-option-detail').exists()).toBe(false);

      // Expanded detail lists all senses using .sense-list and highlights label_sense_index.
      const harborDetail = cards[1]!.find('.quiz-option-detail');
      expect(harborDetail.findAll('.sense-list .sense-item')).toHaveLength(2);
      expect(harborDetail.findAll('.sense-item')[0]!.classes()).toContain('is-tested-sense');
      expect(harborDetail.findAll('.sense-item')[0]!.find('.quiz-tested-sense-tag').text()).toBe(
        '本题考察义项',
      );
      expect(harborDetail.findAll('.sense-item')[1]!.classes()).not.toContain('is-tested-sense');

      // Keys 1-4 toggle expansion after reveal; click also toggles.
      window.dispatchEvent(new KeyboardEvent('keydown', {key: '3', cancelable: true}));
      await nextTick();
      expect(wrapper.findAll('.quiz-option-card')[2]!.find('.quiz-option-detail').exists()).toBe(true);

      await wrapper.findAll('.quiz-option-btn')[0]!.trigger('click');
      await nextTick();
      expect(wrapper.findAll('.quiz-option-card')[0]!.find('.quiz-option-detail').exists()).toBe(false);

      // Strict CSP check: no inline style attributes anywhere in QuizView.
      expect(wrapper.findAll('[style]')).toHaveLength(0);

      // 4. Press Enter -> advances to Q2 ('reluctant') and moves focus to the new prompt heading.
      window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', cancelable: true}));
      await flushPromises();
      await nextTick();

      const promptEl = wrapper.find('.quiz-prompt-focus').element as HTMLElement;
      expect(promptEl.textContent?.trim()).toBe('reluctant');
      expect(document.activeElement).toBe(promptEl);

      // 5. Answer Q2 CORRECT by pressing key '4' (reluctant is option index 3, label_sense_index=1).
      window.dispatchEvent(new KeyboardEvent('keydown', {key: '4', cancelable: true}));
      await nextTick();

      const q2Cards = wrapper.findAll('.quiz-option-card');
      expect(q2Cards[3]!.classes()).toContain('is-correct');
      expect(q2Cards[3]!.find('.quiz-option-badge.is-correct').text()).toContain('回答正确');
      // Only the correct option is expanded when answered right, and sense index 1 is highlighted!
      expect(q2Cards[0]!.find('.quiz-option-detail').exists()).toBe(false);
      expect(q2Cards[3]!.find('.quiz-option-detail').exists()).toBe(true);
      const relSenses = q2Cards[3]!.findAll('.sense-item');
      expect(relSenses).toHaveLength(2);
      expect(relSenses[0]!.classes()).not.toContain('is-tested-sense');
      expect(relSenses[1]!.classes()).toContain('is-tested-sense');
      expect(wrapper.find('.quiz-live-region').text()).toContain('回答正确');

      // 6. Press Enter after last question -> minimal summary with score + next round + retest wrong answers.
      window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', cancelable: true}));
      await flushPromises();
      await nextTick();

      expect(wrapper.find('.quiz-summary-card').exists()).toBe(true);
      expect(wrapper.find('.quiz-summary-score').text()).toContain('1 / 2');
      expect(wrapper.find('.quiz-summary-next-btn').exists()).toBe(true);
      expect(wrapper.find('.quiz-summary-retry-wrong-btn').exists()).toBe(true);
    } finally {
      wrapper.unmount();
    }
  });

  it('renders ZH->EN prompt with full long comma-list label and English option words', async () => {
    const backend = createMemoryStorage();
    const storage = createQuizStorage({storage: backend});
    storage.updatePrefs({diff: 1, mode: 'zh-en', roundSize: 10});

    const longQ = makeLongLabelQuestion();
    const fetchPage = vi.fn<FetchQuizPageFn>(async () => ({
      kind: 'ok',
      data: {
        questions: [longQ],
        page: {offset: 0, next_offset: null, candidate_total: 1, skipped: 0},
      },
      meta: makeMeta({count: 1}),
    }));
    const engine = createQuizSession({storage, fetchPage});
    await engine.startRandomRound();

    const wrapper = mount(QuizView, {
      props: {tab: 'start', session: engine, storage},
    });

    expect(wrapper.find('.quiz-prompt-zh').text()).toBe(
      '运气, 签, 抽签, 份额, 许多, 一堆, 命运, 场地',
    );
    expect(wrapper.find('.quiz-pos-tag').text()).toBe('n');
    expect(wrapper.findAll('.quiz-option-text').map((el) => el.text())).toEqual([
      'portion',
      'lot',
      'chance',
      'crowd',
    ]);
    // Options do not show label_pos chips in ZH->EN mode.
    expect(wrapper.findAll('.quiz-option-pos')).toHaveLength(0);
    wrapper.unmount();
  });

  it('ignores keyboard shortcuts while typing in inputs/editable elements or when on another sub-tab', async () => {
    const backend = createMemoryStorage();
    const storage = createQuizStorage({storage: backend});
    const fetchPage = vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk());
    const engine = createQuizSession({storage, fetchPage});
    await engine.startRandomRound();

    const externalInput = document.createElement('input');
    document.body.appendChild(externalInput);
    const wrapper = mount(QuizView, {
      attachTo: document.body,
      props: {tab: 'start', session: engine, storage},
    });

    try {
      // Typing '1' inside an <input> must NOT answer the question.
      externalInput.dispatchEvent(new KeyboardEvent('keydown', {key: '1', bubbles: true, cancelable: true}));
      await nextTick();
      expect(engine.phase.value).toBe('answering');

      // Switching to wrongbook sub-tab unmounts QuizArena so keys do not fire.
      await wrapper.setProps({tab: 'wrongbook'});
      window.dispatchEvent(new KeyboardEvent('keydown', {key: '1', cancelable: true}));
      await nextTick();
      expect(engine.phase.value).toBe('answering');

      // Returning to start tab re-enables keyboard answering; Enter inside <input> after reveal is also ignored.
      await wrapper.setProps({tab: 'start'});
      window.dispatchEvent(new KeyboardEvent('keydown', {key: '2', cancelable: true}));
      await nextTick();
      expect(engine.phase.value).toBe('revealed');

      externalInput.dispatchEvent(
        new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}),
      );
      await nextTick();
      expect(engine.phase.value).toBe('revealed');
      expect(engine.progress.value.index).toBe(0);
    } finally {
      wrapper.unmount();
      externalInput.remove();
    }
  });

  it('maps every notice and error code in both locales and retries cleanly on Retry click', async () => {
    const backend = createMemoryStorage();
    const storage = createQuizStorage({storage: backend});
    let pageCalls = 0;
    const fetchPage = vi.fn<FetchQuizPageFn>(async () => {
      pageCalls += 1;
      if (pageCalls === 1) {
        return {kind: 'not-ready'};
      }
      if (pageCalls === 2) {
        return {kind: 'rate-limited', retryAfter: '12', retryAfterSeconds: 12};
      }
      if (pageCalls === 3) {
        return {kind: 'error', message: keyedMessage('quiz.error.network')};
      }
      if (pageCalls === 4) {
        return {kind: 'error', status: 502, message: rawMessage('upstream unavailable')};
      }
      return makeRandomFixtureOk();
    });

    const fixtureReview = cloneJson(reviewFixture as unknown as QuizEnvelope<QuizReviewData>);
    const fetchReview = vi.fn<FetchQuizReviewFn>(async () => ({
      kind: 'ok',
      data: fixtureReview.data,
      meta: fixtureReview.meta,
    }));

    const engine = createQuizSession({storage, fetchPage, fetchReview});
    const wrapper = mount(QuizView, {
      props: {tab: 'start', session: engine, storage},
    });

    // 1. not-ready error -> Retry -> rate-limited -> Retry -> network -> Retry -> http-error -> Retry -> ok + deck-exhausted notice.
    await engine.startRandomRound();
    await nextTick();
    expect(wrapper.find('.quiz-error-card[role="alert"]').text()).toContain('词库正在准备中');

    await wrapper.find('.quiz-retry-btn').trigger('click');
    await flushPromises();
    expect(wrapper.find('.quiz-error-card').text()).toContain('12 秒');

    setLocale('en');
    await nextTick();
    expect(wrapper.find('.quiz-error-card').text()).toContain('12s');

    await wrapper.find('.quiz-retry-btn').trigger('click');
    await flushPromises();
    expect(wrapper.find('.quiz-error-card').text()).toContain("Can't reach the server");

    await wrapper.find('.quiz-retry-btn').trigger('click');
    await flushPromises();
    expect(wrapper.find('.quiz-error-card').text()).toContain('upstream unavailable');

    await wrapper.find('.quiz-retry-btn').trigger('click');
    await flushPromises();
    expect(wrapper.find('.quiz-arena').exists()).toBe(true);
    expect(wrapper.find('.quiz-session-notice').text()).toContain('finished this difficulty deck');

    // 2. review-unavailable notice lists words and localized reasons in both locales.
    await engine.startReviewRound(['harbor', 'Xerox', 'zyzzyvas', 'the']);
    await flushPromises();
    const enNotice = wrapper.find('.quiz-session-notice').text();
    expect(enNotice).toContain('Xerox (not in core quiz pool)');
    expect(enNotice).toContain('zyzzyvas (not found in dictionary)');
    expect(enNotice).toContain('the (not enough distractors)');

    setLocale('zh-CN');
    await nextTick();
    const zhNotice = wrapper.find('.quiz-session-notice').text();
    expect(zhNotice).toContain('Xerox（不在核心测验词库）');
    expect(zhNotice).toContain('zyzzyvas（词库未收录）');
    expect(zhNotice).toContain('the（干扰项不足）');

    // 3. revision-changed (0 answers -> fresh shuffle), revision-changed-mid-round (>=1 answer -> ends after loaded), and empty-pages-limit notices map cleanly.
    let revCall = 0;
    const engineRev = createQuizSession({
      storage,
      fetchPage: vi.fn<FetchQuizPageFn>(async () => {
        revCall += 1;
        if (revCall === 1) {
          return {
            kind: 'ok',
            data: {
              questions: [makeLongLabelQuestion()],
              page: {offset: 0, next_offset: 1, candidate_total: 100, skipped: 0},
            },
            meta: makeMeta({count: 1}),
          };
        }
        if (revCall === 2) {
          return {kind: 'revision-changed'};
        }
        return {
          kind: 'ok',
          data: {
            questions: [makeLongLabelQuestion()],
            page: {offset: 0, next_offset: null, candidate_total: 1, skipped: 0},
          },
          meta: makeMeta({count: 1, revision: 'q1.43', dataset_version: 43}),
        };
      }),
    });
    const wrapperRev = mount(QuizView, {
      props: {tab: 'start', session: engineRev, storage},
    });
    await engineRev.startRandomRound();
    await flushPromises();
    expect(wrapperRev.find('.quiz-session-notice').text()).toContain('当前难度词库已全部抽完');
    wrapperRev.unmount();

    // Mid-round 409 after answering Q0 maps revision-changed-mid-round in both locales.
    let midCall = 0;
    const engineMid = createQuizSession({
      storage,
      fetchPage: vi.fn<FetchQuizPageFn>(async () => {
        midCall += 1;
        if (midCall === 1) {
          const f = cloneJson(randomFixture as unknown as QuizEnvelope<QuizRandomData>);
          const four = [
            f.data.questions[0]!,
            f.data.questions[1]!,
            makeLongLabelQuestion(),
            {
              ...makeLongLabelQuestion(),
              prompt: {...makeLongLabelQuestion().prompt, id: 5099, word: 'extra'},
              options: makeLongLabelQuestion().options.map((o) =>
                o.id === 5001 ? {...o, id: 5099, word: 'extra'} : o,
              ),
              answer_id: 5099,
            },
          ];
          return {
            kind: 'ok',
            data: {
              questions: four,
              page: {offset: 0, next_offset: 4, candidate_total: 100, skipped: 0},
            },
            meta: makeMeta({count: 4}),
          };
        }
        return {kind: 'revision-changed'};
      }),
    });
    const wrapperMid = mount(QuizView, {
      props: {tab: 'start', session: engineMid, storage},
    });
    await engineMid.startRandomRound();
    engineMid.answer(engineMid.currentQuestion.value!.answer_id);
    await flushPromises();
    expect(wrapperMid.find('.quiz-session-notice').text()).toContain(
      '词库数据已更新，本轮将在已加载的题目答完后结束。',
    );
    setLocale('en');
    await nextTick();
    expect(wrapperMid.find('.quiz-session-notice').text()).toContain(
      'The dataset was updated, so this round ends after the questions already loaded.',
    );
    setLocale('zh-CN');
    wrapperMid.unmount();

    const engineEmpty = createQuizSession({
      storage,
      fetchPage: vi.fn<FetchQuizPageFn>(async (req) => ({
        kind: 'ok',
        data: {
          questions: [],
          page: {offset: req.offset, next_offset: req.offset + req.count, candidate_total: 9999, skipped: req.count},
        },
        meta: makeMeta(),
      })),
    });
    const wrapperEmpty = mount(QuizView, {
      props: {tab: 'start', session: engineEmpty, storage},
    });
    await engineEmpty.startRandomRound();
    await flushPromises();
    expect(wrapperEmpty.find('.quiz-session-notice').text()).toContain('连续多页无可用题目');
    wrapperEmpty.unmount();

    wrapper.unmount();
  });

  it('shows the resume card with source/difficulty/progress, explicit discard-and-start label, and supports Resume and Discard', async () => {
    const backend = createMemoryStorage();
    const storage1 = createQuizStorage({storage: backend});
    storage1.updatePrefs({diff: 3, mode: 'en-zh', roundSize: 10});

    const fetchPage = vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk());
    const engine1 = createQuizSession({storage: storage1, fetchPage});
    await engine1.startRandomRound();
    engine1.answer(10421); // answered 1 of 2
    engine1.dispose();

    // Fresh engine on same backend exposes resumable session without auto-starting.
    const storage2 = createQuizStorage({storage: backend});
    const engine2 = createQuizSession({storage: storage2, fetchPage});
    const wrapper = mount(QuizView, {
      props: {tab: 'start', session: engine2, storage: storage2},
    });

    const resumeCard = wrapper.find('.quiz-resume-card');
    expect(resumeCard.exists()).toBe(true);
    expect(resumeCard.text()).toContain('随机测验');
    expect(resumeCard.text()).toContain('B1');
    expect(resumeCard.text()).toContain('已答 1/2 题');
    // Start button explicitly states that starting a new round discards saved progress.
    expect(wrapper.find('.quiz-start-btn').text()).toContain('放弃上次进度并开始新测验');

    // Resume restores revealed state on Q1.
    await wrapper.find('.quiz-resume-continue-btn').trigger('click');
    await flushPromises();
    expect(engine2.phase.value).toBe('revealed');
    expect(wrapper.find('.quiz-prompt-word').text()).toBe('harbor');
    wrapper.unmount();

    // Fresh engine + Discard clears stored session and hides resume card.
    const storage3 = createQuizStorage({storage: backend});
    const engine3 = createQuizSession({storage: storage3, fetchPage});
    const wrapper3 = mount(QuizView, {
      props: {tab: 'start', session: engine3, storage: storage3},
    });
    expect(wrapper3.find('.quiz-resume-card').exists()).toBe(true);
    await wrapper3.find('.quiz-resume-discard-btn').trigger('click');
    await nextTick();
    expect(wrapper3.find('.quiz-resume-card').exists()).toBe(false);
    expect(storage3.session.value).toBeNull();
    expect(wrapper3.find('.quiz-start-btn').text()).toBe('开始测验');
    wrapper3.unmount();
  });

  it('displays persistent storage notices in memory and readonly storage modes', async () => {
    // 1. memory mode (storage: null)
    const memStorage = createQuizStorage({storage: null});
    const memEngine = createQuizSession({storage: memStorage});
    const memWrapper = mount(QuizView, {
      props: {tab: 'start', session: memEngine, storage: memStorage},
    });
    expect(memWrapper.find('.quiz-storage-notice').text()).toContain('本地存储不可用');
    setLocale('en');
    await nextTick();
    expect(memWrapper.find('.quiz-storage-notice').text()).toContain('Local storage is unavailable');
    memWrapper.unmount();

    // 2. readonly mode (future schemaVersion)
    setLocale('zh-CN');
    const backend = createMemoryStorage();
    backend.setItem(
      QUIZ_STORAGE_KEYS.prefs,
      JSON.stringify({
        schemaVersion: QUIZ_SCHEMA_VERSION + 1,
        updatedAt: '2027-01-01T00:00:00.000Z',
        data: {mode: 'en-zh', diff: 0, roundSize: 10, decks: {}},
      }),
    );
    const roStorage = createQuizStorage({storage: backend});
    const roEngine = createQuizSession({storage: roStorage});
    const roWrapper = mount(QuizView, {
      props: {tab: 'start', session: roEngine, storage: roStorage},
    });
    expect(roWrapper.find('.quiz-storage-notice').text()).toContain('更高版本');
    setLocale('en');
    await nextTick();
    expect(roWrapper.find('.quiz-storage-notice').text()).toContain('newer version is protected');
    roWrapper.unmount();
  });

  it('intercepts plain clicks on word links to emit open-word, lets modified clicks fall through, and preserves expansions across unmount/remount', async () => {
    const backend = createMemoryStorage();
    const storage = createQuizStorage({storage: backend});
    const fetchPage = vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk());
    const engine = createQuizSession({storage, fetchPage});
    await engine.startRandomRound();
    engine.answer(22507); // pick meadow (wrong), answer harbor

    const wrapper = mount(QuizView, {
      props: {tab: 'start', session: engine, storage},
    });

    // Expand option #3 ('corridor') so we can also verify expansion survival across unmount/remount.
    await wrapper.findAll('.quiz-option-btn')[2]!.trigger('click');
    await nextTick();
    expect(wrapper.findAll('.quiz-option-card')[2]!.find('.quiz-option-detail').exists()).toBe(true);

    const meadowLink = wrapper.findAll('.quiz-option-entry-link')[0]!;
    expect(meadowLink.attributes('href')).toBe('/?view=explore&word=meadow');

    // Modified and middle clicks must NOT be intercepted.
    for (const init of [
      {button: 0, ctrlKey: true},
      {button: 0, metaKey: true},
      {button: 0, shiftKey: true},
      {button: 0, altKey: true},
      {button: 1},
    ]) {
      const ev = new MouseEvent('click', {bubbles: true, cancelable: true, ...init});
      meadowLink.element.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(false);
    }
    expect(wrapper.emitted('open-word')).toBeUndefined();

    // Plain primary click prevents default and emits open-word with tab, 1-based index & round total.
    const plainEv = new MouseEvent('click', {bubbles: true, cancelable: true, button: 0});
    meadowLink.element.dispatchEvent(plainEv);
    expect(plainEv.defaultPrevented).toBe(true);
    expect(wrapper.emitted('open-word')).toEqual([
      [{word: 'meadow', tab: 'start', index: 1, total: 2}],
    ]);

    // Unmount QuizView (without disposing engine!) and remount -> exact phase, question, and custom expansions survive.
    wrapper.unmount();
    const remounted = mount(QuizView, {
      props: {tab: 'start', session: engine, storage},
    });
    expect(remounted.find('.quiz-prompt-word').text()).toBe('harbor');
    const remountCards = remounted.findAll('.quiz-option-card');
    expect(remountCards[0]!.find('.quiz-option-detail').exists()).toBe(true);
    expect(remountCards[1]!.find('.quiz-option-detail').exists()).toBe(true);
    expect(remountCards[2]!.find('.quiz-option-detail').exists()).toBe(true);
    expect(remountCards[3]!.find('.quiz-option-detail').exists()).toBe(false);
    remounted.unmount();
  });

  it('starts wrong-book practice in priority order, switches to the start tab, and emits tab-scoped open-word from summary and wrongbook', async () => {
    const backend = createMemoryStorage();
    let tick = 0;
    const timestamps = [
      '2026-12-01T10:00:00.000Z',
      '2026-12-02T10:00:00.000Z',
      '2026-12-03T10:00:00.000Z',
      '2026-12-04T10:00:00.000Z',
      '2026-12-05T10:00:00.000Z',
      '2026-12-06T10:00:00.000Z',
    ];
    const storage = createQuizStorage({
      storage: backend,
      now: () => new Date(timestamps[Math.min(tick++, timestamps.length - 1)]!),
    });
    // Record 3 active wrong words with distinct streak / wrongCount / lastSeenAt:
    // - 'alpha': streak 1, wrong 1 -> 3rd priority
    // - 'gamma': streak 0, wrong 2, older lastSeenAt -> 1st priority
    // - 'beta':  streak 0, wrong 1 -> 2nd priority
    storage.recordWrong({
      word: 'gamma',
      id: 1,
      datasetVersion: 42,
      diff: 3,
      senses: [{pos: 'n', zh: '伽马'}],
    });
    storage.recordWrong({
      word: 'gamma',
      id: 1,
      datasetVersion: 42,
      diff: 3,
      senses: [{pos: 'n', zh: '伽马'}],
    });
    storage.recordWrong({
      word: 'alpha',
      id: 2,
      datasetVersion: 42,
      diff: 3,
      senses: [{pos: 'n', zh: '阿尔法'}],
    });
    storage.recordCorrect('alpha'); // correctStreak = 1
    storage.recordWrong({
      word: 'beta',
      id: 3,
      datasetVersion: 42,
      diff: 3,
      senses: [{pos: 'n', zh: '贝塔'}],
    });

    const fixtureReview = cloneJson(reviewFixture as unknown as QuizEnvelope<QuizReviewData>);
    const fetchReview = vi.fn<FetchQuizReviewFn>(async () => ({
      kind: 'ok',
      data: fixtureReview.data,
      meta: fixtureReview.meta,
    }));
    const engine = createQuizSession({storage, fetchReview});
    const startReviewSpy = vi.spyOn(engine, 'startReviewRound');

    const wrapper = mount(QuizView, {
      props: {tab: 'wrongbook', session: engine, storage},
    });

    // Clicking a word link in WrongBook emits {word, tab: 'wrongbook'} without index/total.
    const firstWordLink = wrapper.find('.quiz-wrongbook-word-link');
    const firstWord = wrapper.find('.quiz-wrongbook-word').text();
    const linkEv = new MouseEvent('click', {bubbles: true, cancelable: true, button: 0});
    firstWordLink.element.dispatchEvent(linkEv);
    expect(linkEv.defaultPrevented).toBe(true);
    expect(wrapper.emitted('open-word')).toEqual([[{word: firstWord, tab: 'wrongbook'}]]);

    // Clicking Practice switches to start tab and calls startReviewRound with prioritized words.
    await wrapper.find('.quiz-wrongbook-practice-btn').trigger('click');
    await flushPromises();
    expect(wrapper.emitted('tab-change')).toEqual([['start']]);
    expect(startReviewSpy).toHaveBeenCalledWith(['gamma', 'beta', 'alpha']);
    expect(fetchReview).toHaveBeenCalledWith(
      expect.objectContaining({words: ['gamma', 'beta', 'alpha']}),
      expect.any(AbortSignal),
    );
    wrapper.unmount();
  });

  it('requires two-step confirmation before starting practice when an unfinished round exists, closes it on tab switch, and supports Abandon on loading + full engine reset on Clear all', async () => {
    const backend = createMemoryStorage();
    const storage = createQuizStorage({storage: backend});
    storage.recordWrong({
      word: 'harbor',
      id: 10421,
      datasetVersion: 42,
      diff: 3,
      senses: [{pos: 'n', zh: '港口；港湾'}],
    });

    let resolvePendingPage: ((res: QuizApiResult<QuizRandomData>) => void) | null = null;
    const fetchPage = vi.fn<FetchQuizPageFn>(async () => {
      if (resolvePendingPage === null) {
        return makeRandomFixtureOk();
      }
      return await new Promise<QuizApiResult<QuizRandomData>>((resolve) => {
        resolvePendingPage = resolve;
      });
    });
    const fixtureReview = cloneJson(reviewFixture as unknown as QuizEnvelope<QuizReviewData>);
    const fetchReview = vi.fn<FetchQuizReviewFn>(async () => ({
      kind: 'ok',
      data: fixtureReview.data,
      meta: fixtureReview.meta,
    }));

    const engine = createQuizSession({storage, fetchPage, fetchReview});
    const wrapper = mount(QuizView, {
      attachTo: document.body,
      props: {tab: 'start', session: engine, storage},
    });

    try {
      // 1. Active round in progress (1 of 2 answered) -> switch to wrongbook -> clicking Practice opens two-step confirmation naming progress.
      await engine.startRandomRound();
      engine.answer(10421); // answered 1/2
      await engine.next();
      await nextTick();
      expect(engine.phase.value).toBe('answering');

      await wrapper.setProps({tab: 'wrongbook'});
      const practiceBtn = wrapper.find('.quiz-wrongbook-practice-btn');
      (practiceBtn.element as HTMLElement).focus();
      await practiceBtn.trigger('click');
      await nextTick();

      const confirmBox = wrapper.find('.quiz-practice-confirm-box');
      expect(confirmBox.exists()).toBe(true);
      expect(confirmBox.text()).toContain('开始错题专练会放弃未完成的测验（已答 1/2 题）。');
      expect(fetchReview).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(wrapper.find('.quiz-practice-confirm-submit-btn').element);

      // English wording + Escape cancels confirmation without abandoning the active round.
      setLocale('en');
      await nextTick();
      expect(wrapper.find('.quiz-practice-confirm-box').text()).toContain(
        'Starting wrong-book practice will discard your unfinished round (1 of 2 answered).',
      );
      await wrapper.find('.quiz-practice-confirm-box').trigger('keydown', {key: 'Escape'});
      await nextTick();
      expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(false);
      expect(engine.phase.value).toBe('answering');

      // Confirming abandons the unfinished round, switches to start, and starts review practice.
      await wrapper.setProps({tab: 'wrongbook'});
      await wrapper.find('.quiz-wrongbook-practice-btn').trigger('click');
      await nextTick();
      await wrapper.find('.quiz-practice-confirm-submit-btn').trigger('click');
      await flushPromises();
      expect(wrapper.emitted('tab-change')).toContainEqual(['start']);
      expect(fetchReview).toHaveBeenCalledTimes(1);

      // 2. Finish the review round wrong -> summary has lastWrongQuestions -> Clear all resets the entire engine.
      await wrapper.setProps({tab: 'start'});
      const q0 = engine.currentQuestion.value!;
      const wrongOpt = q0.options.find((o) => o.id !== q0.answer_id)!.id;
      engine.answer(wrongOpt);
      await engine.next();
      await flushPromises();
      expect(engine.phase.value).toBe('summary');
      expect(engine.canRetryWrong.value).toBe(true);

      await wrapper.setProps({tab: 'history'});
      await wrapper.find('.quiz-clear-all-btn').trigger('click');
      await nextTick();
      await wrapper.find('.quiz-confirm-submit-btn').trigger('click');
      await nextTick();
      expect(engine.phase.value).toBe('idle');
      expect(engine.lastSummary.value).toBeNull();
      expect(engine.lastWrongQuestions.value).toEqual([]);
      expect(engine.canRetryWrong.value).toBe(false);
      expect(engine.startRetryRound()).toBe(false);

      // 3. Loading screen shows Abandon button that cancels loading and returns to setup.
      resolvePendingPage = () => {};
      await wrapper.setProps({tab: 'start'});
      const loadPromise = engine.startRandomRound();
      await nextTick();
      expect(engine.phase.value).toBe('loading');
      const abandonLoadingBtn = wrapper.find('.quiz-loading-abandon-btn');
      expect(abandonLoadingBtn.exists()).toBe(true);
      expect(abandonLoadingBtn.text()).toBe('Abandon');

      await abandonLoadingBtn.trigger('click');
      await loadPromise;
      expect(engine.phase.value).toBe('idle');
    } finally {
      wrapper.unmount();
      engine.dispose();
    }
  });

  it('moves focus to Next on reveal, ignores Enter on interactive controls, and ignores defaultPrevented/isComposing/repeat key events', async () => {
    const backend = createMemoryStorage();
    const storage = createQuizStorage({storage: backend});
    const fetchPage = vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk());
    const engine = createQuizSession({storage, fetchPage});
    await engine.startRandomRound();

    const wrapper = mount(QuizView, {
      attachTo: document.body,
      props: {tab: 'start', session: engine, storage},
    });

    try {
      // Ignored keydown events during answering: repeat, isComposing, and defaultPrevented.
      window.dispatchEvent(new KeyboardEvent('keydown', {key: '1', repeat: true, cancelable: true}));
      const composingEv = new KeyboardEvent('keydown', {key: '1', cancelable: true});
      Object.defineProperty(composingEv, 'isComposing', {value: true});
      window.dispatchEvent(composingEv);
      const preventedEv = new KeyboardEvent('keydown', {key: '1', cancelable: true});
      preventedEv.preventDefault();
      window.dispatchEvent(preventedEv);
      await nextTick();
      expect(engine.phase.value).toBe('answering');

      // Answer option 1 ('meadow', id=22507) -> focus moves to Next (not body), so Enter advances natively.
      await wrapper.findAll('.quiz-option-btn')[0]!.trigger('click');
      await nextTick();
      await nextTick();
      expect(engine.phase.value).toBe('revealed');
      expect(document.activeElement).toBe(wrapper.find('.quiz-next-btn').element);
      const revealedChosenBtn = wrapper.find(
        '.quiz-option-btn.is-revealed[data-option-id="22507"]',
      ).element;

      // Enter fired while target is an interactive control (revealed option button, link, role=tab, contenteditable) must NOT hijack Enter to advance!
      revealedChosenBtn.dispatchEvent(
        new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}),
      );
      await nextTick();
      expect(engine.progress.value.index).toBe(0);

      const entryLink = wrapper.find('.quiz-option-entry-link').element;
      entryLink.dispatchEvent(
        new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}),
      );
      await nextTick();
      expect(engine.progress.value.index).toBe(0);

      const roleTab = document.createElement('div');
      roleTab.setAttribute('role', 'tab');
      document.body.appendChild(roleTab);
      roleTab.dispatchEvent(
        new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}),
      );
      roleTab.remove();
      await nextTick();
      expect(engine.progress.value.index).toBe(0);

      // Repeated Enter on non-interactive target is ignored; plain Enter on non-interactive target advances!
      window.dispatchEvent(
        new KeyboardEvent('keydown', {key: 'Enter', repeat: true, cancelable: true}),
      );
      await nextTick();
      expect(engine.progress.value.index).toBe(0);

      window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', cancelable: true}));
      await flushPromises();
      await nextTick();
      expect(engine.progress.value.index).toBe(1);
    } finally {
      wrapper.unmount();
      engine.dispose();
    }
  });

  describe('listening mode (listen-zh)', () => {
    interface FakeSpeechUtterance {
      text: string;
      lang: string;
      rate: number;
      voice: SpeechSynthesisVoice | null;
      onend: ((ev?: Event) => void) | null;
      onerror: ((ev?: Partial<SpeechSynthesisErrorEvent>) => void) | null;
    }

    function makeSpeechEnv(
      voices: SpeechSynthesisVoice[] | null,
    ): {
      controller: ReturnType<typeof createSpeechController>;
      spoken: FakeSpeechUtterance[];
      cancelSpy: ReturnType<typeof vi.fn>;
    } {
      const spoken: FakeSpeechUtterance[] = [];
      const cancelSpy = vi.fn();
      class FakeUtterance implements FakeSpeechUtterance {
        text: string;
        lang = '';
        rate = 1;
        voice: SpeechSynthesisVoice | null = null;
        onend: ((ev?: Event) => void) | null = null;
        onerror: ((ev?: Partial<SpeechSynthesisErrorEvent>) => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      }
      const synthesis: SpeechSynthesisLike = {
        speak: ((u: FakeSpeechUtterance) => {
          spoken.push(u);
        }) as unknown as SpeechSynthesis['speak'],
        cancel: cancelSpy as unknown as SpeechSynthesis['cancel'],
        ...(voices !== null
          ? {
              getVoices: () => voices,
              addEventListener: vi.fn() as unknown as SpeechSynthesis['addEventListener'],
              removeEventListener: vi.fn() as unknown as SpeechSynthesis['removeEventListener'],
            }
          : {}),
      };
      const controller = createSpeechController({
        synthesis,
        UtteranceCtor: FakeUtterance as unknown as SpeechUtteranceCtor,
      });
      return {controller, spoken, cancelSpy};
    }

    function makeVoice(lang: string, name: string): SpeechSynthesisVoice {
      return {lang, name, voiceURI: name, localService: true, default: false};
    }

    it('disables Listening for unsupported and no-english-voice, blocks Start without clobbering saved prefs, and shows soft hint when voicesKnown is false', async () => {
      const backend = createMemoryStorage();
      const storage = createQuizStorage({storage: backend});
      storage.updatePrefs({mode: 'listen-zh', diff: 1, roundSize: 10});
      const engine = createQuizSession({storage});

      // 1. Unsupported browser
      const unsupportedSpeech = createSpeechController({synthesis: null, UtteranceCtor: null});
      const wUnsupported = mount(QuizView, {
        props: {tab: 'start', session: engine, storage, speech: unsupportedSpeech},
      });
      const modePills = wUnsupported.findAll('.quiz-choice-pill[data-quiz-mode]');
      expect(modePills.map((p) => p.attributes('data-quiz-mode'))).toEqual([
        'en-zh',
        'zh-en',
        'listen-zh',
        'mixed',
      ]);
      expect(modePills.map((p) => p.text())).toEqual(['英→中', '中→英', '听音选义', '混合']);

      const listenBtn1 = wUnsupported.find('.quiz-choice-pill[data-quiz-mode="listen-zh"]');
      expect((listenBtn1.element as HTMLButtonElement).disabled).toBe(true);
      const hintId1 = listenBtn1.attributes('aria-describedby');
      expect(hintId1).toBe('quiz-listen-mode-hint');
      expect(wUnsupported.find(`#${hintId1}`).text()).toContain('不支持语音合成');
      // Start is disabled while saved mode is listen-zh, and stored prefs are NOT clobbered.
      expect((wUnsupported.find('.quiz-start-btn').element as HTMLButtonElement).disabled).toBe(true);
      expect(storage.prefs.value.mode).toBe('listen-zh');

      setLocale('en');
      await nextTick();
      expect(modePills.map((p) => p.text())).toEqual(['EN→ZH', 'ZH→EN', 'Listening', 'Mixed']);
      expect(wUnsupported.find(`#${hintId1}`).text()).toContain('not supported');
      setLocale('zh-CN');
      await nextTick();
      wUnsupported.unmount();
      unsupportedSpeech.dispose();

      // 2. Non-empty voices with no English voice -> hard-disabled with matching reason
      const noEn = makeSpeechEnv([makeVoice('zh-CN', 'Chinese')]);
      const wNoEn = mount(QuizView, {
        props: {tab: 'start', session: engine, storage, speech: noEn.controller},
      });
      const listenBtn2 = wNoEn.find('.quiz-choice-pill[data-quiz-mode="listen-zh"]');
      expect((listenBtn2.element as HTMLButtonElement).disabled).toBe(true);
      expect(wNoEn.find('#quiz-listen-mode-hint').text()).toContain('未检测到英语语音包');
      expect((wNoEn.find('.quiz-start-btn').element as HTMLButtonElement).disabled).toBe(true);
      expect(storage.prefs.value.mode).toBe('listen-zh');

      // Picking another direction re-enables Start.
      await wNoEn.find('.quiz-choice-pill[data-quiz-mode="en-zh"]').trigger('click');
      expect(storage.prefs.value.mode).toBe('en-zh');
      expect((wNoEn.find('.quiz-start-btn').element as HTMLButtonElement).disabled).toBe(false);
      wNoEn.unmount();
      noEn.controller.dispose();

      // 3. voicesKnown=false (e.g. minimal stub / empty settled voices) -> Listening enabled with soft hint
      const unknownVoices = makeSpeechEnv(null);
      expect(unknownVoices.controller.availability.value).toBe('ready');
      expect(unknownVoices.controller.voicesKnown.value).toBe(false);
      const wUnknown = mount(QuizView, {
        props: {tab: 'start', session: engine, storage, speech: unknownVoices.controller},
      });
      const listenBtn3 = wUnknown.find('.quiz-choice-pill[data-quiz-mode="listen-zh"]');
      expect((listenBtn3.element as HTMLButtonElement).disabled).toBe(false);
      // Hidden on text-only modes to avoid visual noise; shown once Listening is selected.
      expect(wUnknown.find('#quiz-listen-mode-hint').exists()).toBe(false);
      await listenBtn3.trigger('click');
      expect(wUnknown.find('#quiz-listen-mode-hint').text()).toContain('可能无法播放');
      wUnknown.unmount();
      unknownVoices.controller.dispose();
      engine.dispose();
    });

    it('hides word and IPA before reveal, autoplays once, supports R/accent/not-allowed/fallback/reveal, respects guards, and cancels on next & abandon', async () => {
      const backend = createMemoryStorage();
      const storage = createQuizStorage({storage: backend});
      storage.recordWrong({
        word: 'anchor',
        id: 777,
        datasetVersion: 42,
        diff: 1,
        senses: [{pos: 'n', zh: '锚', en: 'heavy metal object'}],
      });
      const q1 = makeLongLabelQuestion(); // word='lot', pos='n', cefr='A1', ipa={uk:'/lɒt/', us:'/lɑːt/'}
      const q2 = cloneJson((randomFixture as unknown as QuizEnvelope<QuizRandomData>).data.questions[0]!);
      const fetchPage: FetchQuizPageFn = vi.fn(async () => ({
        kind: 'ok' as const,
        data: {
          questions: [q1, q2],
          page: {offset: 0, next_offset: null, candidate_total: 2, skipped: 0},
        },
        meta: makeMeta({count: 2}),
      }));
      const engine = createQuizSession({storage, fetchPage});
      const speechEnv = makeSpeechEnv([
        makeVoice('en-US', 'Samantha'),
        makeVoice('en-GB', 'Daniel'),
      ]);

      const wrapper = mount(QuizView, {
        props: {tab: 'start', session: engine, storage, speech: speechEnv.controller},
        attachTo: document.body,
      });

      try {
        await wrapper.find('.quiz-choice-pill[data-quiz-mode="listen-zh"]').trigger('click');
        await wrapper.find('.quiz-start-btn').trigger('click');
        await flushPromises();
        await nextTick();

        expect(engine.phase.value).toBe('answering');
        expect(engine.currentDirection.value).toBe('listen-zh');

        // Autoplay spoke once in en-US.
        expect(speechEnv.spoken).toHaveLength(1);
        expect(speechEnv.spoken[0]!.text).toBe('lot');
        expect(speechEnv.spoken[0]!.lang).toBe('en-US');

        // Headword and IPA must not appear anywhere in DOM text, aria-label, or title before reveal.
        const preRevealHtml = wrapper.html();
        expect(preRevealHtml).not.toMatch(/\blot\b/i);
        expect(preRevealHtml).not.toContain('/lɑːt/');
        expect(preRevealHtml).not.toContain('/lɒt/');

        // POS and CEFR are shown, and options render Chinese labels.
        expect(wrapper.find('.quiz-prompt-card .quiz-pos-tag').text()).toBe('n');
        expect(wrapper.find('.quiz-prompt-card .meta-badge').text()).toBe('A1');
        expect(wrapper.findAll('.quiz-option-text')[0]!.text()).toBe('部分；一份');

        // Autoplay not-allowed error shows inline prompt without failing the round.
        speechEnv.spoken[0]!.onerror?.({error: 'not-allowed'});
        await nextTick();
        expect(engine.phase.value).toBe('answering');
        expect(wrapper.find('.quiz-listen-status').text()).toBe('点击或按 R 播放发音');
        setLocale('en');
        await nextTick();
        expect(wrapper.find('.quiz-listen-status').text()).toBe('Tap or press R to play');
        setLocale('zh-CN');
        await nextTick();

        // R replays; Space does NOT trigger replay; UK toggle switches accent and replays.
        window.dispatchEvent(new KeyboardEvent('keydown', {key: 'r', cancelable: true}));
        await nextTick();
        expect(speechEnv.spoken).toHaveLength(2);
        expect(speechEnv.spoken[1]!.lang).toBe('en-US');
        expect(wrapper.find('.quiz-listen-status').exists()).toBe(false);

        window.dispatchEvent(new KeyboardEvent('keydown', {key: ' ', cancelable: true}));
        await nextTick();
        expect(speechEnv.spoken).toHaveLength(2);

        await wrapper.find('.quiz-listen-accent-btn[data-listen-accent="en-GB"]').trigger('click');
        expect(speechEnv.spoken).toHaveLength(3);
        expect(speechEnv.spoken[2]!.lang).toBe('en-GB');

        // R ignored while typing in an input.
        const input = document.createElement('input');
        document.body.appendChild(input);
        input.dispatchEvent(new KeyboardEvent('keydown', {key: 'r', bubbles: true, cancelable: true}));
        input.remove();
        expect(speechEnv.spoken).toHaveLength(3);

        // Switching back to start closes practice confirmation; modalOpen still disables R via shortcutsDisabled.
        await wrapper.setProps({tab: 'wrongbook'});
        await nextTick();
        await wrapper.find('.quiz-wrongbook-practice-btn').trigger('click');
        await nextTick();
        expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(true);
        await wrapper.setProps({tab: 'start', modalOpen: true});
        await nextTick();
        expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(false);
        const spokenBeforeConfirmR = speechEnv.spoken.length;
        window.dispatchEvent(new KeyboardEvent('keydown', {key: 'r', cancelable: true}));
        expect(speechEnv.spoken).toHaveLength(spokenBeforeConfirmR);
        await wrapper.setProps({modalOpen: false});
        await nextTick();

        // Switch accent to UK -> speaks immediately in en-GB and persists to Q2.
        await wrapper.find('.quiz-listen-accent-btn[data-listen-accent="en-GB"]').trigger('click');
        expect(speechEnv.spoken[speechEnv.spoken.length - 1]!.lang).toBe('en-GB');

        // "Can't hear? Show word" fallback reveals word and IPA inline during answering and moves focus to the question.
        const fallbackBtn = wrapper.find('.quiz-listen-fallback-btn');
        (fallbackBtn.element as HTMLElement).focus();
        await fallbackBtn.trigger('click');
        await nextTick();
        expect(wrapper.find('.quiz-listen-word').text()).toBe('lot');
        expect(wrapper.find('.quiz-prompt-card').text()).toContain('/lɑːt/');
        expect(wrapper.find('.quiz-listen-fallback-btn').exists()).toBe(false);
        expect(document.activeElement).toBe(wrapper.find('.quiz-prompt-focus').element);

        // Answering moves to revealed, shows word/IPA/replay, focuses Next, and still allows R replay.
        await wrapper.find('.quiz-option-btn[data-option-id="5001"]').trigger('click');
        await nextTick();
        await nextTick();
        expect(engine.phase.value).toBe('revealed');
        expect(wrapper.find('.quiz-listen-word').text()).toBe('lot');
        expect(document.activeElement).toBe(wrapper.find('.quiz-next-btn').element);

        const spokenBeforeRevealedR = speechEnv.spoken.length;
        window.dispatchEvent(new KeyboardEvent('keydown', {key: 'R', cancelable: true}));
        expect(speechEnv.spoken).toHaveLength(spokenBeforeRevealedR + 1);

        // Next cancels speech, resets fallback, and autoplays Q2 once in the active accent (en-GB).
        const spokenBeforeNext = speechEnv.spoken.length;
        speechEnv.cancelSpy.mockClear();
        await wrapper.find('.quiz-next-btn').trigger('click');
        await flushPromises();
        await nextTick();
        expect(speechEnv.cancelSpy).toHaveBeenCalled();
        expect(speechEnv.spoken).toHaveLength(spokenBeforeNext + 1);
        expect(speechEnv.spoken[spokenBeforeNext]!.text).toBe(q2.prompt.word);
        expect(speechEnv.spoken[spokenBeforeNext]!.lang).toBe('en-GB');
        expect(wrapper.find('.quiz-listen-word').exists()).toBe(false);

        // CSP check: no inline style attributes anywhere.
        expect(wrapper.findAll('[style]')).toHaveLength(0);

        // Abandon cancels speech.
        speechEnv.cancelSpy.mockClear();
        await wrapper.find('.quiz-abandon-btn').trigger('click');
        await nextTick();
        expect(speechEnv.cancelSpy).toHaveBeenCalledTimes(1);
        expect(engine.phase.value).toBe('idle');
      } finally {
        wrapper.unmount();
        speechEnv.controller.dispose();
        engine.dispose();
      }
    });

    it('autoplays on resume when speech is ready and auto-enables the word fallback with notice when speech is unavailable', async () => {
      const q1 = makeLongLabelQuestion();
      const savedSession = {
        sessionId: 'listen-resume-1',
        source: 'random' as const,
        mode: 'listen-zh' as const,
        diff: 1 as const,
        roundSize: 10 as const,
        deck: null,
        questions: [{...q1, kind: 'listen-zh' as const}],
        answers: [],
        currentIndex: 0,
        revealed: false,
        pendingReviewWords: [],
        startedAt: '2026-12-14T08:00:00.000Z',
        updatedAt: '2026-12-14T08:00:05.000Z',
        datasetVersion: 42,
      };

      // Part A: Resume with available speech autoplays once after Resume click.
      const backendA = createMemoryStorage();
      const storageA = createQuizStorage({storage: backendA});
      storageA.updatePrefs({mode: 'listen-zh', diff: 1, roundSize: 10});
      storageA.saveSession(savedSession);
      const engineA = createQuizSession({storage: storageA});
      const speechA = makeSpeechEnv([makeVoice('en-US', 'Samantha')]);

      const wrapperA = mount(QuizView, {
        props: {tab: 'start', session: engineA, storage: storageA, speech: speechA.controller},
      });
      expect(speechA.spoken).toHaveLength(0);
      await wrapperA.find('.quiz-resume-continue-btn').trigger('click');
      await flushPromises();
      await nextTick();
      expect(engineA.phase.value).toBe('answering');
      expect(speechA.spoken).toHaveLength(1);
      expect(speechA.spoken[0]!.text).toBe('lot');
      expect(wrapperA.find('.quiz-listen-word').exists()).toBe(false);

      // Unmount mid-utterance cancels speech.
      speechA.cancelSpy.mockClear();
      wrapperA.unmount();
      expect(speechA.cancelSpy).toHaveBeenCalledTimes(1);
      speechA.controller.dispose();
      engineA.dispose();

      // Part B: Resume while speech is unavailable shows notice, keeps word hidden until "Show word" is clicked,
      // and disables Summary "Next round" with a visible reason instead of silently doing nothing.
      const backendB = createMemoryStorage();
      const storageB = createQuizStorage({storage: backendB});
      storageB.updatePrefs({mode: 'listen-zh', diff: 1, roundSize: 10});
      storageB.saveSession(savedSession);
      const engineB = createQuizSession({storage: storageB});
      const speechB = makeSpeechEnv([makeVoice('zh-CN', 'Chinese')]);

      const wrapperB = mount(QuizView, {
        props: {tab: 'start', session: engineB, storage: storageB, speech: speechB.controller},
      });
      // Resume stays enabled even though Start is disabled.
      expect((wrapperB.find('.quiz-start-btn').element as HTMLButtonElement).disabled).toBe(true);
      expect((wrapperB.find('.quiz-resume-continue-btn').element as HTMLButtonElement).disabled).toBe(
        false,
      );

      await wrapperB.find('.quiz-resume-continue-btn').trigger('click');
      await flushPromises();
      await nextTick();

      expect(engineB.phase.value).toBe('answering');
      expect(speechB.spoken).toHaveLength(0);
      expect(wrapperB.find('.quiz-listen-unavailable-notice').exists()).toBe(true);
      // Word and IPA stay hidden until the user explicitly clicks "Can't hear? Show word".
      expect(wrapperB.find('.quiz-listen-word').exists()).toBe(false);
      expect(wrapperB.html()).not.toMatch(/\blot\b/i);
      expect(wrapperB.html()).not.toContain('/lɑːt/');
      expect(wrapperB.find('.quiz-listen-fallback-btn').exists()).toBe(true);

      await wrapperB.find('.quiz-listen-fallback-btn').trigger('click');
      await nextTick();
      expect(wrapperB.find('.quiz-listen-word').text()).toBe('lot');
      expect(wrapperB.find('.quiz-prompt-card').text()).toContain('/lɑːt/');
      expect(wrapperB.find('.quiz-listen-fallback-btn').exists()).toBe(false);

      // Finish the round -> Summary disables "Next round" with a visible localized reason.
      await wrapperB.find('.quiz-option-btn[data-option-id="5001"]').trigger('click');
      await nextTick();
      await wrapperB.find('.quiz-next-btn').trigger('click');
      await flushPromises();
      await nextTick();
      expect(engineB.phase.value).toBe('summary');
      expect((wrapperB.find('.quiz-summary-next-btn').element as HTMLButtonElement).disabled).toBe(
        true,
      );
      expect(wrapperB.find('.quiz-summary-next-blocked-hint').text()).toContain('听音选义');
      setLocale('en');
      await nextTick();
      expect(wrapperB.find('.quiz-summary-next-blocked-hint').text()).toContain('Listening is unavailable');
      setLocale('zh-CN');
      await nextTick();

      wrapperB.unmount();
      speechB.controller.dispose();
      engineB.dispose();
    });

    it('moves focus to the listening prompt when the show-word fallback button removes itself', async () => {
      const backend = createMemoryStorage();
      const storage = createQuizStorage({storage: backend});
      storage.updatePrefs({mode: 'listen-zh', diff: 2, roundSize: 10});
      const speechEnv = makeSpeechEnv([makeVoice('en-US', 'US')]);
      const q1 = makeLongLabelQuestion();
      const engine = createQuizSession({
        storage,
        fetchPage: vi.fn<FetchQuizPageFn>(async () => ({
          kind: 'ok' as const,
          data: {
            questions: [q1],
            page: {offset: 0, next_offset: null, candidate_total: 1, skipped: 0},
          },
          meta: {
            dataset_version: 42,
            server_date: '2026-12-14',
            server_timezone: 'Asia/Shanghai',
            revision: 'q1.42',
          },
        })),
      });
      const wrapper = mount(QuizView, {
        attachTo: document.body,
        props: {tab: 'start', session: engine, storage, speech: speechEnv.controller},
      });
      try {
        await engine.startRandomRound();
        await flushPromises();
        await nextTick();

        const fallbackBtn = wrapper.find('.quiz-listen-fallback-btn');
        expect(fallbackBtn.exists()).toBe(true);
        (fallbackBtn.element as HTMLElement).focus();
        expect(document.activeElement).toBe(fallbackBtn.element);

        await fallbackBtn.trigger('click');
        await nextTick();

        expect(wrapper.find('.quiz-listen-fallback-btn').exists()).toBe(false);
        expect(wrapper.find('.quiz-listen-word').text()).toBe(q1.prompt.word);
        expect(document.activeElement).toBe(wrapper.find('.quiz-prompt-focus').element);
      } finally {
        wrapper.unmount();
        speechEnv.controller.dispose();
        engine.dispose();
      }
    });

    it('disables 1-4, R, and Enter shortcuts in QuizArena while modalOpen is true', async () => {
      const backend = createMemoryStorage();
      const storage = createQuizStorage({storage: backend});
      const q1 = makeLongLabelQuestion();
      const q2 = cloneJson((randomFixture as unknown as QuizEnvelope<QuizRandomData>).data.questions[0]!);
      const fetchPage: FetchQuizPageFn = vi.fn(async () => ({
        kind: 'ok' as const,
        data: {
          questions: [q1, q2],
          page: {offset: 0, next_offset: null, candidate_total: 2, skipped: 0},
        },
        meta: makeMeta({count: 2}),
      }));
      const engine = createQuizSession({storage, fetchPage});
      const speechEnv = makeSpeechEnv([
        makeVoice('en-US', 'Samantha'),
        makeVoice('en-GB', 'Daniel'),
      ]);

      const wrapper = mount(QuizView, {
        props: {
          tab: 'start',
          modalOpen: false,
          session: engine,
          storage,
          speech: speechEnv.controller,
        },
        attachTo: document.body,
      });

      try {
        await wrapper.find('.quiz-choice-pill[data-quiz-mode="listen-zh"]').trigger('click');
        await wrapper.find('.quiz-start-btn').trigger('click');
        await flushPromises();
        await nextTick();
        expect(engine.phase.value).toBe('answering');
        const spokenAfterStart = speechEnv.spoken.length;

        // While a modal is open, R and 1-4 must not act on the quiz behind it.
        await wrapper.setProps({modalOpen: true});
        await nextTick();
        window.dispatchEvent(new KeyboardEvent('keydown', {key: 'r', cancelable: true}));
        window.dispatchEvent(new KeyboardEvent('keydown', {key: '1', cancelable: true}));
        await nextTick();
        expect(speechEnv.spoken).toHaveLength(spokenAfterStart);
        expect(engine.phase.value).toBe('answering');

        // Closing the modal re-enables answering by keyboard.
        await wrapper.setProps({modalOpen: false});
        await nextTick();
        window.dispatchEvent(new KeyboardEvent('keydown', {key: '1', cancelable: true}));
        await nextTick();
        expect(engine.phase.value).toBe('revealed');

        // Re-opening the modal while revealed blocks 1-4 detail toggle, R replay, and Enter advance.
        await wrapper.setProps({modalOpen: true});
        await nextTick();
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        const spokenBeforeRevealedModal = speechEnv.spoken.length;
        window.dispatchEvent(new KeyboardEvent('keydown', {key: 'R', cancelable: true}));
        window.dispatchEvent(new KeyboardEvent('keydown', {key: '3', cancelable: true}));
        window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', cancelable: true}));
        await nextTick();
        expect(speechEnv.spoken).toHaveLength(spokenBeforeRevealedModal);
        expect(wrapper.findAll('.quiz-option-card')[2]!.find('.quiz-option-detail').exists()).toBe(false);
        expect(engine.progress.value.index).toBe(0);

        // Closing the modal allows Enter to advance to Q2.
        await wrapper.setProps({modalOpen: false});
        await nextTick();
        window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', cancelable: true}));
        await flushPromises();
        await nextTick();
        expect(engine.progress.value.index).toBe(1);
      } finally {
        wrapper.unmount();
        engine.dispose();
        speechEnv.controller.dispose();
      }
    });

    it('plays a listening question once after a blocking modal closes, never behind it and never twice', async () => {
      const backend = createMemoryStorage();
      const storage = createQuizStorage({storage: backend});
      const q1 = makeLongLabelQuestion();
      let resolvePage!: (res: Awaited<ReturnType<FetchQuizPageFn>>) => void;
      const fetchPage = vi.fn<FetchQuizPageFn>(
        () =>
          new Promise((resolve) => {
            resolvePage = resolve;
          }),
      );
      const engine = createQuizSession({storage, fetchPage});
      const speechEnv = makeSpeechEnv([makeVoice('en-US', 'Samantha')]);

      const wrapper = mount(QuizView, {
        props: {
          tab: 'start',
          modalOpen: false,
          session: engine,
          storage,
          speech: speechEnv.controller,
        },
        attachTo: document.body,
      });

      try {
        await wrapper.find('.quiz-choice-pill[data-quiz-mode="listen-zh"]').trigger('click');
        await wrapper.find('.quiz-start-btn').trigger('click');
        expect(engine.phase.value).toBe('loading');

        // Open the calendar modal before the question arrives.
        await wrapper.setProps({modalOpen: true});
        await nextTick();

        resolvePage({
          kind: 'ok',
          data: {
            questions: [q1],
            page: {offset: 0, next_offset: null, candidate_total: 1, skipped: 0},
          },
          meta: makeMeta({count: 1}),
        });
        await flushPromises();
        await nextTick();
        expect(engine.phase.value).toBe('answering');
        expect(speechEnv.spoken).toHaveLength(0);

        // Closing the modal plays the waiting question once.
        await wrapper.setProps({modalOpen: false});
        await nextTick();
        expect(speechEnv.spoken).toHaveLength(1);
        expect(speechEnv.spoken[0]!.text).toBe(q1.prompt.word);

        // Re-opening and closing the modal must not replay it a second time.
        await wrapper.setProps({modalOpen: true});
        await nextTick();
        await wrapper.setProps({modalOpen: false});
        await nextTick();
        expect(speechEnv.spoken).toHaveLength(1);
      } finally {
        wrapper.unmount();
        engine.dispose();
        speechEnv.controller.dispose();
      }
    });

    it('masks whole-word prompt occurrences in Listening options and ZH->EN prompt before reveal without mutating stored data', async () => {
      const makeMaskQuestion = (
        id: number,
        word: string,
        label: string,
      ): QuizQuestion => ({
        prompt: {id, word, pos: 'n', diff: 1, cefr: 'A1'},
        options: [
          {
            id,
            word,
            label,
            label_pos: 'n',
            label_sense_index: 0,
            diff: 1,
            cefr: 'A1',
            senses: [{pos: 'n', zh: label, en: 'answer'}],
          },
          {
            id: id + 1,
            word: 'other1',
            label: '含 basically 与其它词',
            label_pos: 'n',
            label_sense_index: 0,
            diff: 1,
            cefr: 'A1',
            senses: [{pos: 'n', zh: '含 basically 与其它词', en: 'd1'}],
          },
          {
            id: id + 2,
            word: 'other2',
            label: '普通选项',
            label_pos: 'n',
            label_sense_index: 0,
            diff: 1,
            cefr: 'A1',
            senses: [{pos: 'n', zh: '普通选项', en: 'd2'}],
          },
          {
            id: id + 3,
            word: 'other3',
            label: '另一个选项',
            label_pos: 'n',
            label_sense_index: 0,
            diff: 1,
            cefr: 'A1',
            senses: [{pos: 'n', zh: '另一个选项', en: 'd3'}],
          },
        ],
        answer_id: id,
      });

      const qListen = makeMaskQuestion(6001, 'a', '第一个字母 A; 一个; 第一的');
      const qZhEn = makeMaskQuestion(6010, 'basic', '基本原理；(计算机)BASIC语言；basically');

      // 1. Listening mode masks whole-word "A" -> "…" before reveal, restores after reveal.
      const backend1 = createMemoryStorage();
      const storage1 = createQuizStorage({storage: backend1});
      storage1.updatePrefs({mode: 'listen-zh', diff: 1, roundSize: 10});
      const fetchListen: FetchQuizPageFn = vi.fn(async () => ({
        kind: 'ok' as const,
        data: {
          questions: [qListen],
          page: {offset: 0, next_offset: null, candidate_total: 1, skipped: 0},
        },
        meta: makeMeta({count: 1}),
      }));
      const engine1 = createQuizSession({storage: storage1, fetchPage: fetchListen});
      const speech1 = makeSpeechEnv([makeVoice('en-US', 'Samantha')]);
      const w1 = mount(QuizView, {
        props: {tab: 'start', session: engine1, storage: storage1, speech: speech1.controller},
      });
      await w1.find('.quiz-start-btn').trigger('click');
      await flushPromises();
      await nextTick();

      expect(w1.find('.quiz-option-btn[data-option-id="6001"] .quiz-option-text').text()).toBe(
        '第一个字母 …; 一个; 第一的',
      );
      // Stored data untouched.
      expect(engine1.currentQuestion.value?.options[0]?.label).toBe('第一个字母 A; 一个; 第一的');

      // After reveal, original unmasked label is displayed.
      await w1.find('.quiz-option-btn[data-option-id="6001"]').trigger('click');
      await nextTick();
      expect(w1.find('.quiz-option-btn[data-option-id="6001"] .quiz-option-text').text()).toBe(
        '第一个字母 A; 一个; 第一的',
      );
      w1.unmount();
      speech1.controller.dispose();
      engine1.dispose();

      // 2. ZH->EN mode masks whole-word "BASIC" -> "…" while preserving "basically", restores after reveal.
      const backend2 = createMemoryStorage();
      const storage2 = createQuizStorage({storage: backend2});
      storage2.updatePrefs({mode: 'zh-en', diff: 1, roundSize: 10});
      const fetchZhEn: FetchQuizPageFn = vi.fn(async () => ({
        kind: 'ok' as const,
        data: {
          questions: [qZhEn],
          page: {offset: 0, next_offset: null, candidate_total: 1, skipped: 0},
        },
        meta: makeMeta({count: 1}),
      }));
      const engine2 = createQuizSession({storage: storage2, fetchPage: fetchZhEn});
      const w2 = mount(QuizView, {
        props: {tab: 'start', session: engine2, storage: storage2},
      });
      await w2.find('.quiz-start-btn').trigger('click');
      await flushPromises();
      await nextTick();

      expect(w2.find('.quiz-prompt-zh').text()).toBe('基本原理；(计算机)…语言；basically');
      await w2.find('.quiz-option-btn[data-option-id="6010"]').trigger('click');
      await nextTick();
      expect(w2.find('.quiz-prompt-zh').text()).toBe('基本原理；(计算机)BASIC语言；basically');
      w2.unmount();
      engine2.dispose();
    });
  });

  describe('skip mastered words toggle and notice (avoidMastered)', () => {
    it('renders the dimmed toggle with empty hint when no words are mastered, shows mastered count, toggles prefs, and displays mastered-skipped notice in both locales', async () => {
      const backend = createMemoryStorage();
      const storage = createQuizStorage({storage: backend});
      const q1 = makeLongLabelQuestion(); // word = 'lot'
      const fetchPage: FetchQuizPageFn = vi.fn(async () => ({
        kind: 'ok' as const,
        data: {
          questions: [q1],
          page: {offset: 0, next_offset: null, candidate_total: 1, skipped: 0},
        },
        meta: makeMeta({count: 1}),
      }));
      const engine = createQuizSession({storage, fetchPage});
      const wrapper = mount(QuizView, {
        props: {tab: 'start', session: engine, storage},
      });

      try {
        // 1. Zero mastered words -> toggle is on by default, dimmed, and shows empty hint in both locales.
        const toggle = () => wrapper.find('.quiz-avoid-mastered-toggle');
        expect(toggle().exists()).toBe(true);
        expect(toggle().attributes('aria-pressed')).toBe('true');
        expect(toggle().classes()).toContain('is-dimmed');
        expect(toggle().text()).toContain('跳过已掌握错词');
        expect(toggle().text()).toContain('已掌握 0 词');
        const hintId = toggle().attributes('aria-describedby');
        expect(hintId).toBe('quiz-avoid-mastered-hint');
        expect(wrapper.find(`#${hintId}`).text()).toContain('暂无已掌握错词');

        setLocale('en');
        await nextTick();
        expect(toggle().text()).toContain('Skip mastered words');
        expect(toggle().text()).toContain('0 mastered');
        expect(wrapper.find(`#${hintId}`).text()).toContain('No mastered words yet');
        setLocale('zh-CN');
        await nextTick();

        // 2. Toggle off and back on updates prefs and aria-pressed.
        await toggle().trigger('click');
        expect(storage.prefs.value.avoidMastered).toBe(false);
        expect(toggle().attributes('aria-pressed')).toBe('false');
        await toggle().trigger('click');
        expect(storage.prefs.value.avoidMastered).toBe(true);
        expect(toggle().attributes('aria-pressed')).toBe('true');

        // 3. Add a mastered word ('lot') -> toggle is no longer dimmed, empty hint disappears, count updates.
        storage.recordWrong({
          word: 'lot',
          id: 5001,
          datasetVersion: 42,
          diff: 1,
          senses: [{pos: 'n', zh: '运气', en: 'luck'}],
        });
        storage.markMastered('lot');
        await nextTick();
        expect(toggle().classes()).not.toContain('is-dimmed');
        expect(wrapper.find('#quiz-avoid-mastered-hint').exists()).toBe(false);
        expect(toggle().text()).toContain('已掌握 1 词');

        setLocale('en');
        await nextTick();
        expect(toggle().text()).toContain('1 mastered');
        setLocale('zh-CN');
        await nextTick();

        // 4. Starting a random round where all candidates are mastered shows the mastered-specific notice in both locales.
        await wrapper.find('.quiz-start-btn').trigger('click');
        await flushPromises();
        await nextTick();
        expect(engine.phase.value).toBe('summary');
        expect(wrapper.find('.quiz-summary-notice').text()).toBe(
          '本轮跳过了已掌握的词，可用题目不足。可在设置中关闭「跳过已掌握错词」。',
        );

        setLocale('en');
        await nextTick();
        expect(wrapper.find('.quiz-summary-notice').text()).toBe(
          'Mastered words were skipped and not enough questions remained. You can turn off "Skip mastered words" in settings.',
        );
        expect(wrapper.findAll('[style]')).toHaveLength(0);
      } finally {
        wrapper.unmount();
        engine.dispose();
      }
    });
  });

  describe('backup export/import integration in QuizView', () => {
    it('exports via Blob, imports Replace All clearing active session, calls engine.reset() without tripping own-tab cross-tab notice', async () => {
      const backend = createMemoryStorage();
      const storage = createQuizStorage({storage: backend});
      const q1 = makeLongLabelQuestion();
      const fetchPage: FetchQuizPageFn = vi.fn(async () => ({
        kind: 'ok' as const,
        data: {
          questions: [q1],
          page: {offset: 0, next_offset: null, candidate_total: 1, skipped: 0},
        },
        meta: makeMeta({count: 1}),
      }));
      const engine = createQuizSession({storage, fetchPage});
      const resetSpy = vi.spyOn(engine, 'reset');

      // Start an active round so we verify import resets the engine and clears the saved session.
      await engine.startRandomRound();
      expect(engine.phase.value).toBe('answering');
      expect(storage.session.value).not.toBeNull();

      // Build an incoming backup file with different prefs & wrong book.
      const sourceStore = createQuizStorage({storage: null});
      sourceStore.updatePrefs({mode: 'zh-en', diff: 4, roundSize: 30, avoidMastered: false});
      sourceStore.recordWrong({
        word: 'restored-word',
        id: 901,
        datasetVersion: 42,
        diff: 4,
        senses: [{pos: 'n', zh: '恢复的词', en: 'restored word'}],
      });
      const backupEnvelope = buildQuizBackupEnvelope(sourceStore.exportSnapshot(), {
        datasetVersion: 42,
      });

      const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:quiz-view-test');
      const revokeUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

      const wrapper = mount(QuizView, {
        props: {tab: 'history', datasetVersion: 42, session: engine, storage},
        attachTo: document.body,
      });

      try {
        // 1. Export downloads via Blob URL and revokes it.
        await wrapper.find('.quiz-export-backup-btn').trigger('click');
        expect(createUrlSpy).toHaveBeenCalledTimes(1);
        expect(clickSpy).toHaveBeenCalledTimes(1);
        expect(revokeUrlSpy).toHaveBeenCalledWith('blob:quiz-view-test');

        // 2. Import replaces data, clears session, calls engine.reset(), and does NOT set session-changed-externally.
        const jsonText = JSON.stringify(backupEnvelope);
        const input = wrapper.find('.quiz-import-file-input').element as HTMLInputElement;
        Object.defineProperty(input, 'files', {
          configurable: true,
          value: [{size: jsonText.length, text: async () => jsonText}],
        });
        await wrapper.find('.quiz-import-file-input').trigger('change');
        await flushPromises();
        await nextTick();
        expect(wrapper.find('.quiz-import-confirm-box').exists()).toBe(true);

        await wrapper.find('.quiz-import-confirm-submit-btn').trigger('click');
        await nextTick();

        expect(resetSpy).toHaveBeenCalledTimes(1);
        expect(engine.phase.value).toBe('idle');
        expect(engine.notice.value).toBeNull();
        expect(storage.session.value).toBeNull();
        expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBeNull();
        expect(storage.prefs.value).toMatchObject({
          mode: 'zh-en',
          diff: 4,
          roundSize: 30,
          avoidMastered: false,
        });
        expect(Object.keys(storage.wrongBook.value.entries)).toEqual(['restored-word']);
      } finally {
        wrapper.unmount();
        engine.dispose();
        createUrlSpy.mockRestore();
        revokeUrlSpy.mockRestore();
        clickSpy.mockRestore();
      }
    });
  });

  describe('exam word-list selector, chips, and empty/small pool notices', () => {
    it('renders the word-list rail (without oxford), handles empty and small pools, and shows localized chips across arena, summary, and history', async () => {
      const backend = createMemoryStorage();
      const storage = createQuizStorage({storage: backend});
      const q1 = makeLongLabelQuestion();
      let mode: 'empty' | 'small' = 'empty';
      const fetchPage: FetchQuizPageFn = vi.fn(async () => {
        if (mode === 'empty') {
          return {
            kind: 'ok' as const,
            data: {
              questions: [],
              page: {offset: 0, next_offset: null, candidate_total: 0, skipped: 0},
            },
            meta: makeMeta({count: 0}),
          };
        }
        return {
          kind: 'ok' as const,
          data: {
            questions: [q1],
            page: {offset: 0, next_offset: null, candidate_total: 2, skipped: 1},
          },
          meta: makeMeta({count: 1}),
        };
      });
      const engine = createQuizSession({storage, fetchPage});
      const wrapper = mount(QuizView, {
        props: {tab: 'start', session: engine, storage},
      });

      try {
        // 1. Word-list rail has All + 8 exam tags (ky for 考研, never oxford) in both locales.
        const tagPills = () => wrapper.findAll('.quiz-tag-pill');
        expect(tagPills().map((p) => p.attributes('data-quiz-tag'))).toEqual([
          'all',
          'zk',
          'gk',
          'cet4',
          'cet6',
          'ky',
          'ielts',
          'toefl',
          'gre',
        ]);
        expect(wrapper.find('[data-quiz-tag="oxford"]').exists()).toBe(false);
        expect(tagPills().map((p) => p.text())).toEqual([
          '全部',
          '中考',
          '高考',
          '四级',
          '六级',
          '考研',
          'IELTS',
          'TOEFL',
          'GRE',
        ]);
        setLocale('en');
        await nextTick();
        expect(tagPills().map((p) => p.text())).toEqual([
          'All',
          'Zhongkao',
          'Gaokao',
          'CET-4',
          'CET-6',
          'Kaoyan',
          'IELTS',
          'TOEFL',
          'GRE',
        ]);
        setLocale('zh-CN');
        await nextTick();

        // 2. Selecting 考研 persists 'ky'; selecting 中考 persists 'zk'.
        await wrapper.find('.quiz-tag-pill[data-quiz-tag="ky"]').trigger('click');
        expect(storage.prefs.value.tag).toBe('ky');
        await wrapper.find('.quiz-tag-pill[data-quiz-tag="zk"]').trigger('click');
        expect(storage.prefs.value.tag).toBe('zk');

        // 3. Empty tagged pool returns directly to setup with localized notice in both locales.
        await wrapper.find('.quiz-start-btn').trigger('click');
        await flushPromises();
        await nextTick();
        expect(engine.phase.value).toBe('idle');
        expect(wrapper.find('.quiz-setup-panel').exists()).toBe(true);
        expect(wrapper.find('.quiz-session-notice').text()).toBe(
          '所选词表在此难度下没有可出题的词，请更换难度或词表。',
        );
        setLocale('en');
        await nextTick();
        expect(wrapper.find('.quiz-session-notice').text()).toContain(
          'No eligible words match this word list and difficulty',
        );
        setLocale('zh-CN');
        await nextTick();

        // 4. Small tagged pool starts, shows small-pool exhaustion notice + Arena tag chip, and propagates to Summary + History.
        mode = 'small';
        await wrapper.find('.quiz-start-btn').trigger('click');
        await flushPromises();
        await nextTick();
        expect(engine.phase.value).toBe('answering');
        expect(wrapper.find('.quiz-session-notice').text()).toContain('2 个候选词');
        expect(wrapper.find('[data-arena-chip="tag"]').text()).toBe('词表：中考');

        setLocale('en');
        await nextTick();
        expect(wrapper.find('.quiz-session-notice').text()).toContain('All 2 candidates');
        expect(wrapper.find('[data-arena-chip="tag"]').text()).toBe('Word list: Zhongkao');
        setLocale('zh-CN');
        await nextTick();

        // Finish the 1-question round -> Summary shows tag chip and notice.
        await wrapper.find('.quiz-option-btn[data-option-id="5001"]').trigger('click');
        await nextTick();
        await wrapper.find('.quiz-next-btn').trigger('click');
        await flushPromises();
        await nextTick();
        expect(engine.phase.value).toBe('summary');
        expect(wrapper.find('[data-summary-chip="tag"]').text()).toBe('词表：中考');

        // Switch to History tab -> recent round shows tag chip in both locales.
        await wrapper.setProps({tab: 'history'});
        await nextTick();
        expect(wrapper.find('[data-recent-chip="tag"]').text()).toBe('词表：中考');
        setLocale('en');
        await nextTick();
        expect(wrapper.find('[data-recent-chip="tag"]').text()).toBe('Word list: Zhongkao');
        expect(wrapper.findAll('[style]')).toHaveLength(0);
      } finally {
        wrapper.unmount();
        engine.dispose();
      }
    });

    it('reloads reactive state when another tab fires a wrong-book storage event, updating the mastered count in setup', async () => {
      window.localStorage.removeItem(QUIZ_STORAGE_KEYS.prefs);
      window.localStorage.removeItem(QUIZ_STORAGE_KEYS.session);
      window.localStorage.removeItem(QUIZ_STORAGE_KEYS.wrongBook);
      window.localStorage.removeItem(QUIZ_STORAGE_KEYS.history);
      const tab1Storage = createQuizStorage({storage: window.localStorage});
      const tab1Engine = createQuizSession({storage: tab1Storage});
      const tab2Storage = createQuizStorage({storage: window.localStorage});

      const wrapper = mount(QuizView, {
        props: {tab: 'start', session: tab1Engine, storage: tab1Storage},
      });
      try {
        expect(wrapper.find('.quiz-avoid-mastered-toggle').text()).toContain('已掌握 0 词');

        // Tab 2 records and masters a word in the shared backing storage.
        tab2Storage.recordWrong({
          word: 'harbor',
          id: 10421,
          datasetVersion: 42,
          diff: 3,
          senses: [{pos: 'n', zh: '港口', en: 'port'}],
        });
        tab2Storage.markMastered('harbor');

        // Simulate the cross-tab storage event arriving on Tab 1.
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: QUIZ_STORAGE_KEYS.wrongBook,
            storageArea: window.localStorage,
          }),
        );
        await nextTick();

        expect(wrapper.find('.quiz-avoid-mastered-toggle').text()).toContain('已掌握 1 词');
        expect(wrapper.find('.quiz-avoid-mastered-toggle').classes()).not.toContain('is-dimmed');
      } finally {
        wrapper.unmount();
        tab1Engine.dispose();
        window.localStorage.removeItem(QUIZ_STORAGE_KEYS.prefs);
        window.localStorage.removeItem(QUIZ_STORAGE_KEYS.session);
        window.localStorage.removeItem(QUIZ_STORAGE_KEYS.wrongBook);
        window.localStorage.removeItem(QUIZ_STORAGE_KEYS.history);
      }
    });

    it('shows the resume card and discard wording instead of replacing another tab round when Start is clicked on a stale setup screen', async () => {
      const backend = createMemoryStorage();
      const storageA = createQuizStorage({storage: backend});
      const storageB = createQuizStorage({storage: backend});
      const fetchPageA = vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk());
      const fetchPageB = vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk());
      const engineA = createQuizSession({storage: storageA, fetchPage: fetchPageA});
      const engineB = createQuizSession({storage: storageB, fetchPage: fetchPageB});

      const wrapper = mount(QuizView, {
        props: {tab: 'start', session: engineA, storage: storageA},
      });
      try {
        expect(wrapper.find('.quiz-resume-card').exists()).toBe(false);
        expect(wrapper.find('.quiz-start-btn').text()).toBe('开始测验');

        // Tab B saves an unfinished round without firing a storage event to Tab A.
        await engineB.startRandomRound();
        engineB.answer(10421);
        const rawBefore = backend.getItem(QUIZ_STORAGE_KEYS.session);

        // Clicking plain "Start" on stale Tab A must NOT replace Tab B's round; it reveals the resume card and discard wording.
        await wrapper.find('.quiz-start-btn').trigger('click');
        await flushPromises();
        expect(fetchPageA).not.toHaveBeenCalled();
        expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(rawBefore);
        expect(wrapper.find('.quiz-resume-card').exists()).toBe(true);
        expect(wrapper.find('.quiz-start-btn').text()).toBe('放弃上次进度并开始新测验');
      } finally {
        wrapper.unmount();
        engineA.dispose();
        engineB.dispose();
      }
    });

    it('keeps another tab round intact across summary actions (back to settings, next round, retest, practice) and error back-to-settings', async () => {
      const backend = createMemoryStorage();
      const storageA = createQuizStorage({storage: backend});
      const storageB = createQuizStorage({storage: backend});

      let failA = false;
      const fetchPageA = vi.fn<FetchQuizPageFn>(async () =>
        failA
          ? {kind: 'error', message: {key: 'quiz.error.network'}}
          : makeRandomFixtureOk(),
      );
      const fetchPageB = vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk());
      const engineA = createQuizSession({
        storage: storageA,
        fetchPage: fetchPageA,
        generateSessionId: () => 'summary-tab-a',
      });
      const engineB = createQuizSession({
        storage: storageB,
        fetchPage: fetchPageB,
        generateSessionId: () => 'active-tab-b',
      });

      const wrapper = mount(QuizView, {
        props: {tab: 'start', session: engineA, storage: storageA},
      });
      try {
        // Helper: finish a 2-question round in Tab A with 1 wrong answer so all summary buttons appear.
        const reachSummaryInTabA = async () => {
          backend.removeItem(QUIZ_STORAGE_KEYS.session);
          storageA.reloadSession();
          await engineA.startRandomRound();
          engineA.answer(22507); // wrong answer for harbor -> recorded in wrong book & retry list
          await engineA.next();
          engineA.answer(engineA.currentQuestion.value!.answer_id);
          await engineA.next();
          await flushPromises();
          expect(engineA.phase.value).toBe('summary');
          await engineB.startRandomRound();
          engineB.answer(10421);
        };

        // 1. Summary "Back to settings" leaves summary without deleting Tab B's round.
        await reachSummaryInTabA();
        const rawB1 = backend.getItem(QUIZ_STORAGE_KEYS.session);
        await wrapper.find('.quiz-summary-setup-btn').trigger('click');
        await nextTick();
        expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(rawB1);
        expect(wrapper.find('.quiz-resume-card').exists()).toBe(true);

        // 2. Summary "Next round" refuses to overwrite Tab B's round and shows the resume card.
        await reachSummaryInTabA();
        const rawB2 = backend.getItem(QUIZ_STORAGE_KEYS.session);
        const callsBeforeNext = fetchPageA.mock.calls.length;
        await wrapper.find('.quiz-summary-next-btn').trigger('click');
        await flushPromises();
        expect(fetchPageA).toHaveBeenCalledTimes(callsBeforeNext);
        expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(rawB2);
        expect(wrapper.find('.quiz-resume-card').exists()).toBe(true);

        // 3. Summary "Retest wrong answers" refuses to overwrite Tab B's round and shows the resume card.
        await reachSummaryInTabA();
        const rawB3 = backend.getItem(QUIZ_STORAGE_KEYS.session);
        await wrapper.find('.quiz-summary-retry-wrong-btn').trigger('click');
        await nextTick();
        expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(rawB3);
        expect(wrapper.find('.quiz-resume-card').exists()).toBe(true);

        // 4. Summary "Practice wrong book" prompts before discarding Tab B's round.
        await reachSummaryInTabA();
        const rawB4 = backend.getItem(QUIZ_STORAGE_KEYS.session);
        await wrapper.find('.quiz-summary-practice-btn').trigger('click');
        await nextTick();
        expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(true);
        expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(rawB4);
        await wrapper.find('.quiz-practice-confirm-cancel-btn').trigger('click');
        await nextTick();

        // 5. Error screen "Back to settings" also leaves Tab B's round untouched.
        backend.removeItem(QUIZ_STORAGE_KEYS.session);
        storageA.reloadSession();
        failA = true;
        await engineA.startRandomRound();
        await flushPromises();
        expect(engineA.phase.value).toBe('error');
        await engineB.startRandomRound();
        engineB.answer(10421);
        const rawB5 = backend.getItem(QUIZ_STORAGE_KEYS.session);
        await wrapper.find('.quiz-error-setup-btn').trigger('click');
        await nextTick();
        expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(rawB5);
        expect(wrapper.find('.quiz-resume-card').exists()).toBe(true);
      } finally {
        wrapper.unmount();
        engineA.dispose();
        engineB.dispose();
      }
    });

    it('blocks repeated Enter and Space keydowns on the practice discard confirmation submit button', async () => {
      const backend = createMemoryStorage();
      const storage = createQuizStorage({storage: backend});
      storage.recordWrong({
        word: 'harbor',
        id: 10421,
        datasetVersion: 42,
        diff: 3,
        senses: [{pos: 'n', zh: '港口'}],
      });
      const engine = createQuizSession({
        storage,
        fetchPage: vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk()),
      });
      const wrapper = mount(QuizView, {
        attachTo: document.body,
        props: {tab: 'start', session: engine, storage},
      });
      try {
        await engine.startRandomRound();
        await wrapper.setProps({tab: 'wrongbook'});
        await wrapper.find('.quiz-wrongbook-practice-btn').trigger('click');
        await nextTick();

        const submitEl = wrapper.find('.quiz-practice-confirm-submit-btn').element;
        expect(document.activeElement).toBe(submitEl);

        const repeatEnter = new KeyboardEvent('keydown', {
          key: 'Enter',
          repeat: true,
          bubbles: true,
          cancelable: true,
        });
        submitEl.dispatchEvent(repeatEnter);
        expect(repeatEnter.defaultPrevented).toBe(true);

        const repeatSpace = new KeyboardEvent('keydown', {
          key: ' ',
          repeat: true,
          bubbles: true,
          cancelable: true,
        });
        submitEl.dispatchEvent(repeatSpace);
        expect(repeatSpace.defaultPrevented).toBe(true);

        const freshEnter = new KeyboardEvent('keydown', {
          key: 'Enter',
          repeat: false,
          bubbles: true,
          cancelable: true,
        });
        submitEl.dispatchEvent(freshEnter);
        expect(freshEnter.defaultPrevented).toBe(false);
      } finally {
        wrapper.unmount();
        engine.dispose();
      }
    });

    it('recomputes eligible practice words on confirmation and keeps the running round if none remain', async () => {
      const backend = createMemoryStorage();
      const storageA = createQuizStorage({storage: backend});
      const storageB = createQuizStorage({storage: backend});
      storageA.recordWrong({
        word: 'harbor',
        id: 10421,
        datasetVersion: 42,
        diff: 3,
        senses: [{pos: 'n', zh: '港口'}],
      });
      storageA.recordWrong({
        word: 'meadow',
        id: 22507,
        datasetVersion: 42,
        diff: 3,
        senses: [{pos: 'n', zh: '草地'}],
      });

      const fixtureReview = cloneJson(reviewFixture as unknown as QuizEnvelope<QuizReviewData>);
      const fetchReview = vi.fn<FetchQuizReviewFn>(async () => ({
        kind: 'ok',
        data: fixtureReview.data,
        meta: fixtureReview.meta,
      }));
      const engine = createQuizSession({
        storage: storageA,
        fetchPage: vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk()),
        fetchReview,
      });

      const wrapper = mount(QuizView, {
        props: {tab: 'start', session: engine, storage: storageA},
      });
      try {
        await engine.startRandomRound();
        await wrapper.setProps({tab: 'wrongbook'});

        // 1. Open practice confirmation, then mark one word mastered -> confirming starts only the remaining active word.
        await wrapper.find('.quiz-wrongbook-practice-btn').trigger('click');
        await nextTick();
        expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(true);

        storageA.markMastered('harbor');
        await nextTick();
        expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(true);

        await wrapper.find('.quiz-practice-confirm-submit-btn').trigger('click');
        await flushPromises();
        expect(fetchReview).toHaveBeenCalledTimes(1);
        expect(fetchReview.mock.calls[0]?.[0].words).toEqual(['meadow']);

        // 2. Start another running round; open confirmation, then delete the last active word in another tab (no storage event) -> confirming closes box and keeps the running round.
        await engine.startRandomRound();
        const runningSessionId = engine.session.value!.sessionId;
        await wrapper.setProps({tab: 'wrongbook'});
        await wrapper.find('.quiz-wrongbook-practice-btn').trigger('click');
        await nextTick();
        expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(true);

        storageB.deleteWrongWord('meadow');
        await wrapper.find('.quiz-practice-confirm-submit-btn').trigger('click');
        await flushPromises();
        expect(fetchReview).toHaveBeenCalledTimes(1);
        expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(false);
        expect(engine.phase.value).toBe('answering');
        expect(engine.session.value?.sessionId).toBe(runningSessionId);

        // 3. Re-add a word and delete it in the same tab while confirmation is open -> confirmation closes and running round stays intact.
        storageA.recordWrong({
          word: 'harbor',
          id: 10421,
          datasetVersion: 42,
          diff: 3,
          senses: [{pos: 'n', zh: '港口'}],
        });
        await nextTick();
        await wrapper.find('.quiz-wrongbook-practice-btn').trigger('click');
        await nextTick();
        expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(true);

        await wrapper.find('.quiz-wrongbook-delete-btn').trigger('click');
        await nextTick();
        await wrapper.find('.quiz-wrongbook-confirm-delete-btn').trigger('click');
        await nextTick();
        expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(false);
        expect(engine.phase.value).toBe('answering');
        expect(engine.session.value?.sessionId).toBe(runningSessionId);
      } finally {
        wrapper.unmount();
        engine.dispose();
      }
    });

    it('starts practice from summary without an unfinished-round prompt when storage is blocked', async () => {
      const blockedStorage = createQuizStorage({storage: null});
      const fixtureReview = cloneJson(reviewFixture as unknown as QuizEnvelope<QuizReviewData>);
      const fetchReview = vi.fn<FetchQuizReviewFn>(async () => ({
        kind: 'ok',
        data: fixtureReview.data,
        meta: fixtureReview.meta,
      }));
      const engine = createQuizSession({
        storage: blockedStorage,
        fetchPage: vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk()),
        fetchReview,
      });

      const wrapper = mount(QuizView, {
        props: {tab: 'start', session: engine, storage: blockedStorage},
      });
      try {
        await engine.startRandomRound();
        engine.answer(22507); // wrong answer for harbor
        await engine.next();
        engine.answer(engine.currentQuestion.value!.answer_id);
        await engine.next();
        await flushPromises();
        expect(engine.phase.value).toBe('summary');

        await wrapper.find('.quiz-summary-practice-btn').trigger('click');
        await flushPromises();
        expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(false);
        expect(fetchReview).toHaveBeenCalledTimes(1);
      } finally {
        wrapper.unmount();
        engine.dispose();
      }
    });

    it('closes the practice confirmation when switching quiz sub-tabs so it never blocks quiz keys on start', async () => {
      const backend = createMemoryStorage();
      const storage = createQuizStorage({storage: backend});
      storage.recordWrong({
        word: 'harbor',
        id: 10421,
        datasetVersion: 42,
        diff: 3,
        senses: [{pos: 'n', zh: '港口'}],
      });
      const engine = createQuizSession({
        storage,
        fetchPage: vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk()),
      });
      const wrapper = mount(QuizView, {
        attachTo: document.body,
        props: {tab: 'start', session: engine, storage},
      });
      try {
        await engine.startRandomRound();
        expect(engine.phase.value).toBe('answering');

        // Open practice confirmation on wrongbook -> switching to history closes it.
        await wrapper.setProps({tab: 'wrongbook'});
        await wrapper.find('.quiz-wrongbook-practice-btn').trigger('click');
        await nextTick();
        expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(true);

        await wrapper.setProps({tab: 'history'});
        await nextTick();
        expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(false);

        // Re-open on wrongbook -> switching back to start closes it and leaves 1-4 shortcuts working.
        await wrapper.setProps({tab: 'wrongbook'});
        await wrapper.find('.quiz-wrongbook-practice-btn').trigger('click');
        await nextTick();
        expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(true);

        await wrapper.setProps({tab: 'start'});
        await nextTick();
        expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(false);

        window.dispatchEvent(new KeyboardEvent('keydown', {key: '1', cancelable: true}));
        await nextTick();
        expect(engine.phase.value).toBe('revealed');
        expect(engine.progress.value.answered).toBe(1);
      } finally {
        wrapper.unmount();
        engine.dispose();
      }
    });

    it('restores focus on Quiz Retry (fail again, success to question prompt, and moved focus)', async () => {
      const backend = createMemoryStorage();
      const storage = createQuizStorage({storage: backend});
      let calls = 0;
      let resolveFetch: ((res: Awaited<ReturnType<FetchQuizPageFn>>) => void) | null = null;
      const engine = createQuizSession({
        storage,
        fetchPage: vi.fn<FetchQuizPageFn>(() => {
          calls += 1;
          if (calls === 1) {
            return Promise.resolve({kind: 'error', status: 500, message: rawMessage('boom')});
          }
          return new Promise((resolve) => {
            resolveFetch = resolve;
          });
        }),
      });
      const wrapper = mount(QuizView, {
        attachTo: document.body,
        props: {tab: 'start', session: engine, storage},
      });
      try {
        await engine.startRandomRound();
        await nextTick();
        expect(engine.phase.value).toBe('error');

        // 1. Retry fails again -> focus lands on the new Retry button.
        const retry1 = wrapper.get<HTMLButtonElement>('.quiz-retry-btn');
        retry1.element.focus();
        await retry1.trigger('click');
        resolveFetch!({kind: 'error', status: 500, message: rawMessage('boom 2')});
        resolveFetch = null;
        await flushPromises();
        await nextTick();
        const retry2 = wrapper.get<HTMLButtonElement>('.quiz-retry-btn');
        expect(document.activeElement).toBe(retry2.element);

        // 2. Reader moves focus to a subtab while Retry loads -> focus stays on the subtab.
        await retry2.trigger('click');
        const wrongTab = wrapper.get<HTMLButtonElement>('.quiz-subtab[data-quiz-tab="wrongbook"]').element;
        wrongTab.focus();
        resolveFetch!({kind: 'error', status: 500, message: rawMessage('boom 3')});
        resolveFetch = null;
        await flushPromises();
        await nextTick();
        expect(document.activeElement).toBe(wrongTab);

        // 3. Retry succeeds while focused -> focus moves to the question prompt heading (not an option button).
        const retry3 = wrapper.get<HTMLButtonElement>('.quiz-retry-btn');
        retry3.element.focus();
        await retry3.trigger('click');
        resolveFetch!(makeRandomFixtureOk());
        resolveFetch = null;
        await flushPromises();
        await nextTick();
        expect(engine.phase.value).toBe('answering');
        expect(document.activeElement).toBe(wrapper.get('.quiz-prompt-focus').element);
      } finally {
        wrapper.unmount();
        engine.dispose();
      }
    });

    it('restores focus when Quiz Start, Abandon, Discard, Finish, Summary back-to-setup, and empty CTAs unmount', async () => {
      const backend = createMemoryStorage();
      const storage = createQuizStorage({storage: backend});
      const engine = createQuizSession({
        storage,
        fetchPage: vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk()),
      });
      const wrapper = mount(QuizView, {
        attachTo: document.body,
        props: {tab: 'start', session: engine, storage},
      });
      try {
        // 1. Start quiz -> focus moves to question prompt heading.
        const startBtn = wrapper.get<HTMLButtonElement>('.quiz-start-btn');
        startBtn.element.focus();
        await startBtn.trigger('click');
        await flushPromises();
        await nextTick();
        expect(document.activeElement).toBe(wrapper.get('.quiz-prompt-focus').element);

        // 2. Abandon active round -> focus moves to quiz heading.
        const abandonBtn = wrapper.get<HTMLButtonElement>('.quiz-abandon-btn');
        abandonBtn.element.focus();
        await abandonBtn.trigger('click');
        await flushPromises();
        await nextTick();
        expect(engine.phase.value).toBe('idle');
        expect(document.activeElement).toBe(wrapper.get('.quiz-page-title').element);

        // 3. Finish all questions in a round -> focus moves to quiz heading on summary, and stays there on Back to setup.
        await engine.startRandomRound();
        await flushPromises();
        await nextTick();
        const total = engine.progress.value.total;
        for (let i = 0; i < total; i += 1) {
          const q = engine.currentQuestion.value!;
          engine.answer(q.answer_id);
          await nextTick();
          const nextBtn = wrapper.get<HTMLButtonElement>('.quiz-next-btn');
          nextBtn.element.focus();
          await nextBtn.trigger('click');
          await flushPromises();
          await nextTick();
        }
        expect(engine.phase.value).toBe('summary');
        expect(document.activeElement).toBe(wrapper.get('.quiz-page-title').element);

        const summarySetupBtn = wrapper.get<HTMLButtonElement>('.quiz-summary-setup-btn');
        summarySetupBtn.element.focus();
        await summarySetupBtn.trigger('click');
        await flushPromises();
        await nextTick();
        expect(engine.phase.value).toBe('idle');
        expect(document.activeElement).toBe(wrapper.get('.quiz-page-title').element);

        // 4. Discard resumable round -> focus moves to quiz heading.
        await engine.startRandomRound();
        engine.answer(engine.currentQuestion.value!.answer_id);
        await nextTick();
        wrapper.unmount();
        const engine2 = createQuizSession({
          storage,
          fetchPage: vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk()),
        });
        const w2 = mount(QuizView, {
          attachTo: document.body,
          props: {tab: 'start', session: engine2, storage},
        });
        try {
          await nextTick();
          const discardBtn = w2.get<HTMLButtonElement>('.quiz-resume-discard-btn');
          discardBtn.element.focus();
          await discardBtn.trigger('click');
          await flushPromises();
          await nextTick();
          expect(w2.find('.quiz-resume-card').exists()).toBe(false);
          expect(document.activeElement).toBe(w2.get('.quiz-page-title').element);

          // 5. WrongBook empty CTA -> switches to start and focuses quiz heading.
          await w2.setProps({tab: 'wrongbook'});
          await nextTick();
          const emptyCta = w2.get<HTMLButtonElement>('.quiz-wrongbook-empty-cta');
          emptyCta.element.focus();
          await emptyCta.trigger('click');
          await nextTick();
          expect(w2.emitted('tab-change')?.at(-1)).toEqual(['start']);
          expect(document.activeElement).toBe(w2.get('.quiz-page-title').element);
        } finally {
          w2.unmount();
          engine2.dispose();
        }
      } finally {
        wrapper.unmount();
        engine.dispose();
      }
    });

    it('does not steal focus when a slow next quiz batch arrives after the reader moved focus outside the quiz', async () => {
      const backend = createMemoryStorage();
      const storage = createQuizStorage({storage: backend});
      const baseQ = makeLongLabelQuestion();
      const q2 = cloneJson(baseQ);
      q2.prompt.word = 'secondword';
      let reviewCall = 0;
      let resolveBatch2: ((res: Awaited<ReturnType<FetchQuizReviewFn>>) => void) | null = null;
      const fetchReview = vi.fn<FetchQuizReviewFn>((words) => {
        reviewCall += 1;
        if (reviewCall === 1) {
          return Promise.resolve({
            kind: 'ok' as const,
            data: {questions: [baseQ], unavailable: []},
            meta: makeMeta({count: 1}),
          });
        }
        return new Promise((resolve) => {
          resolveBatch2 = resolve;
          void words;
        });
      });
      const engine = createQuizSession({
        storage,
        fetchPage: vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk()),
        fetchReview,
      });
      const outsideBtn = document.createElement('button');
      outsideBtn.textContent = 'Theme';
      document.body.append(outsideBtn);

      const wrapper = mount(QuizView, {
        attachTo: document.body,
        props: {tab: 'start', session: engine, storage},
      });
      try {
        // 1. Start a 2-batch review round (11 words: first batch of 10 returns 1 question, then 2nd request loads lazily).
        const reviewWords = Array.from({length: 11}, (_, i) => `word${i}`);
        await engine.startReviewRound(reviewWords);
        await flushPromises();
        await nextTick();
        expect(engine.phase.value).toBe('answering');

        // Answer Q1 and press Next -> enters 'loading' while batch 2 is pending.
        engine.answer(baseQ.answer_id);
        await nextTick();
        const nextBtn = wrapper.get<HTMLButtonElement>('.quiz-next-btn');
        nextBtn.element.focus();
        await nextBtn.trigger('click');
        await nextTick();
        expect(engine.phase.value).toBe('loading');

        // Reader moves focus outside the quiz (e.g. header theme button) while batch 2 loads.
        outsideBtn.focus();
        expect(document.activeElement).toBe(outsideBtn);

        resolveBatch2!({
          kind: 'ok',
          data: {questions: [q2], unavailable: []},
          meta: makeMeta({count: 1}),
        });
        resolveBatch2 = null;
        await flushPromises();
        await nextTick();
        expect(engine.phase.value).toBe('answering');
        expect(wrapper.get('.quiz-prompt-focus').text()).toContain('secondword');
        expect(document.activeElement).toBe(outsideBtn);
      } finally {
        wrapper.unmount();
        engine.dispose();
        outsideBtn.remove();
      }
    });

    it('keeps focus on a quiz subtab when the reader tabs to Wrong Book while the next batch loads, and still focuses the new prompt on normal Next', async () => {
      const backend = createMemoryStorage();
      const storage = createQuizStorage({storage: backend});
      const baseQ = makeLongLabelQuestion();
      const q2 = cloneJson(baseQ);
      q2.prompt.word = 'secondword';
      const q3 = cloneJson(baseQ);
      q3.prompt.word = 'thirdword';
      let reviewCall = 0;
      let resolveBatch2: ((res: Awaited<ReturnType<FetchQuizReviewFn>>) => void) | null = null;
      const fetchReview = vi.fn<FetchQuizReviewFn>(() => {
        reviewCall += 1;
        if (reviewCall === 1) {
          return Promise.resolve({
            kind: 'ok' as const,
            data: {questions: [baseQ, q2], unavailable: []},
            meta: makeMeta({count: 2}),
          });
        }
        return new Promise((resolve) => {
          resolveBatch2 = resolve;
        });
      });
      const engine = createQuizSession({
        storage,
        fetchPage: vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk()),
        fetchReview,
      });

      const wrapper = mount(QuizView, {
        attachTo: document.body,
        props: {tab: 'start', session: engine, storage},
      });
      try {
        const reviewWords = Array.from({length: 11}, (_, i) => `word${i}`);
        await engine.startReviewRound(reviewWords);
        await flushPromises();
        await nextTick();
        expect(engine.phase.value).toBe('answering');

        // 1. Fast buffered Next (via Enter key from body) moves focus to Q2 prompt through QuizView.onNext.
        engine.answer(baseQ.answer_id);
        await nextTick();
        (document.activeElement as HTMLElement | null)?.blur?.();
        window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', cancelable: true}));
        await flushPromises();
        await nextTick();
        expect(wrapper.get('.quiz-prompt-focus').text()).toContain('secondword');
        expect(document.activeElement).toBe(wrapper.get('.quiz-prompt-focus').element);

        // 2. Slow Next entering loading: tabbing to the real Wrong Book subtab inside .quiz-stage keeps focus there.
        engine.answer(q2.answer_id);
        await nextTick();
        const nextBtn = wrapper.get<HTMLButtonElement>('.quiz-next-btn');
        nextBtn.element.focus();
        await nextBtn.trigger('click');
        await nextTick();
        expect(engine.phase.value).toBe('loading');

        const wrongBookTab = wrapper.get<HTMLButtonElement>(
          '.quiz-subtab[data-quiz-tab="wrongbook"]',
        ).element;
        wrongBookTab.focus();
        expect(document.activeElement).toBe(wrongBookTab);

        resolveBatch2!({
          kind: 'ok',
          data: {questions: [q3], unavailable: []},
          meta: makeMeta({count: 1}),
        });
        resolveBatch2 = null;
        await flushPromises();
        await nextTick();
        expect(engine.phase.value).toBe('answering');
        expect(wrapper.get('.quiz-prompt-focus').text()).toContain('thirdword');
        expect(document.activeElement).toBe(wrongBookTab);
      } finally {
        wrapper.unmount();
        engine.dispose();
      }
    });

    it('stops and asks again when confirming practice finds a newer or replaced stored round', async () => {
      const backend = createMemoryStorage();
      const storageA = createQuizStorage({storage: backend});
      const storageB = createQuizStorage({storage: backend});
      storageA.recordWrong({
        word: 'harbor',
        id: 10421,
        datasetVersion: 42,
        diff: 3,
        senses: [{pos: 'n', zh: '港口'}],
      });

      const fixtureRandom = cloneJson(randomFixture as unknown as QuizEnvelope<QuizRandomData>);
      const fixtureReview = cloneJson(reviewFixture as unknown as QuizEnvelope<QuizReviewData>);
      const fetchReview = vi.fn<FetchQuizReviewFn>(async () => ({
        kind: 'ok',
        data: fixtureReview.data,
        meta: fixtureReview.meta,
      }));
      const q0 = fixtureRandom.data.questions[0]!;
      const q1 = fixtureRandom.data.questions[1]!;

      // Part 1: resumable session in storage is replaced by another tab before confirmation click.
      storageB.saveSession({
        sessionId: 'round-a',
        source: 'random',
        mode: 'en-zh',
        diff: 3,
        roundSize: 10,
        deck: {
          seed: '00112233445566778899aabbccddeeff',
          revision: 'q1.42',
          nextOffset: 2,
          candidateTotal: 20,
        },
        questions: [
          {...q0, kind: 'en-zh'},
          {...q1, kind: 'en-zh'},
        ],
        answers: [
          {
            selectedOptionId: q0.answer_id,
            correct: true,
            answeredAt: '2026-12-15T08:00:01.000Z',
          },
        ],
        currentIndex: 0,
        revealed: true,
        pendingReviewWords: [],
        startedAt: '2026-12-15T08:00:00.000Z',
        updatedAt: '2026-12-15T08:00:01.000Z',
        datasetVersion: 42,
      });
      storageA.reloadSession();

      const engine = createQuizSession({
        storage: storageA,
        fetchPage: vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk()),
        fetchReview,
      });
      const wrapper = mount(QuizView, {
        attachTo: document.body,
        props: {tab: 'wrongbook', session: engine, storage: storageA},
      });
      try {
        await wrapper.find('.quiz-wrongbook-practice-btn').trigger('click');
        await nextTick();
        expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(true);
        expect(wrapper.find('.quiz-practice-confirm-box').text()).toContain('1/10');

        // Tab B replaces storage with a newer round (no storage event fired in Tab A).
        storageB.saveSession({
          sessionId: 'round-b',
          source: 'random',
          mode: 'en-zh',
          diff: 3,
          roundSize: 10,
          deck: {
            seed: 'ffeeddccbbaa99887766554433221100',
            revision: 'q1.42',
            nextOffset: 2,
            candidateTotal: 20,
          },
          questions: [
            {...q0, kind: 'en-zh'},
            {...q1, kind: 'en-zh'},
          ],
          answers: [
            {
              selectedOptionId: q0.answer_id,
              correct: true,
              answeredAt: '2026-12-15T08:01:01.000Z',
            },
            {
              selectedOptionId: q1.answer_id,
              correct: true,
              answeredAt: '2026-12-15T08:01:05.000Z',
            },
          ],
          currentIndex: 1,
          revealed: true,
          pendingReviewWords: [],
          startedAt: '2026-12-15T08:01:00.000Z',
          updatedAt: '2026-12-15T08:01:05.000Z',
          datasetVersion: 42,
        });

        // First confirmation is refused: round-b stays stored, tab stays on wrongbook, and confirmation stays open for round-b.
        await wrapper.find('.quiz-practice-confirm-submit-btn').trigger('click');
        await flushPromises();
        await nextTick();
        expect(fetchReview).not.toHaveBeenCalled();
        expect(wrapper.emitted('tab-change')).toBeUndefined();
        storageB.reloadSession();
        expect(storageB.session.value?.sessionId).toBe('round-b');
        expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(true);
        expect(wrapper.find('.quiz-practice-confirm-box').text()).toContain('2/10');
        expect(document.activeElement).toBe(
          wrapper.find('.quiz-practice-confirm-submit-btn').element,
        );

        // Second confirmation knowingly discards round-b and starts practice.
        await wrapper.find('.quiz-practice-confirm-submit-btn').trigger('click');
        await flushPromises();
        expect(fetchReview).toHaveBeenCalledTimes(1);
        expect(wrapper.emitted('tab-change')).toEqual([['start']]);
        expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(false);

        // Part 2: active round in Tab A is advanced on the same sessionId in Tab B before confirmation click.
        await wrapper.setProps({tab: 'start'});
        await engine.startRandomRound();
        engine.answer(engine.currentQuestion.value!.answer_id);
        const activeSnapshot = cloneJson(engine.session.value!);
        await wrapper.setProps({tab: 'wrongbook'});
        await wrapper.find('.quiz-wrongbook-practice-btn').trigger('click');
        await nextTick();
        expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(true);

        // Tab B advances the same sessionId to 2 answered.
        const advanced = cloneJson(activeSnapshot);
        advanced.currentIndex = 1;
        advanced.revealed = true;
        advanced.answers.push({
          selectedOptionId: advanced.questions[1]!.answer_id,
          correct: true,
          answeredAt: '2026-12-15T08:05:00.000Z',
        });
        advanced.updatedAt = '2026-12-15T08:05:00.000Z';
        storageB.saveSession(advanced);

        // First confirmation refuses to wipe the advanced round and asks again.
        await wrapper.find('.quiz-practice-confirm-submit-btn').trigger('click');
        await flushPromises();
        await nextTick();
        expect(fetchReview).toHaveBeenCalledTimes(1);
        storageB.reloadSession();
        expect(storageB.session.value?.answers).toHaveLength(2);
        expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(true);
        expect(wrapper.find('.quiz-practice-confirm-box').text()).toContain('2/');

        // Confirming again discards the advanced round and starts practice.
        await wrapper.find('.quiz-practice-confirm-submit-btn').trigger('click');
        await flushPromises();
        expect(fetchReview).toHaveBeenCalledTimes(2);
      } finally {
        wrapper.unmount();
        engine.dispose();
        storageA.dispose();
        storageB.dispose();
      }
    });

    it('keeps focus on the button on a refused discard without stealing focus when the reader moved on', async () => {
      const backend = createMemoryStorage();
      const storageA = createQuizStorage({storage: backend});
      const storageB = createQuizStorage({storage: backend});
      storageA.recordWrong({
        word: 'harbor',
        id: 10421,
        datasetVersion: 42,
        diff: 3,
        senses: [{pos: 'n', zh: '港口'}],
      });

      const fixtureRandom = cloneJson(randomFixture as unknown as QuizEnvelope<QuizRandomData>);
      const fixtureReview = cloneJson(reviewFixture as unknown as QuizEnvelope<QuizReviewData>);
      const q0 = fixtureRandom.data.questions[0]!;
      const q1 = fixtureRandom.data.questions[1]!;

      const makeStoredRound = (sessionId: string, answeredCount: 1 | 2) => ({
        sessionId,
        source: 'random' as const,
        mode: 'en-zh' as const,
        diff: 3 as const,
        roundSize: 10 as const,
        deck: {
          seed: '00112233445566778899aabbccddeeff',
          revision: 'q1.42',
          nextOffset: 2,
          candidateTotal: 20,
        },
        questions: [
          {...q0, kind: 'en-zh' as const},
          {...q1, kind: 'en-zh' as const},
        ],
        answers:
          answeredCount === 1
            ? [{selectedOptionId: q0.answer_id, correct: true, answeredAt: '2026-12-15T08:00:01.000Z'}]
            : [
                {selectedOptionId: q0.answer_id, correct: true, answeredAt: '2026-12-15T08:00:01.000Z'},
                {selectedOptionId: q1.answer_id, correct: true, answeredAt: '2026-12-15T08:01:05.000Z'},
              ],
        currentIndex: answeredCount - 1,
        revealed: true,
        pendingReviewWords: [] as string[],
        startedAt: '2026-12-15T08:00:00.000Z',
        updatedAt: '2026-12-15T08:01:05.000Z',
        datasetVersion: 42,
      });

      storageB.saveSession(makeStoredRound('round-a', 1));
      storageA.reloadSession();

      const engine = createQuizSession({
        storage: storageA,
        fetchPage: vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk()),
        fetchReview: vi.fn<FetchQuizReviewFn>(async () => ({
          kind: 'ok',
          data: fixtureReview.data,
          meta: fixtureReview.meta,
        })),
      });
      const outsideBtn = document.createElement('button');
      outsideBtn.textContent = 'Theme';
      document.body.append(outsideBtn);

      const wrapper = mount(QuizView, {
        attachTo: document.body,
        props: {
          tab: 'wrongbook',
          session: engine,
          storage: storageA,
        },
      });
      try {
        // 1. Practice confirmation refused while focused on its button -> stays open, focus stays on its button.
        await wrapper.find('.quiz-wrongbook-practice-btn').trigger('click');
        await nextTick();
        const confirmBtn = wrapper.get<HTMLButtonElement>('.quiz-practice-confirm-submit-btn');
        expect(document.activeElement).toBe(confirmBtn.element);

        storageB.saveSession(makeStoredRound('round-b', 2));
        await confirmBtn.trigger('click');
        await flushPromises();
        await nextTick();
        expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(true);
        expect(wrapper.find('.quiz-practice-confirm-box').text()).toContain('2/10');
        expect(document.activeElement).toBe(
          wrapper.get<HTMLButtonElement>('.quiz-practice-confirm-submit-btn').element,
        );

        // 2. If the reader moved focus elsewhere before a refused confirmation click, do not steal focus back.
        storageB.saveSession(makeStoredRound('round-c', 1));
        outsideBtn.focus();
        expect(document.activeElement).toBe(outsideBtn);
        await wrapper.get<HTMLButtonElement>('.quiz-practice-confirm-submit-btn').trigger('click');
        await flushPromises();
        await nextTick();
        expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(true);
        expect(document.activeElement).toBe(outsideBtn);

        // 3. Setup resume-card Discard refused -> card stays open with newer round, focus stays on Discard button.
        await wrapper.setProps({tab: 'start'});
        await nextTick();
        const discardBtn = wrapper.get<HTMLButtonElement>('.quiz-resume-discard-btn');
        discardBtn.element.focus();
        storageB.saveSession(makeStoredRound('round-d', 2));
        await discardBtn.trigger('click');
        await flushPromises();
        await nextTick();
        expect(wrapper.find('.quiz-resume-card').exists()).toBe(true);
        expect(wrapper.find('.quiz-resume-card').text()).toContain('2/10');
        expect(document.activeElement).toBe(
          wrapper.get<HTMLButtonElement>('.quiz-resume-discard-btn').element,
        );

        // Second Discard knowingly clears round-d and moves focus to the quiz heading.
        await wrapper.get<HTMLButtonElement>('.quiz-resume-discard-btn').trigger('click');
        await flushPromises();
        await nextTick();
        expect(wrapper.find('.quiz-resume-card').exists()).toBe(false);
        expect(document.activeElement).toBe(wrapper.get('.quiz-page-title').element);
      } finally {
        wrapper.unmount();
        engine.dispose();
        storageA.dispose();
        storageB.dispose();
        outsideBtn.remove();
      }
    });

    it('moves focus to the session notice when the error card disappears due to another tab, unless focus moved away', async () => {
      window.localStorage.removeItem(QUIZ_STORAGE_KEYS.prefs);
      window.localStorage.removeItem(QUIZ_STORAGE_KEYS.session);
      window.localStorage.removeItem(QUIZ_STORAGE_KEYS.wrongBook);
      window.localStorage.removeItem(QUIZ_STORAGE_KEYS.history);

      const storageA = createQuizStorage({storage: window.localStorage});
      const storageB = createQuizStorage({storage: window.localStorage});
      const fixtureRandom = cloneJson(randomFixture as unknown as QuizEnvelope<QuizRandomData>);
      const q0 = fixtureRandom.data.questions[0]!;
      const q1 = fixtureRandom.data.questions[1]!;

      const engine = createQuizSession({
        storage: storageA,
        fetchReview: vi.fn<FetchQuizReviewFn>(async () => ({
          kind: 'error',
          status: 500,
          message: rawMessage('boom'),
        })),
      });
      const outsideBtn = document.createElement('button');
      outsideBtn.textContent = 'Theme';
      document.body.append(outsideBtn);

      const wrapper = mount(QuizView, {
        attachTo: document.body,
        props: {tab: 'start', session: engine, storage: storageA},
      });
      try {
        // 1. Focus is on Retry inside the error card; Tab B replaces storage and fires a storage event.
        await engine.startReviewRound(['harbor']);
        await flushPromises();
        await nextTick();
        expect(engine.phase.value).toBe('error');
        const retryBtn = wrapper.get<HTMLButtonElement>('.quiz-retry-btn');
        retryBtn.element.focus();
        expect(document.activeElement).toBe(retryBtn.element);

        storageB.saveSession({
          sessionId: 'tab-b-round-1',
          source: 'random',
          mode: 'en-zh',
          diff: 3,
          roundSize: 10,
          deck: {
            seed: '00112233445566778899aabbccddeeff',
            revision: 'q1.42',
            nextOffset: 2,
            candidateTotal: 20,
          },
          questions: [
            {...q0, kind: 'en-zh'},
            {...q1, kind: 'en-zh'},
          ],
          answers: [
            {
              selectedOptionId: q0.answer_id,
              correct: true,
              answeredAt: '2026-12-15T08:00:01.000Z',
            },
          ],
          currentIndex: 0,
          revealed: true,
          pendingReviewWords: [],
          startedAt: '2026-12-15T08:00:00.000Z',
          updatedAt: '2026-12-15T08:00:01.000Z',
          datasetVersion: 42,
        });
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: QUIZ_STORAGE_KEYS.session,
            storageArea: window.localStorage,
          }),
        );
        await nextTick();
        await nextTick();

        expect(engine.phase.value).toBe('idle');
        expect(wrapper.find('.quiz-error-card').exists()).toBe(false);
        const notice = wrapper.get<HTMLElement>('.quiz-session-notice');
        expect(document.activeElement).toBe(notice.element);

        // 2. Focus moved outside the error card before another tab replaces storage -> focus stays where the reader put it.
        storageA.clearSession();
        await engine.startReviewRound(['harbor']);
        await flushPromises();
        await nextTick();
        expect(engine.phase.value).toBe('error');
        outsideBtn.focus();
        expect(document.activeElement).toBe(outsideBtn);

        storageB.saveSession({
          sessionId: 'tab-b-round-2',
          source: 'random',
          mode: 'en-zh',
          diff: 3,
          roundSize: 10,
          deck: {
            seed: 'ffeeddccbbaa99887766554433221100',
            revision: 'q1.42',
            nextOffset: 2,
            candidateTotal: 20,
          },
          questions: [
            {...q0, kind: 'en-zh'},
            {...q1, kind: 'en-zh'},
          ],
          answers: [],
          currentIndex: 0,
          revealed: false,
          pendingReviewWords: [],
          startedAt: '2026-12-15T08:05:00.000Z',
          updatedAt: '2026-12-15T08:05:00.000Z',
          datasetVersion: 42,
        });
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: QUIZ_STORAGE_KEYS.session,
            storageArea: window.localStorage,
          }),
        );
        await nextTick();
        await nextTick();

        expect(engine.phase.value).toBe('idle');
        expect(wrapper.find('.quiz-error-card').exists()).toBe(false);
        expect(wrapper.find('.quiz-session-notice').exists()).toBe(true);
        expect(document.activeElement).toBe(outsideBtn);
      } finally {
        wrapper.unmount();
        engine.dispose();
        storageA.dispose();
        storageB.dispose();
        outsideBtn.remove();
        window.localStorage.removeItem(QUIZ_STORAGE_KEYS.prefs);
        window.localStorage.removeItem(QUIZ_STORAGE_KEYS.session);
        window.localStorage.removeItem(QUIZ_STORAGE_KEYS.wrongBook);
        window.localStorage.removeItem(QUIZ_STORAGE_KEYS.history);
      }
    });

    it('keeps Discard, Start new, Practice confirmation, and Resume->Abandon working in read-only mode without modifying localStorage', async () => {
      const fixtureRandom = cloneJson(randomFixture as unknown as QuizEnvelope<QuizRandomData>);
      const fixtureReview = cloneJson(reviewFixture as unknown as QuizEnvelope<QuizReviewData>);
      const q0 = fixtureRandom.data.questions[0]!;
      const q1 = fixtureRandom.data.questions[1]!;

      const seedReadonlyBackend = () => {
        const backend = createMemoryStorage();
        const seed = createQuizStorage({storage: backend});
        seed.recordWrong({
          word: 'harbor',
          id: 10421,
          datasetVersion: 42,
          diff: 3,
          senses: [{pos: 'n', zh: '港口'}],
        });
        seed.saveSession({
          sessionId: 'ro-round-1',
          source: 'random',
          mode: 'en-zh',
          diff: 3,
          roundSize: 10,
          deck: {
            seed: '00112233445566778899aabbccddeeff',
            revision: 'q1.42',
            nextOffset: 2,
            candidateTotal: 20,
          },
          questions: [
            {...q0, kind: 'en-zh'},
            {...q1, kind: 'en-zh'},
          ],
          answers: [
            {
              selectedOptionId: q0.answer_id,
              correct: true,
              answeredAt: '2026-12-16T08:00:01.000Z',
            },
          ],
          currentIndex: 0,
          revealed: true,
          pendingReviewWords: [],
          startedAt: '2026-12-16T08:00:00.000Z',
          updatedAt: '2026-12-16T08:00:01.000Z',
          datasetVersion: 42,
        });
        seed.dispose();
        const futureHistory = JSON.stringify({schemaVersion: QUIZ_SCHEMA_VERSION + 1, data: {}});
        backend.setItem(QUIZ_STORAGE_KEYS.history, futureHistory);
        return {
          backend,
          sessionBefore: backend.getItem(QUIZ_STORAGE_KEYS.session),
          historyBefore: futureHistory,
        };
      };

      const makeFetchers = () => ({
        fetchPage: vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk()),
        fetchReview: vi.fn<FetchQuizReviewFn>(async () => ({
          kind: 'ok',
          data: fixtureReview.data,
          meta: fixtureReview.meta,
        })),
      });

      // 1. Discard on the resume card removes the card in memory while keeping storage untouched.
      {
        const {backend, sessionBefore, historyBefore} = seedReadonlyBackend();
        const storage = createQuizStorage({storage: backend});
        const engine = createQuizSession({storage, ...makeFetchers()});
        const wrapper = mount(QuizView, {
          attachTo: document.body,
          props: {tab: 'start', session: engine, storage},
        });
        try {
          expect(storage.storageMode.value).toBe('readonly');
          expect(wrapper.find('.quiz-storage-notice.is-readonly').exists()).toBe(true);
          expect(wrapper.find('.quiz-resume-card').exists()).toBe(true);

          await wrapper.get('.quiz-resume-discard-btn').trigger('click');
          await flushPromises();
          await nextTick();
          expect(wrapper.find('.quiz-resume-card').exists()).toBe(false);
          expect(wrapper.find('.quiz-storage-notice.is-readonly').exists()).toBe(true);
          expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(sessionBefore);
          expect(backend.getItem(QUIZ_STORAGE_KEYS.history)).toBe(historyBefore);
        } finally {
          wrapper.unmount();
          engine.dispose();
          storage.dispose();
        }
      }

      // 2. "Discard saved progress & start new" starts a new round in memory while keeping storage untouched.
      {
        const {backend, sessionBefore, historyBefore} = seedReadonlyBackend();
        const storage = createQuizStorage({storage: backend});
        const engine = createQuizSession({storage, ...makeFetchers()});
        const wrapper = mount(QuizView, {
          attachTo: document.body,
          props: {tab: 'start', session: engine, storage},
        });
        try {
          expect(wrapper.find('.quiz-resume-card').exists()).toBe(true);
          await wrapper.get('.quiz-start-btn').trigger('click');
          await flushPromises();
          await nextTick();
          expect(engine.phase.value).toBe('answering');
          expect(wrapper.find('.quiz-option-btn').exists()).toBe(true);
          expect(wrapper.find('.quiz-resume-card').exists()).toBe(false);
          expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(sessionBefore);
          expect(backend.getItem(QUIZ_STORAGE_KEYS.history)).toBe(historyBefore);
        } finally {
          wrapper.unmount();
          engine.dispose();
          storage.dispose();
        }
      }

      // 3. Practice -> Confirm closes the confirmation and starts practice in memory while keeping storage untouched.
      {
        const {backend, sessionBefore, historyBefore} = seedReadonlyBackend();
        const storage = createQuizStorage({storage: backend});
        const fetchers = makeFetchers();
        const engine = createQuizSession({storage, ...fetchers});
        const wrapper = mount(QuizView, {
          attachTo: document.body,
          props: {tab: 'wrongbook', session: engine, storage},
        });
        try {
          await wrapper.get('.quiz-wrongbook-practice-btn').trigger('click');
          await nextTick();
          expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(true);

          await wrapper.get('.quiz-practice-confirm-submit-btn').trigger('click');
          await flushPromises();
          await nextTick();
          expect(wrapper.find('.quiz-practice-confirm-box').exists()).toBe(false);
          expect(wrapper.emitted('tab-change')).toEqual([['start']]);
          expect(fetchers.fetchReview).toHaveBeenCalledTimes(1);
          expect(engine.phase.value).toBe('answering');
          expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(sessionBefore);
          expect(backend.getItem(QUIZ_STORAGE_KEYS.history)).toBe(historyBefore);
        } finally {
          wrapper.unmount();
          engine.dispose();
          storage.dispose();
        }
      }

      // 4. Resume -> Abandon returns to setup without the resume card while keeping storage untouched.
      {
        const {backend, sessionBefore, historyBefore} = seedReadonlyBackend();
        const storage = createQuizStorage({storage: backend});
        const engine = createQuizSession({storage, ...makeFetchers()});
        const wrapper = mount(QuizView, {
          attachTo: document.body,
          props: {tab: 'start', session: engine, storage},
        });
        try {
          await wrapper.get('.quiz-resume-continue-btn').trigger('click');
          await flushPromises();
          await nextTick();
          expect(engine.phase.value).toBe('revealed');

          await wrapper.get('.quiz-abandon-btn').trigger('click');
          await flushPromises();
          await nextTick();
          expect(engine.phase.value).toBe('idle');
          expect(wrapper.find('.quiz-resume-card').exists()).toBe(false);
          expect(wrapper.find('.quiz-storage-notice.is-readonly').exists()).toBe(true);
          expect(backend.getItem(QUIZ_STORAGE_KEYS.session)).toBe(sessionBefore);
          expect(backend.getItem(QUIZ_STORAGE_KEYS.history)).toBe(historyBefore);
        } finally {
          wrapper.unmount();
          engine.dispose();
          storage.dispose();
        }
      }
    });

    it('continues in memory with the storage notice when removeItem or getItem throws on discard, start, or resume', async () => {
      const fixtureRandom = cloneJson(randomFixture as unknown as QuizEnvelope<QuizRandomData>);
      const q0 = fixtureRandom.data.questions[0]!;
      const q1 = fixtureRandom.data.questions[1]!;

      const makeFlakyBackend = () => {
        const map = new Map<string, string>();
        let failRemove = false;
        let failGet = false;
        const backend: Storage = {
          get length(): number {
            return map.size;
          },
          clear(): void {
            map.clear();
          },
          getItem(key: string): string | null {
            if (failGet) {
              throw new DOMException('Blocked read', 'SecurityError');
            }
            return map.has(key) ? (map.get(key) ?? null) : null;
          },
          key(index: number): string | null {
            return Array.from(map.keys())[index] ?? null;
          },
          removeItem(key: string): void {
            if (failRemove) {
              throw new DOMException('Blocked remove', 'SecurityError');
            }
            map.delete(key);
          },
          setItem(key: string, value: string): void {
            map.set(key, value);
          },
        };
        const seed = createQuizStorage({storage: backend});
        seed.saveSession({
          sessionId: 'flaky-round-1',
          source: 'random',
          mode: 'en-zh',
          diff: 3,
          roundSize: 10,
          deck: {
            seed: '00112233445566778899aabbccddeeff',
            revision: 'q1.42',
            nextOffset: 2,
            candidateTotal: 20,
          },
          questions: [
            {...q0, kind: 'en-zh'},
            {...q1, kind: 'en-zh'},
          ],
          answers: [
            {
              selectedOptionId: q0.answer_id,
              correct: true,
              answeredAt: '2026-12-16T08:00:01.000Z',
            },
          ],
          currentIndex: 0,
          revealed: true,
          pendingReviewWords: [],
          startedAt: '2026-12-16T08:00:00.000Z',
          updatedAt: '2026-12-16T08:00:01.000Z',
          datasetVersion: 42,
        });
        seed.dispose();
        return {
          backend,
          map,
          setFailRemove: (next: boolean) => {
            failRemove = next;
          },
          setFailGet: (next: boolean) => {
            failGet = next;
          },
        };
      };

      // 1. Discard when removeItem throws: card clears in memory, storage notice appears, backing key untouched.
      {
        const {backend, map, setFailRemove} = makeFlakyBackend();
        const rawBefore = map.get(QUIZ_STORAGE_KEYS.session);
        const storage = createQuizStorage({storage: backend});
        const engine = createQuizSession({
          storage,
          fetchPage: vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk()),
        });
        const wrapper = mount(QuizView, {
          attachTo: document.body,
          props: {tab: 'start', session: engine, storage},
        });
        try {
          setFailRemove(true);
          await wrapper.get('.quiz-resume-discard-btn').trigger('click');
          await flushPromises();
          await nextTick();
          expect(wrapper.find('.quiz-resume-card').exists()).toBe(false);
          expect(wrapper.find('.quiz-storage-notice').exists()).toBe(true);
          expect(storage.storageMode.value).toBe('memory');
          expect(map.get(QUIZ_STORAGE_KEYS.session)).toBe(rawBefore);
        } finally {
          wrapper.unmount();
          engine.dispose();
          storage.dispose();
        }
      }

      // 2. "Discard saved progress & start new" when removeItem throws: starts in memory and shows storage notice.
      {
        const {backend, map, setFailRemove} = makeFlakyBackend();
        const rawBefore = map.get(QUIZ_STORAGE_KEYS.session);
        const storage = createQuizStorage({storage: backend});
        const engine = createQuizSession({
          storage,
          fetchPage: vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk()),
        });
        const wrapper = mount(QuizView, {
          attachTo: document.body,
          props: {tab: 'start', session: engine, storage},
        });
        try {
          setFailRemove(true);
          await wrapper.get('.quiz-start-btn').trigger('click');
          await flushPromises();
          await nextTick();
          expect(engine.phase.value).toBe('answering');
          expect(wrapper.find('.quiz-option-btn').exists()).toBe(true);
          expect(wrapper.find('.quiz-storage-notice').exists()).toBe(true);
          expect(map.get(QUIZ_STORAGE_KEYS.session)).toBe(rawBefore);
        } finally {
          wrapper.unmount();
          engine.dispose();
          storage.dispose();
        }
      }

      // 3. Resume when storage becomes unavailable (getItem throws): resumes in memory and shows storage notice.
      {
        const {backend, setFailGet} = makeFlakyBackend();
        const storage = createQuizStorage({storage: backend});
        const engine = createQuizSession({
          storage,
          fetchPage: vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk()),
        });
        const wrapper = mount(QuizView, {
          attachTo: document.body,
          props: {tab: 'start', session: engine, storage},
        });
        try {
          setFailGet(true);
          await wrapper.get('.quiz-resume-continue-btn').trigger('click');
          await flushPromises();
          await nextTick();
          expect(engine.phase.value).toBe('revealed');
          expect(wrapper.find('.quiz-storage-notice').exists()).toBe(true);
        } finally {
          wrapper.unmount();
          engine.dispose();
          storage.dispose();
        }
      }

      // 4. Resume when ode-quiz-session was upgraded to an unparseable future version: enters readonly with visible notices.
      {
        const {backend, map} = makeFlakyBackend();
        const storage = createQuizStorage({storage: backend});
        const engine = createQuizSession({
          storage,
          fetchPage: vi.fn<FetchQuizPageFn>(async () => makeRandomFixtureOk()),
        });
        const wrapper = mount(QuizView, {
          attachTo: document.body,
          props: {tab: 'start', session: engine, storage},
        });
        try {
          const futureRaw = JSON.stringify({schemaVersion: QUIZ_SCHEMA_VERSION + 1, data: {}});
          map.set(QUIZ_STORAGE_KEYS.session, futureRaw);
          await wrapper.get('.quiz-resume-continue-btn').trigger('click');
          await flushPromises();
          await nextTick();
          expect(wrapper.find('.quiz-resume-card').exists()).toBe(false);
          expect(wrapper.find('.quiz-storage-notice.is-readonly').exists()).toBe(true);
          expect(wrapper.find('.quiz-session-notice').exists()).toBe(true);
          expect(map.get(QUIZ_STORAGE_KEYS.session)).toBe(futureRaw);
        } finally {
          wrapper.unmount();
          engine.dispose();
          storage.dispose();
        }
      }
    });
  });
});
