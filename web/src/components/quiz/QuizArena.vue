<template>
  <div ref="arenaRef" class="quiz-arena">
    <!-- Top progress strip -->
    <div class="quiz-arena-bar">
      <div class="quiz-arena-stats tabular-nums">
        <span class="quiz-progress-label">
          {{ t('quiz.arena.progressLabel', {current: displayIndex, total: displayTotal}) }}
        </span>
        <span class="quiz-correct-chip">
          {{ t('quiz.arena.correctCount', {count: progress.correct}) }}
        </span>
        <span
          v-if="tagChipText"
          class="quiz-meta-chip quiz-arena-tag-chip"
          data-arena-chip="tag"
        >
          {{ tagChipText }}
        </span>
      </div>
      <button
        type="button"
        class="btn btn-ghost btn-sm quiz-abandon-btn"
        @click="onAbandonClick"
      >
        {{ t('quiz.arena.abandonBtn') }}
      </button>
    </div>

    <progress
      class="quiz-progress-bar"
      :value="progressBarValue"
      :max="displayTotal"
      :aria-label="t('quiz.arena.progressBarAria', {current: displayIndex, total: displayTotal})"
    />

    <!-- Live result announcement for screen readers -->
    <div
      class="sr-only quiz-live-region"
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {{ liveAnnouncement }}
    </div>

    <!-- Prompt card -->
    <article class="quiz-card quiz-prompt-card">
      <p class="quiz-prompt-hint">
        {{ promptHintText }}
      </p>

      <!-- EN -> ZH prompt -->
      <template v-if="direction === 'en-zh'">
        <div class="quiz-prompt-headline">
          <h3
            ref="promptFocusRef"
            tabindex="-1"
            class="headword quiz-prompt-word quiz-prompt-focus"
          >
            {{ question.prompt.word }}
          </h3>
          <div class="quiz-prompt-badges">
            <span class="sense-pos quiz-pos-tag">{{ question.prompt.pos }}</span>
            <span
              v-if="question.prompt.cefr"
              class="meta-badge"
              :class="isInferredPromptCefr ? 'meta-badge-cefr-inferred' : 'meta-badge-cefr'"
              :data-cefr="question.prompt.cefr"
            >
              {{ question.prompt.cefr }}
            </span>
          </div>
        </div>

        <div
          v-if="question.prompt.ipa?.us || question.prompt.ipa?.uk"
          class="ipa-row quiz-ipa-row"
        >
          <span v-if="question.prompt.ipa?.us" class="quiz-ipa-pill">
            <span class="ipa-region">US</span>
            <span class="ipa-phonetic">{{ question.prompt.ipa.us }}</span>
          </span>
          <span v-if="question.prompt.ipa?.uk" class="quiz-ipa-pill">
            <span class="ipa-region">UK</span>
            <span class="ipa-phonetic">{{ question.prompt.ipa.uk }}</span>
          </span>
        </div>
      </template>

      <!-- Listen -> ZH prompt -->
      <template v-else-if="direction === 'listen-zh'">
        <div
          ref="promptFocusRef"
          tabindex="-1"
          class="quiz-listen-prompt quiz-prompt-focus"
        >
          <div
            v-if="isSpeechUnavailable"
            class="notice-banner quiz-listen-unavailable-notice"
            role="status"
          >
            <AppIcon name="alert" :size="15" />
            <span>{{ t('quiz.arena.listenUnavailableNotice') }}</span>
          </div>

          <template v-if="showListenWord">
            <div class="quiz-prompt-headline">
              <h3 class="headword quiz-prompt-word quiz-listen-word">
                {{ question.prompt.word }}
              </h3>
              <div class="quiz-prompt-badges">
                <span class="sense-pos quiz-pos-tag">{{ question.prompt.pos }}</span>
                <span
                  v-if="question.prompt.cefr"
                  class="meta-badge"
                  :class="isInferredPromptCefr ? 'meta-badge-cefr-inferred' : 'meta-badge-cefr'"
                  :data-cefr="question.prompt.cefr"
                >
                  {{ question.prompt.cefr }}
                </span>
              </div>
            </div>

            <div
              v-if="question.prompt.ipa?.us || question.prompt.ipa?.uk"
              class="ipa-row quiz-ipa-row"
            >
              <span v-if="question.prompt.ipa?.us" class="quiz-ipa-pill">
                <span class="ipa-region">US</span>
                <span class="ipa-phonetic">{{ question.prompt.ipa.us }}</span>
              </span>
              <span v-if="question.prompt.ipa?.uk" class="quiz-ipa-pill">
                <span class="ipa-region">UK</span>
                <span class="ipa-phonetic">{{ question.prompt.ipa.uk }}</span>
              </span>
            </div>
          </template>

          <div v-else class="quiz-prompt-badges">
            <span class="sense-pos quiz-pos-tag">{{ question.prompt.pos }}</span>
            <span
              v-if="question.prompt.cefr"
              class="meta-badge"
              :class="isInferredPromptCefr ? 'meta-badge-cefr-inferred' : 'meta-badge-cefr'"
              :data-cefr="question.prompt.cefr"
            >
              {{ question.prompt.cefr }}
            </span>
          </div>

          <div class="quiz-listen-controls">
            <button
              type="button"
              class="btn btn-secondary quiz-listen-replay-btn"
              :class="{'is-speaking': speech.speaking.value}"
              :disabled="isSpeechUnavailable"
              :aria-label="t('quiz.arena.replayAria')"
              @click="replayPromptAudio"
            >
              <AppIcon name="volume" :size="17" />
              <span>{{ hasPlayedQuestion ? t('quiz.arena.replayAudioBtn') : t('quiz.arena.playAudioBtn') }}</span>
              <kbd class="deck-kbd" aria-hidden="true">R</kbd>
            </button>

            <div
              class="quiz-listen-accent-group"
              role="group"
              :aria-label="t('quiz.arena.accentGroupAria')"
            >
              <button
                type="button"
                class="quiz-listen-accent-btn"
                :class="{'is-active': listenAccent === 'en-US'}"
                data-listen-accent="en-US"
                :aria-pressed="listenAccent === 'en-US'"
                :aria-label="t('quiz.arena.accentUsAria')"
                :disabled="isSpeechUnavailable"
                @click="selectListenAccent('en-US')"
              >
                US
              </button>
              <button
                type="button"
                class="quiz-listen-accent-btn"
                :class="{'is-active': listenAccent === 'en-GB'}"
                data-listen-accent="en-GB"
                :aria-pressed="listenAccent === 'en-GB'"
                :aria-label="t('quiz.arena.accentUkAria')"
                :disabled="isSpeechUnavailable"
                @click="selectListenAccent('en-GB')"
              >
                UK
              </button>
            </div>

            <button
              v-if="phase === 'answering' && !showListenWord"
              type="button"
              class="btn btn-ghost btn-sm quiz-listen-fallback-btn"
              @click="showWordFallback"
            >
              {{ t('quiz.arena.showWordFallbackBtn') }}
            </button>
          </div>

          <p
            v-if="!isSpeechUnavailable && speech.lastError.value === 'not-allowed'"
            class="quiz-listen-status"
            role="status"
          >
            {{ t('quiz.arena.tapOrPressRToPlay') }}
          </p>
          <p
            v-else-if="!isSpeechUnavailable && speech.lastError.value === 'failed'"
            class="quiz-listen-status"
            role="status"
          >
            {{ t('quiz.arena.audioFailedHint') }}
          </p>
        </div>
      </template>

      <!-- ZH -> EN prompt -->
      <template v-else>
        <div class="quiz-prompt-zh-wrap">
          <span v-if="answerOption" class="sense-pos quiz-pos-tag">
            {{ answerOption.label_pos }}
          </span>
          <h3
            ref="promptFocusRef"
            tabindex="-1"
            class="quiz-prompt-zh quiz-prompt-focus"
          >
            {{ zhPromptLabel }}
          </h3>
        </div>
      </template>
    </article>

    <!-- 4 Options -->
    <ol class="quiz-options-list" :aria-label="t('quiz.arena.optionsAria')">
      <li
        v-for="(option, idx) in question.options"
        :key="option.id"
        class="quiz-option-card"
        :class="optionCardClass(option.id)"
      >
        <!-- Pre-reveal: choose option -->
        <button
          v-if="phase === 'answering'"
          type="button"
          class="quiz-option-btn"
          :data-option-id="option.id"
          @click="emit('answer', option.id)"
        >
          <kbd class="deck-kbd quiz-option-key" aria-hidden="true">{{ idx + 1 }}</kbd>
          <span
            class="quiz-option-text"
            :class="showsChineseOptions ? 'is-label' : 'is-word'"
          >
            {{ formatAnsweringOptionText(option) }}
          </span>
          <span v-if="showsChineseOptions" class="quiz-option-pos">
            {{ option.label_pos }}
          </span>
        </button>

        <!-- Post-reveal: status badge + expand/collapse detail -->
        <template v-else>
          <button
            type="button"
            class="quiz-option-btn is-revealed"
            :class="{'has-pos': showsChineseOptions}"
            :data-option-id="option.id"
            :aria-expanded="isExpanded(option.id)"
            :aria-controls="detailElementId(option.id)"
            @click="emit('toggle-option', option.id)"
          >
            <kbd class="deck-kbd quiz-option-key" aria-hidden="true">{{ idx + 1 }}</kbd>
            <span
              class="quiz-option-text"
              :class="showsChineseOptions ? 'is-label' : 'is-word'"
            >
              {{ showsChineseOptions ? option.label : option.word }}
            </span>
            <span v-if="showsChineseOptions" class="quiz-option-pos">
              {{ option.label_pos }}
            </span>
            <span
              v-if="optionBadge(option.id)"
              class="quiz-option-badge"
              :class="optionBadge(option.id)!.toneClass"
            >
              <Check
                v-if="optionBadge(option.id)!.icon === 'check'"
                class="app-icon"
                :size="14"
                :stroke-width="2.2"
                aria-hidden="true"
              />
              <X
                v-else
                class="app-icon"
                :size="14"
                :stroke-width="2.2"
                aria-hidden="true"
              />
              <span>{{ optionBadge(option.id)!.label }}</span>
            </span>
            <ChevronDown
              class="app-icon quiz-option-chevron"
              :class="{'is-open': isExpanded(option.id)}"
              :size="16"
              :stroke-width="1.9"
              aria-hidden="true"
            />
          </button>

          <QuizOptionDetail
            v-if="isExpanded(option.id)"
            :id="detailElementId(option.id)"
            :option="option"
            @open-word="(word) => emit('open-word', word)"
          />
        </template>
      </li>
    </ol>

    <!-- Action footer -->
    <div class="quiz-arena-footer">
      <p class="quiz-key-hint">
        {{ keyHintText }}
      </p>
      <button
        v-if="phase === 'revealed'"
        type="button"
        class="btn btn-primary quiz-next-btn"
        @click="onNextClick"
      >
        <span>{{ isLastQuestion ? t('quiz.arena.finishBtn') : t('quiz.arena.nextBtn') }}</span>
        <kbd class="deck-kbd deck-kbd-inverse" aria-hidden="true">Enter</kbd>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import {Check, ChevronDown, X} from '@lucide/vue';
import {computed, nextTick, onMounted, onUnmounted, ref, watch} from 'vue';
import {useI18n} from '../../composables/i18n';
import {prefersReducedMotion} from '../../composables/motion';
import {formatQuizTagLabel, maskQuizPromptWord} from '../../composables/quiz_format';
import type {QuizSessionProgress} from '../../composables/quiz_session';
import {useSpeech, type SpeechAccent, type SpeechController} from '../../composables/speech';
import type {
  QuestionKind,
  QuizExamTag,
  QuizOption,
  QuizSessionAnswer,
  QuizSessionQuestion,
} from '../../quiz_types';
import AppIcon from '../AppIcon.vue';
import QuizOptionDetail from './QuizOptionDetail.vue';

const props = withDefaults(
  defineProps<{
    phase: 'answering' | 'revealed';
    question: QuizSessionQuestion;
    direction: QuestionKind;
    answer: QuizSessionAnswer | null;
    progress: QuizSessionProgress;
    questionKey: string;
    expandedOptionIds: ReadonlySet<number>;
    isLastQuestion: boolean;
    /** Monotonic counter incremented when advancing via `next()` so focus moves to the new prompt. */
    focusPromptToken: number;
    /** Disables keyboard shortcuts while a confirmation overlay/region is open. */
    shortcutsDisabled?: boolean;
    /** Shared speech controller injected from QuizView (defaults to a local `useSpeech()`). */
    speech?: SpeechController;
    /** Exam word-list filter active for this random round (omitted when untagged or non-random). */
    tag?: QuizExamTag;
  }>(),
  {
    shortcutsDisabled: false,
    speech: undefined,
    tag: undefined,
  },
);

const emit = defineEmits<{
  answer: [optionId: number];
  next: [];
  'toggle-option': [optionId: number];
  'open-word': [word: string];
  abandon: [];
}>();

const INTERACTIVE_ENTER_SELECTOR =
  'button, a, input, select, textarea, summary, [role="button"], [role="tab"], [contenteditable]:not([contenteditable="false"])';

const {locale, t} = useI18n();
const speech = props.speech ?? useSpeech();

const tagChipText = computed<string>(() => {
  void locale.value;
  if (!props.tag) {
    return '';
  }
  return t('quiz.history.labeledChip', {
    label: t('quiz.setup.tagLabel'),
    value: formatQuizTagLabel(props.tag),
  });
});
const arenaRef = ref<HTMLElement | null>(null);
const promptFocusRef = ref<HTMLElement | null>(null);
const listenAccent = ref<SpeechAccent>('en-US');
const wordFallbackShown = ref<boolean>(false);
const hasPlayedQuestion = ref<boolean>(false);
let lastHandledFocusToken = 0;
let lastAutoPlayedKey = '';

const showsChineseOptions = computed<boolean>(() => props.direction !== 'zh-en');

const isSpeechUnavailable = computed<boolean>(
  () =>
    speech.availability.value === 'unsupported' ||
    speech.availability.value === 'no-english-voice',
);

const showListenWord = computed<boolean>(
  () => props.phase === 'revealed' || wordFallbackShown.value,
);

const zhPromptLabel = computed<string>(() => {
  const raw = answerOption.value?.label ?? '';
  if (props.phase === 'answering' && props.direction === 'zh-en') {
    return maskQuizPromptWord(raw, props.question.prompt.word);
  }
  return raw;
});

function formatAnsweringOptionText(option: QuizOption): string {
  if (!showsChineseOptions.value) {
    return option.word;
  }
  if (props.direction === 'listen-zh') {
    return maskQuizPromptWord(option.label, props.question.prompt.word);
  }
  return option.label;
}

const promptHintText = computed<string>(() => {
  if (props.direction === 'en-zh') {
    return t('quiz.arena.promptEnZhHint');
  }
  if (props.direction === 'listen-zh') {
    return t('quiz.arena.promptListenZhHint');
  }
  return t('quiz.arena.promptZhEnHint');
});

const keyHintText = computed<string>(() => {
  if (props.direction === 'listen-zh') {
    return props.phase === 'answering'
      ? t('quiz.arena.keyHintListenAnswering')
      : t('quiz.arena.keyHintListenRevealed');
  }
  return props.phase === 'answering'
    ? t('quiz.arena.keyHintAnswering')
    : t('quiz.arena.keyHintRevealed');
});

function replayPromptAudio(): void {
  if (props.direction !== 'listen-zh' || isSpeechUnavailable.value) {
    return;
  }
  hasPlayedQuestion.value = true;
  speech.speak(props.question.prompt.word, listenAccent.value);
}

function selectListenAccent(accent: SpeechAccent): void {
  listenAccent.value = accent;
  if (!isSpeechUnavailable.value) {
    replayPromptAudio();
  }
}

async function showWordFallback(): Promise<void> {
  wordFallbackShown.value = true;
  await nextTick();
  // Move focus to the prompt container so removing the fallback button does not drop focus to body.
  promptFocusRef.value?.focus({preventScroll: prefersReducedMotion()});
}

function cancelListeningSpeech(): void {
  if (props.direction === 'listen-zh' || speech.speaking.value) {
    speech.cancel();
  }
}

function onNextClick(): void {
  cancelListeningSpeech();
  emit('next');
}

function onAbandonClick(): void {
  cancelListeningSpeech();
  emit('abandon');
}

watch(
  [() => props.questionKey, () => props.phase, () => props.direction, () => props.shortcutsDisabled],
  ([nextKey, nextPhase, nextDir, nextDisabled], oldVal) => {
    const prevKey = oldVal?.[0];
    if (prevKey !== undefined && prevKey !== nextKey) {
      if (speech.speaking.value || speech.lastError.value !== null) {
        speech.cancel();
      }
      wordFallbackShown.value = false;
      hasPlayedQuestion.value = false;
    }
    if (
      nextDir === 'listen-zh' &&
      nextPhase === 'answering' &&
      !nextDisabled &&
      nextKey &&
      !hasPlayedQuestion.value &&
      lastAutoPlayedKey !== nextKey
    ) {
      lastAutoPlayedKey = nextKey;
      if (!isSpeechUnavailable.value) {
        hasPlayedQuestion.value = true;
        speech.speak(props.question.prompt.word, listenAccent.value);
      }
    }
  },
  {immediate: true},
);

const displayIndex = computed<number>(() => props.progress.index + 1);
const displayTotal = computed<number>(() =>
  Math.max(props.progress.total, props.progress.loaded, displayIndex.value),
);
const progressBarValue = computed<number>(() =>
  Math.min(props.progress.answered, displayTotal.value),
);

const answerOption = computed<QuizOption | undefined>(() =>
  props.question.options.find((opt) => opt.id === props.question.answer_id),
);

const isInferredPromptCefr = computed<boolean>(
  () => props.question.prompt.cefr_source === 'inferred',
);

const liveAnnouncement = computed<string>(() => {
  if (props.phase !== 'revealed' || !props.answer) {
    return '';
  }
  const word = props.question.prompt.word;
  const label = answerOption.value?.label ?? '';
  return props.answer.correct
    ? t('quiz.arena.announceCorrect', {word, label})
    : t('quiz.arena.announceWrong', {word, label});
});

function isExpanded(optionId: number): boolean {
  return props.expandedOptionIds.has(optionId);
}

function detailElementId(optionId: number): string {
  return `quiz-option-detail-${optionId}`;
}

function optionCardClass(optionId: number): Record<string, boolean> {
  if (props.phase !== 'revealed') {
    return {};
  }
  const isCorrect = optionId === props.question.answer_id;
  const isWrongPick =
    props.answer !== null &&
    props.answer.selectedOptionId === optionId &&
    !props.answer.correct;
  return {
    'is-correct': isCorrect,
    'is-wrong': isWrongPick,
    'is-muted': !isCorrect && !isWrongPick,
    'is-expanded': isExpanded(optionId),
  };
}

function optionBadge(
  optionId: number,
): {icon: 'check' | 'x'; label: string; toneClass: string} | null {
  if (props.phase !== 'revealed') {
    return null;
  }
  const isCorrect = optionId === props.question.answer_id;
  const isSelected = props.answer?.selectedOptionId === optionId;
  if (isCorrect) {
    return {
      icon: 'check',
      label: isSelected ? t('quiz.option.yourCorrect') : t('quiz.option.correctAnswer'),
      toneClass: 'is-correct',
    };
  }
  if (isSelected) {
    return {
      icon: 'x',
      label: t('quiz.option.yourWrong'),
      toneClass: 'is-wrong',
    };
  }
  return null;
}

function canFocusQuizPrompt(): boolean {
  if (props.shortcutsDisabled || typeof document === 'undefined') {
    return false;
  }
  const activeEl = document.activeElement;
  if (
    !activeEl ||
    activeEl === document.body ||
    activeEl === document.documentElement ||
    !activeEl.isConnected
  ) {
    return true;
  }
  const quizScope = arenaRef.value?.closest('.quiz-stage') ?? arenaRef.value;
  return Boolean(quizScope?.contains(activeEl));
}

async function maybeFocusPrompt(): Promise<void> {
  if (
    props.phase !== 'answering' ||
    props.focusPromptToken === 0 ||
    props.focusPromptToken === lastHandledFocusToken
  ) {
    return;
  }
  lastHandledFocusToken = props.focusPromptToken;
  await nextTick();
  if (props.phase !== 'answering' || !canFocusQuizPrompt()) {
    return;
  }
  const target = promptFocusRef.value;
  if (target && target.isConnected && !target.closest('[inert]')) {
    target.focus({preventScroll: prefersReducedMotion()});
  }
}

watch(
  [() => props.focusPromptToken, () => props.questionKey, () => props.phase],
  () => {
    void maybeFocusPrompt();
  },
);

// On reveal, move focus to Next instead of letting it fall to body. Next keeps
// the "1–4 then Enter" flow: focusing the chosen option would make Enter
// toggle its details instead of advancing.
watch(
  () => props.phase,
  async (nextPhase, prevPhase) => {
    if (prevPhase !== 'answering' || nextPhase !== 'revealed') {
      return;
    }
    await nextTick();
    if (props.phase !== 'revealed' || props.shortcutsDisabled) {
      return;
    }
    const nextBtn = arenaRef.value?.querySelector<HTMLButtonElement>('.quiz-next-btn');
    if (nextBtn && nextBtn.isConnected && !nextBtn.closest('[inert]')) {
      nextBtn.focus({preventScroll: prefersReducedMotion()});
    }
  },
);

function handleKeydown(event: KeyboardEvent): void {
  if (
    props.shortcutsDisabled ||
    event.defaultPrevented ||
    event.isComposing ||
    event.repeat ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey
  ) {
    return;
  }

  const targetEl = event.target instanceof Element ? event.target : null;
  const targetHtml = event.target instanceof HTMLElement ? event.target : null;
  const tagName = targetEl?.tagName;
  const isTyping =
    tagName === 'INPUT' ||
    tagName === 'TEXTAREA' ||
    tagName === 'SELECT' ||
    Boolean(targetHtml?.isContentEditable) ||
    Boolean(targetEl?.closest('[contenteditable]:not([contenteditable="false"])'));
  if (isTyping) {
    return;
  }

  if (event.key === '1' || event.key === '2' || event.key === '3' || event.key === '4') {
    const idx = Number(event.key) - 1;
    const option = props.question.options[idx];
    if (!option) {
      return;
    }
    event.preventDefault();
    if (props.phase === 'answering') {
      emit('answer', option.id);
    } else {
      emit('toggle-option', option.id);
    }
    return;
  }

  if ((event.key === 'r' || event.key === 'R') && props.direction === 'listen-zh') {
    event.preventDefault();
    replayPromptAudio();
    return;
  }

  if (event.key === 'Enter' && props.phase === 'revealed') {
    if (targetEl?.closest(INTERACTIVE_ENTER_SELECTOR)) {
      return;
    }
    event.preventDefault();
    onNextClick();
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown);
  void maybeFocusPrompt();
});

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown);
  if (speech.speaking.value || speech.lastError.value !== null) {
    speech.cancel();
  }
});
</script>
