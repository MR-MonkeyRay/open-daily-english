<template>
  <section ref="stageRef" class="quiz-stage" :aria-label="t('quiz.stageAria')">
    <header
      class="quiz-header"
      :class="{'is-in-round': props.tab === 'start' && (engine.phase.value === 'answering' || engine.phase.value === 'revealed')}"
    >
      <h2 ref="quizTitleRef" class="quiz-page-title" tabindex="-1">{{ t('quiz.title') }}</h2>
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

    <!-- Two-step confirmation before starting practice when an unfinished round exists -->
    <div
      v-if="pendingPracticeWords && unfinishedRoundInfo"
      ref="practiceConfirmBoxRef"
      class="quiz-confirm-box quiz-practice-confirm-box"
      role="region"
      :aria-label="practiceConfirmPromptText"
      @keydown.esc.stop.prevent="cancelPracticeConfirm"
    >
      <p class="quiz-confirm-prompt">{{ practiceConfirmPromptText }}</p>
      <div class="quiz-confirm-actions">
        <button
          ref="practiceConfirmBtnRef"
          type="button"
          class="btn btn-danger quiz-practice-confirm-submit-btn"
          @keydown="guardConfirmKeydown"
          @click="confirmStartPractice"
        >
          {{ t('quiz.wrongBook.confirmPracticeBtn') }}
        </button>
        <button
          type="button"
          class="btn btn-ghost quiz-practice-confirm-cancel-btn"
          @click="cancelPracticeConfirm"
        >
          {{ t('quiz.wrongBook.cancelBtn') }}
        </button>
      </div>
    </div>

    <!-- Start / Active Quiz sub-tab -->
    <template v-if="props.tab === 'start'">
      <!-- Engine notice (exhausted deck, 409 revision change, empty-pages limit, unavailable review words) -->
      <div
        v-if="sessionNoticeText && engine.phase.value !== 'summary'"
        ref="sessionNoticeRef"
        class="notice-banner quiz-session-notice"
        role="status"
        tabindex="-1"
      >
        <AppIcon name="alert" :size="15" />
        <span>{{ sessionNoticeText }}</span>
      </div>

      <!-- Setup screen -->
      <QuizSetupPanel
        v-if="engine.phase.value === 'idle'"
        :prefs="storage.prefs.value"
        :resumable-session="engine.resumableSession.value"
        :speech-availability="speech.availability.value"
        :speech-voices-known="speech.voicesKnown.value"
        :mastered-count="masteredWrongWordCount"
        @update-prefs="onUpdatePrefs"
        @start="onStartRandomRound"
        @resume="onResume"
        @discard="onDiscardResumable"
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
        <button
          type="button"
          class="btn btn-ghost quiz-loading-abandon-btn"
          @click="onAbandon"
        >
          {{ t('quiz.arena.loadingAbandonBtn') }}
        </button>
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
            ref="retryBtnRef"
            type="button"
            class="btn btn-primary quiz-retry-btn"
            @keydown="guardBusyKeydown($event)"
            @click="onRetry($event)"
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
        :shortcuts-disabled="pendingPracticeWords !== null || Boolean(props.modalOpen)"
        :speech="speech"
        :tag="engine.session.value?.source === 'random' ? engine.session.value.tag : undefined"
        @answer="onAnswer"
        @next="onNext"
        @toggle-option="onToggleOption"
        @open-word="onOpenWord"
        @abandon="onAbandon"
      />

      <!-- Round summary -->
      <QuizSummary
        v-else-if="engine.phase.value === 'summary' && engine.lastSummary.value"
        :summary="engine.lastSummary.value"
        :wrong-questions="engine.lastWrongQuestions.value"
        :notice-text="sessionNoticeText"
        :can-retry-wrong="engine.canRetryWrong.value"
        :has-active-wrong-words="hasActiveWrongWords"
        :next-round-blocked-reason="summaryNextRoundBlockedReason"
        @next-round="onStartRandomRound"
        @retry-wrong="onStartRetryRound"
        @practice-wrong-book="onPracticeWrongBookFromSummary"
        @back-to-setup="onAbandon"
        @open-word="onOpenWordFromSummary"
      />
    </template>

    <!-- Wrong book sub-tab -->
    <QuizWrongBook
      v-else-if="props.tab === 'wrongbook'"
      :wrong-book="storage.wrongBook.value"
      :round-size="storage.prefs.value.roundSize"
      :on-clear-mastered="onClearMasteredWrongWords"
      @mark-mastered="onMarkMastered"
      @restore-active="onRestoreActive"
      @delete-word="onDeleteWrongWord"
      @practice="onStartPracticeWords"
      @open-word="onOpenWordFromWrongBook"
      @go-to-start="onGoToStart"
    />

    <!-- History sub-tab -->
    <QuizHistoryPanel
      v-else
      :history="storage.history.value"
      :on-clear-history="onClearHistory"
      :on-clear-all-data="onClearAllData"
      :on-export-backup="onExportBackup"
      :on-import-backup="onImportBackup"
      @go-to-start="onGoToStart"
    />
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

import {computed, nextTick, ref, shallowRef, toRaw, watch} from 'vue';
import {
  guardBusyKeydown,
  injectPageHeadingRef,
  usePendingFocusRestore,
} from '../composables/focus_restore';
import {formatInteger} from '../composables/format';
import {useI18n, type MessageKey} from '../composables/i18n';
import {
  buildQuizBackupEnvelope,
  buildQuizBackupFilename,
  downloadQuizBackup,
  type QuizBackupDownloadResult,
} from '../composables/quiz_backup';
import {guardConfirmKeydown} from '../composables/quiz_confirm';
import {selectPracticeWords} from '../composables/quiz_format';
import {useQuizSession} from '../composables/quiz_session';
import {
  isWrongBookEntryActive,
  useQuizStorage,
  type QuizBackupPayload,
  type QuizImportResult,
  type QuizPrefsPatch,
  type QuizStorageController,
} from '../composables/quiz_storage';
import {useSpeech, type SpeechController} from '../composables/speech';
import {renderUiMessage} from '../composables/ui_message';
import type {QuizClearResult, QuizSessionData, QuizUnavailableReason} from '../quiz_types';
import type {QuizTab} from '../types';
import AppIcon from './AppIcon.vue';
import QuizArena from './quiz/QuizArena.vue';
import QuizHistoryPanel from './quiz/QuizHistoryPanel.vue';
import QuizSetupPanel from './quiz/QuizSetupPanel.vue';
import QuizSummary from './quiz/QuizSummary.vue';
import QuizWrongBook from './quiz/QuizWrongBook.vue';

const props = defineProps<{
  tab: QuizTab;
  /** Informational dataset version from `/api/v1/meta`, included in exported backups. */
  datasetVersion?: number | null;
  /** Disables quiz keyboard shortcuts while an app-level modal dialog is open. */
  modalOpen?: boolean;
  /** Optional injected session controller for component tests (defaults to `useQuizSession()`). */
  session?: QuizSessionController;
  /** Optional injected storage controller for component tests (defaults to `useQuizStorage()`). */
  storage?: QuizStorageController;
  /** Optional injected speech controller for component tests (defaults to `useSpeech()`). */
  speech?: SpeechController;
}>();

const emit = defineEmits<{
  'tab-change': [tab: QuizTab];
  'open-word': [payload: {word: string; tab: QuizTab; index?: number; total?: number}];
}>();

const QUIZ_SUBTABS: readonly {id: QuizTab; labelKey: MessageKey}[] = [
  {id: 'start', labelKey: 'quiz.tab.start'},
  {id: 'wrongbook', labelKey: 'quiz.tab.wrongbook'},
  {id: 'history', labelKey: 'quiz.tab.history'},
];

const UNAVAILABLE_REASON_KEYS: Record<QuizUnavailableReason, MessageKey> = {
  word_not_found: 'quiz.unavailable.word_not_found',
  not_in_core: 'quiz.unavailable.not_in_core',
  not_enough_options: 'quiz.unavailable.not_enough_options',
};

const {locale, t} = useI18n();
const storage = props.storage ?? useQuizStorage();
const engine = props.session ?? useQuizSession();
const speech = props.speech ?? useSpeech();
const engineCacheKey = toRaw(engine);
const stageRef = ref<HTMLElement | null>(null);
const quizTitleRef = ref<HTMLElement | null>(null);
const sessionNoticeRef = ref<HTMLElement | null>(null);
const retryBtnRef = ref<HTMLButtonElement | null>(null);
const pageHeadingRef = injectPageHeadingRef();
const phaseFocus = usePendingFocusRestore();
let phaseFocusSeq = 0;

function armPhaseFocusFromStage(fallbackTrigger?: HTMLElement | null): void {
  const activeEl =
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  if (activeEl && stageRef.value?.contains(activeEl)) {
    phaseFocus.arm(activeEl);
  } else if (fallbackTrigger) {
    phaseFocus.arm(fallbackTrigger);
  }
}

function runPhaseAction(
  action: () => void | Promise<void>,
  fallbackTrigger?: HTMLElement | null,
): void {
  armPhaseFocusFromStage(fallbackTrigger);
  const seq = ++phaseFocusSeq;
  void Promise.resolve(action()).then(async () => {
    await nextTick();
    if (seq === phaseFocusSeq) {
      restorePhaseFocus();
    }
  });
}

function restorePhaseFocus(): void {
  if (!phaseFocus.isArmed()) {
    return;
  }
  if (props.tab !== 'start') {
    phaseFocus.cancel();
    return;
  }
  const phase = engine.phase.value;
  if (phase === 'loading') {
    phaseFocus.cancel();
    return;
  }
  if (phase === 'error') {
    phaseFocus.restore(retryBtnRef.value);
    return;
  }
  if (phase === 'answering' || phase === 'revealed') {
    const promptEl = stageRef.value?.querySelector<HTMLElement>('.quiz-prompt-focus');
    phaseFocus.restore(promptEl ?? pageHeadingRef?.value ?? quizTitleRef.value);
    return;
  }
  if (phase === 'idle' && sessionNoticeRef.value) {
    phaseFocus.restore(sessionNoticeRef.value);
    return;
  }
  phaseFocus.restore(pageHeadingRef?.value ?? quizTitleRef.value);
}

const isSpeechUnavailable = computed<boolean>(
  () =>
    speech.availability.value === 'unsupported' ||
    speech.availability.value === 'no-english-voice',
);

const summaryNextRoundBlockedReason = computed<string>(() => {
  if (storage.prefs.value.mode === 'listen-zh' && isSpeechUnavailable.value) {
    return t('quiz.summary.listenNextBlocked');
  }
  if (
    engine.lastSummary.value?.total === 0 &&
    engine.lastSummary.value.source === 'random' &&
    engine.isEmptyPoolExhausted.value
  ) {
    return t('quiz.summary.emptyPoolNextBlocked');
  }
  return '';
});

const expandedOptionIds = shallowRef<ReadonlySet<number>>(new Set());
const pendingPracticeWords = ref<string[] | null>(null);
const practiceConfirmBoxRef = ref<HTMLElement | null>(null);
const practiceConfirmBtnRef = ref<HTMLButtonElement | null>(null);
let pendingPracticeSession: QuizSessionData | null = null;
let practiceConfirmReturnFocus: HTMLElement | null = null;

const hasActiveWrongWords = computed<boolean>(() =>
  Object.values(storage.wrongBook.value.entries).some(isWrongBookEntryActive),
);

const masteredWrongWordCount = computed<number>(() => {
  let count = 0;
  for (const entry of Object.values(storage.wrongBook.value.entries)) {
    if (entry.status === 'mastered') {
      count += 1;
    }
  }
  return count;
});

const unfinishedRoundInfo = computed<{answered: number; total: number} | null>(() => {
  const active = engine.session.value;
  if (
    active &&
    (engine.phase.value === 'loading' ||
      engine.phase.value === 'answering' ||
      engine.phase.value === 'revealed' ||
      engine.phase.value === 'error')
  ) {
    const p = engine.progress.value;
    return {
      answered: p.answered,
      total: Math.max(p.total, p.loaded, p.answered),
    };
  }
  const resumable = engine.resumableSession.value;
  if (resumable) {
    let total: number;
    if (resumable.source === 'review') {
      total = resumable.questions.length + resumable.pendingReviewWords.length;
    } else if (resumable.source === 'random') {
      total =
        resumable.deck !== null && resumable.deck.nextOffset !== null
          ? resumable.roundSize
          : Math.max(resumable.questions.length, resumable.answers.length);
    } else {
      total = resumable.questions.length;
    }
    return {
      answered: resumable.answers.length,
      total: Math.max(total, resumable.answers.length),
    };
  }
  return null;
});

const practiceConfirmPromptText = computed<string>(() => {
  const info = unfinishedRoundInfo.value;
  if (!info) {
    return '';
  }
  return t('quiz.wrongBook.confirmPracticePrompt', {
    answered: formatInteger(info.answered, locale.value),
    total: formatInteger(info.total, locale.value),
  });
});

watch([unfinishedRoundInfo, hasActiveWrongWords], ([info, hasActive]) => {
  if ((!info || !hasActive) && pendingPracticeWords.value !== null) {
    const returnEl = practiceConfirmReturnFocus;
    const activeEl =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const focusInConfirm = Boolean(activeEl && practiceConfirmBoxRef.value?.contains(activeEl));
    pendingPracticeWords.value = null;
    pendingPracticeSession = null;
    practiceConfirmReturnFocus = null;
    if (focusInConfirm && !phaseFocus.isArmed()) {
      phaseFocus.arm(activeEl);
      const seq = ++phaseFocusSeq;
      void nextTick(() => {
        if (seq === phaseFocusSeq) {
          const target =
            returnEl &&
            returnEl !== document.body &&
            returnEl !== document.documentElement &&
            returnEl.isConnected &&
            !returnEl.hasAttribute('disabled')
              ? returnEl
              : (pageHeadingRef?.value ?? quizTitleRef.value);
          phaseFocus.restore(target);
        }
      });
    }
  }
});

watch(
  () => engine.phase.value,
  (nextPhase, prevPhase) => {
    if (
      nextPhase !== 'idle' ||
      props.tab !== 'start' ||
      phaseFocus.isArmed() ||
      (prevPhase !== 'error' &&
        prevPhase !== 'loading' &&
        prevPhase !== 'answering' &&
        prevPhase !== 'revealed')
    ) {
      return;
    }
    const activeEl =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const leavingPanel = stageRef.value?.querySelector<HTMLElement>(
      '.quiz-error-card, .quiz-loading-card, .quiz-arena',
    );
    if (!activeEl || !leavingPanel?.contains(activeEl)) {
      return;
    }
    phaseFocus.arm(activeEl);
    const seq = ++phaseFocusSeq;
    void nextTick(() => {
      if (seq === phaseFocusSeq) {
        restorePhaseFocus();
      }
    });
  },
);

watch(
  () => props.tab,
  (nextTab, prevTab) => {
    if (nextTab !== prevTab && nextTab !== 'start') {
      phaseFocus.cancel();
    }
    // Keep the practice confirmation scoped to the tab where it was opened.
    if (nextTab !== prevTab && pendingPracticeWords.value !== null) {
      pendingPracticeWords.value = null;
      pendingPracticeSession = null;
      practiceConfirmReturnFocus = null;
    }
  },
);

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

function resetWindowScrollIfNeeded(): void {
  if (
    typeof window !== 'undefined' &&
    window.scrollY > 0 &&
    typeof window.scrollTo === 'function'
  ) {
    window.scrollTo({top: 0, behavior: 'instant'});
  }
}

watch(
  [() => engine.phase.value, activeQuestionKey],
  ([phase], [prevPhase]) => {
    if (phase === 'summary' || phase === 'idle' || (phase === 'answering' && prevPhase !== 'answering')) {
      resetWindowScrollIfNeeded();
    }
  },
);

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
    if (notice.smallPool && notice.candidateTotal !== undefined) {
      return t('quiz.notice.deckExhaustedSmallPool', {
        count: formatInteger(notice.candidateTotal, locale.value),
      });
    }
    return t('quiz.notice.deckExhausted');
  }
  if (notice.code === 'empty-tag-pool') {
    return t('quiz.notice.emptyTagPool');
  }
  if (notice.code === 'insufficient-pool') {
    return t('quiz.notice.insufficientPool', {
      count: formatInteger(notice.candidateTotal, locale.value),
    });
  }
  if (notice.code === 'revision-changed') {
    return t('quiz.notice.revisionChanged');
  }
  if (notice.code === 'revision-changed-mid-round') {
    return t('quiz.notice.revisionChangedMidRound');
  }
  if (notice.code === 'session-changed-externally') {
    return t('quiz.notice.sessionChangedExternally');
  }
  if (notice.code === 'empty-pages-limit') {
    return t('quiz.notice.emptyPagesLimit');
  }
  if (notice.code === 'mastered-skipped-short-round') {
    return t('quiz.notice.masteredSkippedShortRound');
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

function onGoToStart(): void {
  armPhaseFocusFromStage();
  const seq = ++phaseFocusSeq;
  selectTab('start');
  void nextTick(() => {
    if (seq === phaseFocusSeq) {
      phaseFocus.restore(pageHeadingRef?.value ?? quizTitleRef.value);
    }
  });
}

function onUpdatePrefs(patch: QuizPrefsPatch): void {
  storage.updatePrefs(patch);
}

function onStartRandomRound(): void {
  if (storage.prefs.value.mode === 'listen-zh' && isSpeechUnavailable.value) {
    // Never silently do nothing if invoked from summary: return to setup where the reason is shown.
    if (engine.phase.value !== 'idle') {
      runPhaseAction(() => {
        engine.abandon();
      });
    }
    return;
  }
  expansionCacheByEngine.delete(engineCacheKey);
  runPhaseAction(() => engine.startRandomRound());
}

function onStartRetryRound(): void {
  expansionCacheByEngine.delete(engineCacheKey);
  runPhaseAction(() => {
    engine.startRetryRound();
  });
}

function beginPracticeWords(words: string[]): void {
  if (words.length === 0) {
    return;
  }
  pendingPracticeWords.value = null;
  pendingPracticeSession = null;
  practiceConfirmReturnFocus = null;
  expansionCacheByEngine.delete(engineCacheKey);
  runPhaseAction(async () => {
    if (props.tab !== 'start') {
      emit('tab-change', 'start');
    }
    await engine.startReviewRound(words);
  });
}

function onStartPracticeWords(words: string[]): void {
  if (words.length === 0) {
    return;
  }
  if (storage.storageMode.value === 'persistent') {
    storage.reloadSession();
  }
  if (unfinishedRoundInfo.value) {
    practiceConfirmReturnFocus =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    pendingPracticeSession = engine.session.value ?? engine.resumableSession.value ?? null;
    pendingPracticeWords.value = [...words];
    void nextTick(() => {
      practiceConfirmBtnRef.value?.focus();
    });
    return;
  }
  beginPracticeWords(words);
}

function confirmStartPractice(): void {
  const confirmedSession = pendingPracticeSession;
  const returnFocus = practiceConfirmReturnFocus;
  phaseFocus.arm(practiceConfirmBtnRef.value);
  const seq = ++phaseFocusSeq;
  if (storage.storageMode.value === 'persistent') {
    storage.reload();
  }
  // Recompute eligible active words now so deleted or mastered entries are never practiced.
  const words = selectPracticeWords(
    storage.wrongBook.value.entries,
    storage.prefs.value.roundSize,
  );
  if (words.length === 0) {
    pendingPracticeWords.value = null;
    pendingPracticeSession = null;
    practiceConfirmReturnFocus = null;
    void nextTick(() => {
      if (seq === phaseFocusSeq) {
        phaseFocus.restore(pageHeadingRef?.value ?? quizTitleRef.value);
      }
    });
    return;
  }
  let discardAllowed = true;
  if (engine.session.value !== null) {
    if (speech.speaking.value) {
      speech.cancel();
    }
    const abandoned = engine.abandon();
    if (!abandoned && unfinishedRoundInfo.value !== null) {
      discardAllowed = false;
    }
  } else if (confirmedSession !== null) {
    const discarded = engine.discardResumable(confirmedSession);
    if (!discarded && unfinishedRoundInfo.value !== null) {
      discardAllowed = false;
    }
  } else if (unfinishedRoundInfo.value !== null) {
    discardAllowed = false;
  }
  if (!discardAllowed) {
    // Another tab advanced or replaced the round; keep the confirmation open for the newer one.
    pendingPracticeSession = engine.session.value ?? engine.resumableSession.value ?? null;
    pendingPracticeWords.value = [...words];
    practiceConfirmReturnFocus = returnFocus;
    void nextTick(() => {
      if (seq === phaseFocusSeq) {
        phaseFocus.restore(practiceConfirmBtnRef.value);
      }
    });
    return;
  }
  pendingPracticeWords.value = null;
  pendingPracticeSession = null;
  practiceConfirmReturnFocus = null;
  expansionCacheByEngine.delete(engineCacheKey);
  if (speech.speaking.value) {
    speech.cancel();
  }
  if (props.tab !== 'start') {
    emit('tab-change', 'start');
  }
  void engine.startReviewRound(words).then(async () => {
    await nextTick();
    if (seq === phaseFocusSeq) {
      restorePhaseFocus();
    }
  });
}

function cancelPracticeConfirm(): void {
  armPhaseFocusFromStage();
  const seq = ++phaseFocusSeq;
  pendingPracticeWords.value = null;
  pendingPracticeSession = null;
  const returnEl = practiceConfirmReturnFocus;
  practiceConfirmReturnFocus = null;
  void nextTick(() => {
    if (seq === phaseFocusSeq) {
      const target =
        returnEl &&
        returnEl !== document.body &&
        returnEl !== document.documentElement &&
        returnEl.isConnected &&
        !returnEl.hasAttribute('disabled')
          ? returnEl
          : (pageHeadingRef?.value ?? quizTitleRef.value);
      phaseFocus.restore(target);
    }
  });
}

function onPracticeWrongBookFromSummary(): void {
  const words = selectPracticeWords(
    storage.wrongBook.value.entries,
    storage.prefs.value.roundSize,
  );
  onStartPracticeWords(words);
}

function onMarkMastered(word: string): void {
  storage.markMastered(word);
}

function onRestoreActive(word: string): void {
  storage.restoreActive(word);
}

function onDeleteWrongWord(word: string): void {
  storage.deleteWrongWord(word);
}

function onClearMasteredWrongWords(): QuizClearResult {
  return storage.clearMasteredWrongWords();
}

function onClearHistory(): QuizClearResult {
  return storage.clearHistory();
}

function onClearAllData(): QuizClearResult {
  pendingPracticeWords.value = null;
  pendingPracticeSession = null;
  practiceConfirmReturnFocus = null;
  expansionCacheByEngine.delete(engineCacheKey);
  if (speech.speaking.value) {
    speech.cancel();
  }
  engine.reset();
  return storage.clearAllData();
}

function onExportBackup(): QuizBackupDownloadResult {
  const snapshot = storage.exportSnapshot();
  const envelope = buildQuizBackupEnvelope(snapshot, {
    datasetVersion: props.datasetVersion ?? null,
  });
  return downloadQuizBackup(envelope, buildQuizBackupFilename());
}

function onImportBackup(payload: QuizBackupPayload): QuizImportResult {
  const result = storage.importBackup(payload);
  if (result === 'ok') {
    pendingPracticeWords.value = null;
    pendingPracticeSession = null;
    practiceConfirmReturnFocus = null;
    expansionCacheByEngine.delete(engineCacheKey);
    if (speech.speaking.value) {
      speech.cancel();
    }
    engine.reset();
  }
  return result;
}

function onResume(): void {
  runPhaseAction(() => engine.resume());
}

function onAnswer(optionId: number): void {
  engine.answer(optionId);
}

function onNext(): void {
  if (speech.speaking.value) {
    speech.cancel();
  }
  const activeEl =
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  const arenaEl = stageRef.value?.querySelector<HTMLElement>('.quiz-arena');
  const nextBtn = arenaEl?.querySelector<HTMLButtonElement>('.quiz-next-btn') ?? null;
  const trigger = activeEl && arenaEl?.contains(activeEl) ? activeEl : (nextBtn ?? arenaEl);
  const pending = phaseFocus.begin(trigger, {allowBody: true});
  const seq = ++phaseFocusSeq;
  void Promise.resolve(engine.next())
    .then(async () => {
      await nextTick();
      if (seq === phaseFocusSeq && pending.isActive()) {
        restorePhaseFocus();
      }
    })
    .finally(() => {
      pending.cancel();
    });
}

function onRetry(event?: MouseEvent): void {
  const trigger =
    event?.currentTarget instanceof HTMLElement ? event.currentTarget : retryBtnRef.value;
  runPhaseAction(() => engine.retry(), trigger);
}

function onAbandon(): void {
  pendingPracticeWords.value = null;
  pendingPracticeSession = null;
  practiceConfirmReturnFocus = null;
  expansionCacheByEngine.delete(engineCacheKey);
  if (speech.speaking.value) {
    speech.cancel();
  }
  runPhaseAction(() => {
    engine.abandon();
  });
}

function onDiscardResumable(): void {
  pendingPracticeWords.value = null;
  pendingPracticeSession = null;
  practiceConfirmReturnFocus = null;
  expansionCacheByEngine.delete(engineCacheKey);
  if (speech.speaking.value) {
    speech.cancel();
  }
  armPhaseFocusFromStage();
  const seq = ++phaseFocusSeq;
  const discarded = engine.discardResumable();
  if (!discarded && engine.resumableSession.value !== null) {
    // Discard was refused because another tab updated the stored round;
    // the resume card stays mounted with the newer progress, so keep focus on its button.
    phaseFocus.cancel();
    return;
  }
  void nextTick(() => {
    if (seq === phaseFocusSeq) {
      restorePhaseFocus();
    }
  });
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
  emit('open-word', {word, tab: 'start', index, total});
}

function onOpenWordFromSummary(word: string): void {
  emit('open-word', {word, tab: 'start'});
}

function onOpenWordFromWrongBook(word: string): void {
  emit('open-word', {word, tab: 'wrongbook'});
}
</script>
