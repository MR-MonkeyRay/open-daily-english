<template>
  <section class="quiz-card quiz-summary-card" :aria-label="headingText">
    <div class="quiz-summary-head">
      <h3 class="quiz-summary-title">{{ headingText }}</h3>
      <div v-if="summary.total > 0" class="quiz-summary-chips">
        <span class="quiz-meta-chip quiz-summary-source-chip">
          {{ sourceLabel }}
        </span>
        <span
          v-if="tagChipText"
          class="quiz-meta-chip quiz-summary-tag-chip"
          data-summary-chip="tag"
        >
          {{ tagChipText }}
        </span>
      </div>
    </div>

    <div
      v-if="summary.total > 0 && summary.source === 'retry'"
      class="notice-banner quiz-summary-retry-notice"
      role="status"
    >
      <AppIcon name="alert" :size="15" />
      <span>{{ t('quiz.summary.retryDisclaimer') }}</span>
    </div>

    <div
      v-if="noticeText"
      class="notice-banner quiz-session-notice quiz-summary-notice"
      role="status"
    >
      <AppIcon name="alert" :size="15" />
      <span>{{ noticeText }}</span>
    </div>

    <template v-if="summary.total > 0">
      <dl class="quiz-summary-metrics tabular-nums">
        <div class="quiz-summary-stat">
          <dt class="quiz-summary-stat-label">{{ t('quiz.summary.scoreLabel') }}</dt>
          <dd class="quiz-summary-stat-value quiz-summary-score">
            {{ t('quiz.summary.score', {correct: formattedCorrect, total: formattedTotal}) }}
          </dd>
        </div>
        <div class="quiz-summary-stat">
          <dt class="quiz-summary-stat-label">{{ t('quiz.summary.accuracyLabel') }}</dt>
          <dd class="quiz-summary-stat-value quiz-summary-accuracy">
            {{ formattedAccuracy }}
          </dd>
        </div>
        <div class="quiz-summary-stat">
          <dt class="quiz-summary-stat-label">{{ t('quiz.summary.durationLabel') }}</dt>
          <dd class="quiz-summary-stat-value quiz-summary-duration">
            {{ formattedDuration }}
          </dd>
        </div>
      </dl>

      <div v-if="wrongItems.length > 0" class="quiz-summary-wrong-section">
        <h4 class="quiz-section-subtitle">
          {{ t('quiz.summary.wrongListHeading', {count: formattedWrongCount}) }}
        </h4>
        <ul class="quiz-summary-wrong-list">
          <li
            v-for="item in wrongItems"
            :key="item.key"
            class="quiz-summary-wrong-item"
          >
            <div class="quiz-summary-wrong-main">
              <div class="quiz-summary-wrong-head">
                <span class="quiz-summary-wrong-word">{{ item.word }}</span>
                <span
                  v-if="item.cefr"
                  class="meta-badge meta-badge-cefr"
                  :data-cefr="item.cefr"
                >
                  {{ item.cefr }}
                </span>
                <span v-if="item.pos" class="quiz-option-pos">{{ item.pos }}</span>
              </div>
              <p v-if="item.meaning" class="quiz-summary-wrong-meaning">
                {{ item.meaning }}
              </p>
            </div>
            <a
              :href="item.href"
              class="quiz-option-entry-link quiz-summary-word-link"
              @click="onWordLinkClick($event, item.word)"
            >
              <span>{{ t('quiz.option.viewFullEntry') }}</span>
              <AppIcon name="arrow-right" :size="13" />
            </a>
          </li>
        </ul>
      </div>
    </template>

    <div class="quiz-summary-actions">
      <button
        v-if="summary.total > 0 && canRetryWrong"
        type="button"
        class="btn btn-secondary quiz-summary-retry-wrong-btn"
        @click="emit('retry-wrong')"
      >
        {{ t('quiz.summary.retryWrongBtn') }}
      </button>
      <button
        type="button"
        class="btn btn-primary quiz-summary-next-btn"
        :disabled="Boolean(nextRoundBlockedReason)"
        :aria-describedby="nextRoundBlockedReason ? SUMMARY_NEXT_BLOCKED_ID : undefined"
        @click="emit('next-round')"
      >
        {{ t('quiz.summary.nextRoundBtn') }}
      </button>
      <button
        v-if="summary.total > 0 && hasActiveWrongWords"
        type="button"
        class="btn btn-secondary quiz-summary-practice-btn"
        @click="emit('practice-wrong-book')"
      >
        {{ t('quiz.summary.practiceWrongBookBtn') }}
      </button>
      <button
        type="button"
        class="btn btn-ghost quiz-summary-setup-btn"
        @click="emit('back-to-setup')"
      >
        {{ t('quiz.summary.backToSetupBtn') }}
      </button>
    </div>

    <p
      v-if="nextRoundBlockedReason"
      :id="SUMMARY_NEXT_BLOCKED_ID"
      class="quiz-start-blocked-hint quiz-summary-next-blocked-hint"
      role="status"
    >
      {{ nextRoundBlockedReason }}
    </p>
  </section>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import {buildExploreWordHref, isPlainPrimaryClick} from '../../composables/explore_link';
import {formatInteger} from '../../composables/format';
import {useI18n, type MessageKey} from '../../composables/i18n';
import {
  formatQuizAccuracy,
  formatQuizDuration,
  formatQuizTagLabel,
} from '../../composables/quiz_format';
import type {
  QuizCefrLevel,
  QuizSessionQuestion,
  QuizSessionSummary,
  QuizSource,
} from '../../quiz_types';
import AppIcon from '../AppIcon.vue';

interface SummaryWrongWordItem {
  key: string;
  word: string;
  pos: string;
  meaning: string;
  cefr?: QuizCefrLevel;
  href: string;
}

const SOURCE_LABEL_KEYS: Record<QuizSource, MessageKey> = {
  random: 'quiz.source.random',
  review: 'quiz.source.review',
  retry: 'quiz.source.retry',
};

const SUMMARY_NEXT_BLOCKED_ID = 'quiz-summary-next-blocked-hint';

const props = withDefaults(
  defineProps<{
    summary: QuizSessionSummary;
    wrongQuestions?: readonly QuizSessionQuestion[];
    noticeText?: string;
    canRetryWrong: boolean;
    hasActiveWrongWords: boolean;
    /** When non-empty, disables "Next round" and explains why (e.g. Listening unavailable). */
    nextRoundBlockedReason?: string;
  }>(),
  {
    wrongQuestions: () => [],
    noticeText: '',
    nextRoundBlockedReason: '',
  },
);

const emit = defineEmits<{
  'retry-wrong': [];
  'next-round': [];
  'practice-wrong-book': [];
  'back-to-setup': [];
  'open-word': [word: string];
}>();

const {locale, t} = useI18n();

const headingText = computed<string>(() =>
  props.summary.total > 0 ? t('quiz.summary.title') : t('quiz.summary.emptyTitle'),
);

const tagChipText = computed<string>(() => {
  void locale.value;
  if (props.summary.source !== 'random' || !props.summary.tag) {
    return '';
  }
  return t('quiz.history.labeledChip', {
    label: t('quiz.setup.tagLabel'),
    value: formatQuizTagLabel(props.summary.tag),
  });
});

const sourceLabel = computed<string>(() => t(SOURCE_LABEL_KEYS[props.summary.source]));

const formattedCorrect = computed<string>(() => formatInteger(props.summary.correct, locale.value));
const formattedTotal = computed<string>(() => formatInteger(props.summary.total, locale.value));
const formattedAccuracy = computed<string>(() =>
  formatQuizAccuracy(props.summary.correct, props.summary.total, locale.value),
);
const formattedDuration = computed<string>(() =>
  formatQuizDuration(props.summary.durationMs, locale.value),
);

const wrongItems = computed<SummaryWrongWordItem[]>(() => {
  if (props.summary.total <= 0) {
    return [];
  }
  if (props.wrongQuestions.length > 0) {
    return props.wrongQuestions.map((question, idx) => {
      const answerOption = question.options.find((opt) => opt.id === question.answer_id);
      return {
        key: `${idx}:${question.prompt.word}`,
        word: question.prompt.word,
        pos: answerOption?.label_pos ?? question.prompt.pos,
        meaning: answerOption?.label ?? '',
        cefr: question.prompt.cefr,
        href: buildExploreWordHref(question.prompt.word),
      };
    });
  }
  return props.summary.wrongWords.map((word, idx) => ({
    key: `${idx}:${word}`,
    word,
    pos: '',
    meaning: '',
    href: buildExploreWordHref(word),
  }));
});

const formattedWrongCount = computed<string>(() =>
  formatInteger(wrongItems.value.length, locale.value),
);

function onWordLinkClick(event: MouseEvent, word: string): void {
  if (!isPlainPrimaryClick(event)) {
    return;
  }
  event.preventDefault();
  emit('open-word', word);
}
</script>
