<template>
  <section class="quiz-stage" :aria-label="t('quiz.stageAria')">
    <header class="quiz-header">
      <h2 class="quiz-page-title">{{ t('quiz.title') }}</h2>
      <div
        class="quiz-subtabs"
        role="group"
        :aria-label="t('quiz.tabsAria')"
      >
        <button
          v-for="item in QUIZ_SUBTABS"
          :key="item.id"
          type="button"
          class="quiz-subtab"
          :class="{'is-active': props.tab === item.id}"
          :data-quiz-tab="item.id"
          :aria-pressed="props.tab === item.id"
          @click="selectTab(item.id)"
        >
          {{ t(item.labelKey) }}
        </button>
      </div>
    </header>

    <!-- Persistent storage degradation notice -->
    <div
      v-if="storageNoticeText"
      class="notice-banner quiz-storage-notice"
      :class="{'is-readonly': storage.storageMode.value === 'readonly'}"
      role="status"
    >
      <AppIcon name="alert" :size="15" />
      <span>{{ storageNoticeText }}</span>
    </div>

    <!-- Start / Active Quiz sub-tab -->
    <template v-if="props.tab === 'start'">
      <!-- Engine notice (exhausted deck, 409 revision change, empty-pages limit, unavailable review words) -->
      <div
        v-if="sessionNoticeText"
        class="notice-banner quiz-session-notice"
        role="status"
      >
        <AppIcon name="alert" :size="15" />
        <span>{{ sessionNoticeText }}</span>
      </div>

      <!-- Setup screen -->
      <QuizSetupPanel
        v-if="engine.phase.value === 'idle'"
        :prefs="storage.prefs.value"
        :resumable-session="engine.resumableSession.value"
        @update-prefs="onUpdatePrefs"
        @start="onStartRandomRound"
        @resume="onResume"
        @discard="onAbandon"
      />

      <!-- Loading state -->
      <div
        v-else-if="engine.phase.value === 'loading'"
        class="empty-state-card quiz-loading-card"
        role="status"
        aria-busy="true"
      >
        <span class="empty-state-medallion" aria-hidden="true">
          <AppIcon name="graduation-cap" :size="20" class="empty-state-icon" />
        </span>
        <p class="empty-state-text">{{ t('quiz.arena.loadingText') }}</p>
      </div>

      <!-- Error state with Retry -->
      <div
        v-else-if="engine.phase.value === 'error'"
        class="empty-state-card quiz-error-card"
        role="alert"
      >
        <span class="empty-state-medallion" aria-hidden="true">
          <AppIcon name="alert" :size="20" class="empty-state-icon" />
        </span>
        <p class="empty-state-text">{{ sessionErrorText }}</p>
        <div class="quiz-error-actions">
          <button
            type="button"
            class="btn btn-primary quiz-retry-btn"
            @click="onRetry"
          >
            <AppIcon name="refresh" :size="14" />
            <span>{{ t('quiz.error.retryBtn') }}</span>
          </button>
          <button
            type="button"
            class="btn btn-ghost quiz-error-setup-btn"
            @click="onAbandon"
          >
            {{ t('quiz.error.backToSetupBtn') }}
          </button>
        </div>
      </div>

      <!-- Active question (answering / revealed) -->
      <QuizArena
        v-else-if="
          (engine.phase.value === 'answering' || engine.phase.value === 'revealed') &&
            engine.currentQuestion.value &&
            engine.currentDirection.value
        "
        :phase="engine.phase.value"
        :question="engine.currentQuestion.value"
        :direction="engine.currentDirection.value"
        :answer="engine.currentAnswer.value"
        :progress="engine.progress.value"
        :question-key="activeQuestionKey"
        :expanded-option-ids="expandedOptionIds"
        :is-last-question="isLastQuestion"
        :focus-prompt-token="focusPromptToken"
        @answer="onAnswer"
        @next="onNext"
        @toggle-option="onToggleOption"
        @open-word="onOpenWord"
        @abandon="onAbandon"
      />

      <!-- Minimal round summary (replaced by F7) -->
      <QuizRoundSummary
        v-else-if="engine.phase.value === 'summary' && engine.lastSummary.value"
        :summary="engine.lastSummary.value"
        :can-retry-wrong="engine.canRetryWrong.value"
        @next-round="onStartRandomRound"
        @retry-wrong="onStartRetryRound"
        @back-to-setup="onAbandon"
      />
    </template>

    <!-- Wrong book & history placeholders (F7) -->
    <div v-else class="empty-state-card quiz-placeholder-card">
      <span class="empty-state-medallion" aria-hidden="true">
        <AppIcon name="graduation-cap" :size="20" class="empty-state-icon" />
      </span>
      <h3 class="quiz-placeholder-title">{{ t(activeTabLabelKey) }}</h3>
      <p class="empty-state-text">{{ t('quiz.comingSoon') }}</p>
    </div>
  </section>
</template>

<script lang="ts">
import type {QuizSessionController} from '../composables/quiz_session';

interface ExpansionCacheEntry {
  questionKey: string;
  expandedIds: Set<number>;
}

// Module-level per-engine expansion cache so returning from Explore restores expanded options.
const expansionCacheByEngine = new WeakMap<QuizSessionController, ExpansionCacheEntry>();
</script>

<script setup lang="ts">
import '../styles/quiz.css';

import {computed, ref, shallowRef, toRaw, watch} from 'vue';
import {useI18n, type MessageKey} from '../composables/i18n';
import {useQuizSession} from '../composables/quiz_session';
import {useQuizStorage, type QuizStorageController} from '../composables/quiz_storage';
import {renderUiMessage} from '../composables/ui_message';
import type {QuizPrefsData, QuizUnavailableReason} from '../quiz_types';
import type {QuizTab} from '../types';
import AppIcon from './AppIcon.vue';
import QuizArena from './quiz/QuizArena.vue';
import QuizRoundSummary from './quiz/QuizRoundSummary.vue';
import QuizSetupPanel from './quiz/QuizSetupPanel.vue';

const props = defineProps<{
  tab: QuizTab;
  /** Optional injected session controller for component tests (defaults to `useQuizSession()`). */
  session?: QuizSessionController;
  /** Optional injected storage controller for component tests (defaults to `useQuizStorage()`). */
  storage?: QuizStorageController;
}>();

const emit = defineEmits<{
  'tab-change': [tab: QuizTab];
  'open-word': [payload: {word: string; index: number; total: number}];
}>();

const QUIZ_SUBTABS: readonly {id: QuizTab; labelKey: MessageKey}[] = [
  {id: 'start', labelKey: 'quiz.tab.start'},
  {id: 'wrongbook', labelKey: 'quiz.tab.wrongbook'},
  {id: 'history', labelKey: 'quiz.tab.history'},
];

const TAB_LABEL_KEYS: Record<QuizTab, MessageKey> = {
  start: 'quiz.tab.start',
  wrongbook: 'quiz.tab.wrongbook',
  history: 'quiz.tab.history',
};

const UNAVAILABLE_REASON_KEYS: Record<QuizUnavailableReason, MessageKey> = {
  word_not_found: 'quiz.unavailable.word_not_found',
  not_in_core: 'quiz.unavailable.not_in_core',
  not_enough_options: 'quiz.unavailable.not_enough_options',
};

const {locale, t} = useI18n();
const storage = props.storage ?? useQuizStorage();
const engine = props.session ?? useQuizSession();
const engineCacheKey = toRaw(engine);

const focusPromptToken = ref<number>(0);
const expandedOptionIds = shallowRef<ReadonlySet<number>>(new Set());

const activeTabLabelKey = computed<MessageKey>(() => TAB_LABEL_KEYS[props.tab]);

const activeQuestionKey = computed<string>(() => {
  const s = engine.session.value;
  if (!s) {
    return '';
  }
  return `${s.sessionId}:${s.currentIndex}`;
});

const isLastQuestion = computed<boolean>(() => {
  const p = engine.progress.value;
  const total = Math.max(p.total, p.loaded);
  return total > 0 && p.index + 1 >= total;
});

function syncExpandedOptionIds(): void {
  if (engine.phase.value !== 'revealed' || !engine.currentQuestion.value) {
    expandedOptionIds.value = new Set();
    return;
  }
  const key = activeQuestionKey.value;
  const cached = expansionCacheByEngine.get(engineCacheKey);
  if (cached && cached.questionKey === key) {
    expandedOptionIds.value = new Set(cached.expandedIds);
    return;
  }
  const defaults = new Set<number>([engine.currentQuestion.value.answer_id]);
  const ans = engine.currentAnswer.value;
  if (ans && ans.selectedOptionId !== engine.currentQuestion.value.answer_id) {
    defaults.add(ans.selectedOptionId);
  }
  expansionCacheByEngine.set(engineCacheKey, {questionKey: key, expandedIds: new Set(defaults)});
  expandedOptionIds.value = defaults;
}

watch(
  [() => engine.phase.value, activeQuestionKey, () => engine.currentAnswer.value?.selectedOptionId],
  () => {
    syncExpandedOptionIds();
  },
  {immediate: true},
);

const storageNoticeText = computed<string>(() => {
  if (storage.storageMode.value === 'memory') {
    return t('quiz.storage.memoryNotice');
  }
  if (storage.storageMode.value === 'readonly') {
    return t('quiz.storage.readonlyNotice');
  }
  return '';
});

const sessionNoticeText = computed<string>(() => {
  const notice = engine.notice.value;
  if (!notice) {
    return '';
  }
  if (notice.code === 'deck-exhausted') {
    return t('quiz.notice.deckExhausted');
  }
  if (notice.code === 'revision-changed') {
    return t('quiz.notice.revisionChanged');
  }
  if (notice.code === 'empty-pages-limit') {
    return t('quiz.notice.emptyPagesLimit');
  }
  const isZh = locale.value === 'zh-CN';
  const sep = isZh ? '、' : ', ';
  const formatted = notice.items
    .map((item) => {
      const reason = t(UNAVAILABLE_REASON_KEYS[item.reason]);
      return isZh ? `${item.word}（${reason}）` : `${item.word} (${reason})`;
    })
    .join(sep);
  return t('quiz.notice.reviewUnavailable', {items: formatted});
});

const sessionErrorText = computed<string>(() => {
  const err = engine.error.value;
  if (!err) {
    return '';
  }
  if (err.code === 'not-ready') {
    return t('quiz.error.notReady');
  }
  if (err.code === 'rate-limited') {
    if (err.retryAfterSeconds !== null && err.retryAfterSeconds !== undefined) {
      return t('quiz.error.rateLimitedRetryAfter', {seconds: err.retryAfterSeconds});
    }
    return t('quiz.error.rateLimited');
  }
  if (err.code === 'network') {
    return t('quiz.error.network');
  }
  if (err.code === 'invalid-response') {
    return t('quiz.error.invalidResponse');
  }
  if (err.code === 'http-error') {
    if (err.detail) {
      return err.detail;
    }
    if (err.message) {
      return renderUiMessage(err.message);
    }
    return t('quiz.error.httpStatus', {status: err.status ?? 0});
  }
  if (err.detail) {
    return err.detail;
  }
  return err.message ? renderUiMessage(err.message) : t('quiz.error.requestFailed');
});

function selectTab(nextTab: QuizTab): void {
  if (nextTab !== props.tab) {
    emit('tab-change', nextTab);
  }
}

function onUpdatePrefs(patch: Partial<Pick<QuizPrefsData, 'mode' | 'diff' | 'roundSize'>>): void {
  storage.updatePrefs(patch);
}

function onStartRandomRound(): void {
  expansionCacheByEngine.delete(engineCacheKey);
  void engine.startRandomRound();
}

function onStartRetryRound(): void {
  expansionCacheByEngine.delete(engineCacheKey);
  engine.startRetryRound();
}

function onResume(): void {
  void engine.resume();
}

function onAnswer(optionId: number): void {
  engine.answer(optionId);
}

function onNext(): void {
  focusPromptToken.value += 1;
  void engine.next();
}

function onRetry(): void {
  void engine.retry();
}

function onAbandon(): void {
  expansionCacheByEngine.delete(engineCacheKey);
  engine.abandon();
}

function onToggleOption(optionId: number): void {
  if (engine.phase.value !== 'revealed') {
    return;
  }
  const next = new Set<number>(expandedOptionIds.value);
  if (next.has(optionId)) {
    next.delete(optionId);
  } else {
    next.add(optionId);
  }
  expansionCacheByEngine.set(engineCacheKey, {
    questionKey: activeQuestionKey.value,
    expandedIds: new Set(next),
  });
  expandedOptionIds.value = next;
}

function onOpenWord(word: string): void {
  const p = engine.progress.value;
  const index = p.index + 1;
  const total = Math.max(p.total, p.loaded, index);
  emit('open-word', {word, index, total});
}
</script>
