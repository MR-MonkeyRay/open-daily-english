<template>
  <div class="quiz-setup-stack">
    <section
      v-if="resumableSession"
      class="quiz-card quiz-resume-card"
      :aria-label="t('quiz.resume.title')"
    >
      <div class="quiz-resume-info">
        <h3 class="quiz-card-heading">{{ t('quiz.resume.title') }}</h3>
        <div class="quiz-resume-meta">
          <span class="quiz-meta-chip">{{ resumableSourceLabel }}</span>
          <span class="quiz-meta-chip">{{ formatDiffLabel(resumableSession.diff) }}</span>
          <span
            v-if="resumableTagChipText"
            class="quiz-meta-chip"
            data-resume-chip="tag"
          >
            {{ resumableTagChipText }}
          </span>
          <span class="quiz-resume-progress tabular-nums">
            {{
              t('quiz.resume.progress', {
                answered: resumableSession.answers.length,
                total: resumableTotal,
              })
            }}
          </span>
        </div>
      </div>
      <div class="quiz-resume-actions">
        <button
          type="button"
          class="btn btn-primary quiz-resume-continue-btn"
          :disabled="busy"
          @click="emit('resume')"
        >
          {{ t('quiz.resume.continueBtn') }}
        </button>
        <button
          type="button"
          class="btn btn-ghost quiz-resume-discard-btn"
          :disabled="busy"
          @click="emit('discard')"
        >
          {{ t('quiz.resume.discardBtn') }}
        </button>
      </div>
    </section>

    <section class="quiz-card quiz-setup-panel" :aria-label="t('quiz.setup.heading')">
      <h3 class="quiz-card-heading">{{ t('quiz.setup.heading') }}</h3>

      <div class="quiz-setup-group">
        <span class="quiz-setup-label">{{ t('quiz.setup.diffLabel') }}</span>
        <div
          class="cefr-rail quiz-setup-rail"
          role="group"
          :aria-label="t('quiz.setup.diffLabel')"
        >
          <button
            v-for="item in DIFF_OPTIONS"
            :key="item.diff"
            type="button"
            class="cefr-pill quiz-diff-pill"
            :class="{'is-active': prefs.diff === item.diff}"
            :data-cefr="item.cefrTone"
            :data-quiz-diff="item.diff"
            :aria-pressed="prefs.diff === item.diff"
            @click="emit('update-prefs', {diff: item.diff})"
          >
            <span v-if="item.cefrTone" class="cefr-dot" aria-hidden="true" />
            <span>{{ formatDiffLabel(item.diff) }}</span>
          </button>
        </div>
      </div>

      <div class="quiz-setup-group">
        <span class="quiz-setup-label">{{ t('quiz.setup.tagLabel') }}</span>
        <div
          class="quiz-choice-rail quiz-tag-rail"
          role="group"
          :aria-label="t('quiz.setup.tagLabel')"
        >
          <button
            type="button"
            class="cefr-pill quiz-choice-pill quiz-tag-pill"
            :class="{'is-active': prefs.tag === null}"
            data-quiz-tag="all"
            :aria-pressed="prefs.tag === null"
            @click="emit('update-prefs', {tag: null})"
          >
            {{ t('quiz.setup.tagAll') }}
          </button>
          <button
            v-for="tag in QUIZ_EXAM_TAGS"
            :key="tag"
            type="button"
            class="cefr-pill quiz-choice-pill quiz-tag-pill"
            :class="{'is-active': prefs.tag === tag}"
            :data-quiz-tag="tag"
            :aria-pressed="prefs.tag === tag"
            @click="emit('update-prefs', {tag})"
          >
            {{ formatTagPillLabel(tag) }}
          </button>
        </div>
      </div>

      <div class="quiz-setup-group">
        <span class="quiz-setup-label">{{ t('quiz.setup.modeLabel') }}</span>
        <div
          class="quiz-choice-rail"
          role="group"
          :aria-label="t('quiz.setup.modeLabel')"
        >
          <button
            v-for="item in MODE_OPTIONS"
            :key="item.mode"
            type="button"
            class="cefr-pill quiz-choice-pill"
            :class="{'is-active': prefs.mode === item.mode}"
            :data-quiz-mode="item.mode"
            :aria-pressed="prefs.mode === item.mode"
            :disabled="item.mode === 'listen-zh' && isListeningUnavailable"
            :aria-describedby="item.mode === 'listen-zh' && listenModeHintText ? LISTEN_MODE_HINT_ID : undefined"
            @click="selectMode(item.mode)"
          >
            {{ t(item.labelKey) }}
          </button>
        </div>
        <p
          v-if="listenModeHintText"
          :id="LISTEN_MODE_HINT_ID"
          class="quiz-mode-hint"
          :class="{'is-unavailable': isListeningUnavailable}"
        >
          {{ listenModeHintText }}
        </p>
      </div>

      <div class="quiz-setup-group">
        <span class="quiz-setup-label">{{ t('quiz.setup.roundSizeLabel') }}</span>
        <div
          class="quiz-choice-rail"
          role="group"
          :aria-label="t('quiz.setup.roundSizeLabel')"
        >
          <button
            v-for="size in QUIZ_ROUND_SIZES"
            :key="size"
            type="button"
            class="cefr-pill quiz-choice-pill tabular-nums"
            :class="{'is-active': prefs.roundSize === size}"
            :data-quiz-size="size"
            :aria-pressed="prefs.roundSize === size"
            @click="emit('update-prefs', {roundSize: size})"
          >
            {{ t('quiz.setup.roundSizeUnit', {count: size}) }}
          </button>
        </div>
      </div>

      <div class="quiz-setup-group">
        <span class="quiz-setup-label">{{ t('quiz.setup.optionsLabel') }}</span>
        <div class="quiz-choice-rail quiz-toggle-rail">
          <button
            type="button"
            class="cefr-pill quiz-choice-pill quiz-avoid-mastered-toggle"
            :class="{
              'is-active': prefs.avoidMastered,
              'is-dimmed': masteredCount === 0,
            }"
            :aria-pressed="prefs.avoidMastered"
            :aria-describedby="masteredCount === 0 ? AVOID_MASTERED_HINT_ID : undefined"
            @click="emit('update-prefs', {avoidMastered: !prefs.avoidMastered})"
          >
            <span class="quiz-toggle-indicator" aria-hidden="true" />
            <span>{{ t('quiz.setup.avoidMasteredLabel') }}</span>
            <span class="quiz-toggle-count tabular-nums">
              {{ t('quiz.setup.avoidMasteredCount', {count: formattedMasteredCount}) }}
            </span>
          </button>
        </div>
        <p
          v-if="masteredCount === 0"
          :id="AVOID_MASTERED_HINT_ID"
          class="quiz-mode-hint quiz-avoid-mastered-hint"
        >
          {{ t('quiz.setup.avoidMasteredEmptyHint', {target: MASTERED_STREAK_THRESHOLD}) }}
        </p>
      </div>

      <div class="quiz-setup-footer">
        <button
          type="button"
          class="btn quiz-start-btn"
          :class="resumableSession ? 'btn-secondary' : 'btn-primary'"
          :disabled="busy || isStartBlockedBySpeech"
          :aria-describedby="isStartBlockedBySpeech ? START_BLOCKED_HINT_ID : undefined"
          @click="emit('start')"
        >
          {{ resumableSession ? t('quiz.setup.discardAndStartBtn') : t('quiz.setup.startBtn') }}
        </button>
        <p
          v-if="isStartBlockedBySpeech"
          :id="START_BLOCKED_HINT_ID"
          class="quiz-start-blocked-hint"
          role="status"
        >
          {{ t('quiz.setup.listenStartBlocked') }}
        </p>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import {formatInteger} from '../../composables/format';
import {useI18n, type MessageKey} from '../../composables/i18n';
import {formatQuizTagLabel} from '../../composables/quiz_format';
import {MASTERED_STREAK_THRESHOLD, type QuizPrefsPatch} from '../../composables/quiz_storage';
import type {SpeechAvailability} from '../../composables/speech';
import {
  QUIZ_EXAM_TAGS,
  QUIZ_ROUND_SIZES,
  type QuizDiff,
  type QuizExamTag,
  type QuizMode,
  type QuizPrefsData,
  type QuizSessionData,
  type QuizSource,
} from '../../quiz_types';

const LISTEN_MODE_HINT_ID = 'quiz-listen-mode-hint';
const START_BLOCKED_HINT_ID = 'quiz-start-blocked-hint';
const AVOID_MASTERED_HINT_ID = 'quiz-avoid-mastered-hint';

const props = withDefaults(
  defineProps<{
    prefs: QuizPrefsData;
    resumableSession: QuizSessionData | null;
    busy?: boolean;
    speechAvailability?: SpeechAvailability;
    speechVoicesKnown?: boolean;
    masteredCount?: number;
  }>(),
  {
    busy: false,
    speechAvailability: 'ready',
    speechVoicesKnown: true,
    masteredCount: 0,
  },
);

const emit = defineEmits<{
  'update-prefs': [patch: QuizPrefsPatch];
  start: [];
  resume: [];
  discard: [];
}>();

const DIFF_OPTIONS: readonly {diff: QuizDiff; cefrTone?: string}[] = [
  {diff: 0},
  {diff: 1, cefrTone: 'A1'},
  {diff: 2, cefrTone: 'A2'},
  {diff: 3, cefrTone: 'B1'},
  {diff: 4, cefrTone: 'B2'},
  {diff: 5, cefrTone: 'C1'},
];

const MODE_OPTIONS: readonly {mode: QuizMode; labelKey: MessageKey}[] = [
  {mode: 'en-zh', labelKey: 'quiz.setup.modeEnZh'},
  {mode: 'zh-en', labelKey: 'quiz.setup.modeZhEn'},
  {mode: 'listen-zh', labelKey: 'quiz.setup.modeListenZh'},
  {mode: 'mixed', labelKey: 'quiz.setup.modeMixed'},
];

const SOURCE_LABEL_KEYS: Record<QuizSource, MessageKey> = {
  random: 'quiz.source.random',
  review: 'quiz.source.review',
  retry: 'quiz.source.retry',
};

const {locale, t} = useI18n();

const formattedMasteredCount = computed<string>(() =>
  formatInteger(Math.max(0, props.masteredCount), locale.value),
);

const isListeningUnavailable = computed<boolean>(
  () =>
    props.speechAvailability === 'unsupported' ||
    props.speechAvailability === 'no-english-voice',
);

const isStartBlockedBySpeech = computed<boolean>(
  () => props.prefs.mode === 'listen-zh' && isListeningUnavailable.value,
);

const listenModeHintText = computed<string>(() => {
  if (props.speechAvailability === 'unsupported') {
    return t('quiz.setup.listenUnsupported');
  }
  if (props.speechAvailability === 'no-english-voice') {
    return t('quiz.setup.listenNoVoice');
  }
  if (
    props.speechAvailability === 'ready' &&
    !props.speechVoicesKnown &&
    props.prefs.mode === 'listen-zh'
  ) {
    return t('quiz.setup.listenVoicesUnknown');
  }
  return '';
});

function selectMode(mode: QuizMode): void {
  if (mode === 'listen-zh' && isListeningUnavailable.value) {
    return;
  }
  emit('update-prefs', {mode});
}

function formatDiffLabel(diff: QuizDiff): string {
  if (diff === 0) {
    return t('quiz.setup.diffMixed');
  }
  if (diff === 1) {
    return 'A1';
  }
  if (diff === 2) {
    return 'A2';
  }
  if (diff === 3) {
    return 'B1';
  }
  if (diff === 4) {
    return 'B2';
  }
  return t('quiz.setup.diffC1C2');
}

function formatTagPillLabel(tag: QuizExamTag): string {
  // Read `locale.value` so Vue tracks reactive locale changes for `examTagLabel`.
  void locale.value;
  return formatQuizTagLabel(tag);
}

const resumableSourceLabel = computed<string>(() =>
  props.resumableSession ? t(SOURCE_LABEL_KEYS[props.resumableSession.source]) : '',
);

const resumableTagChipText = computed<string>(() => {
  void locale.value;
  const s = props.resumableSession;
  if (!s || s.source !== 'random' || !s.tag) {
    return '';
  }
  return t('quiz.history.labeledChip', {
    label: t('quiz.setup.tagLabel'),
    value: formatQuizTagLabel(s.tag),
  });
});

const resumableTotal = computed<number>(() => {
  const s = props.resumableSession;
  if (!s) {
    return 0;
  }
  if (s.source === 'random') {
    return s.deck === null || s.deck.nextOffset === null ? s.questions.length : s.roundSize;
  }
  if (s.source === 'review') {
    return s.questions.length + s.pendingReviewWords.length;
  }
  return s.questions.length;
});
</script>
