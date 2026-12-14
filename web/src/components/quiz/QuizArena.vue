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
      </div>
      <button
        type="button"
        class="btn btn-ghost btn-sm quiz-abandon-btn"
        @click="emit('abandon')"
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
        {{ direction === 'en-zh' ? t('quiz.arena.promptEnZhHint') : t('quiz.arena.promptZhEnHint') }}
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
            {{ answerOption?.label ?? '' }}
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
            :class="direction === 'zh-en' ? 'is-word' : 'is-label'"
          >
            {{ direction === 'en-zh' ? option.label : option.word }}
          </span>
          <span v-if="direction === 'en-zh'" class="quiz-option-pos">
            {{ option.label_pos }}
          </span>
        </button>

        <!-- Post-reveal: status badge + expand/collapse detail -->
        <template v-else>
          <button
            type="button"
            class="quiz-option-btn is-revealed"
            :data-option-id="option.id"
            :aria-expanded="isExpanded(option.id)"
            :aria-controls="detailElementId(option.id)"
            @click="emit('toggle-option', option.id)"
          >
            <kbd class="deck-kbd quiz-option-key" aria-hidden="true">{{ idx + 1 }}</kbd>
            <span
              class="quiz-option-text"
              :class="direction === 'zh-en' ? 'is-word' : 'is-label'"
            >
              {{ direction === 'en-zh' ? option.label : option.word }}
            </span>
            <span v-if="direction === 'en-zh'" class="quiz-option-pos">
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
        {{ phase === 'answering' ? t('quiz.arena.keyHintAnswering') : t('quiz.arena.keyHintRevealed') }}
      </p>
      <button
        v-if="phase === 'revealed'"
        type="button"
        class="btn btn-primary quiz-next-btn"
        @click="emit('next')"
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
import type {QuizSessionProgress} from '../../composables/quiz_session';
import type {
  QuestionKind,
  QuizOption,
  QuizSessionAnswer,
  QuizSessionQuestion,
} from '../../quiz_types';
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
  }>(),
  {
    shortcutsDisabled: false,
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

const {t} = useI18n();
const arenaRef = ref<HTMLElement | null>(null);
const promptFocusRef = ref<HTMLElement | null>(null);
let lastHandledFocusToken = 0;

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
  promptFocusRef.value?.focus({preventScroll: prefersReducedMotion()});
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
    if (props.phase !== 'revealed') {
      return;
    }
    arenaRef.value
      ?.querySelector<HTMLButtonElement>('.quiz-next-btn')
      ?.focus({preventScroll: prefersReducedMotion()});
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

  if (event.key === 'Enter' && props.phase === 'revealed') {
    if (targetEl?.closest(INTERACTIVE_ENTER_SELECTOR)) {
      return;
    }
    event.preventDefault();
    emit('next');
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown);
  void maybeFocusPrompt();
});

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown);
});
</script>
