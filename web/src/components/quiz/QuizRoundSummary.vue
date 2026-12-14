<template>
  <section class="quiz-card quiz-summary-card" :aria-label="t('quiz.summary.title')">
    <h3 class="quiz-summary-title">
      {{ summary.total > 0 ? t('quiz.summary.title') : t('quiz.summary.emptyTitle') }}
    </h3>

    <div v-if="summary.total > 0" class="quiz-summary-metrics tabular-nums">
      <p class="quiz-summary-score">
        {{ t('quiz.summary.score', {correct: summary.correct, total: summary.total}) }}
      </p>
      <p class="quiz-summary-accuracy">
        {{ t('quiz.summary.accuracy', {percent: accuracyPercent}) }}
      </p>
    </div>

    <div class="quiz-summary-actions">
      <button
        type="button"
        class="btn btn-primary quiz-summary-next-btn"
        @click="emit('next-round')"
      >
        {{ t('quiz.summary.nextRoundBtn') }}
      </button>
      <button
        v-if="canRetryWrong"
        type="button"
        class="btn btn-secondary quiz-summary-retry-wrong-btn"
        @click="emit('retry-wrong')"
      >
        {{ t('quiz.summary.retryWrongBtn') }}
      </button>
      <button
        type="button"
        class="btn btn-ghost quiz-summary-setup-btn"
        @click="emit('back-to-setup')"
      >
        {{ t('quiz.summary.backToSetupBtn') }}
      </button>
    </div>
  </section>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import {useI18n} from '../../composables/i18n';
import type {QuizSessionSummary} from '../../quiz_types';

const props = defineProps<{
  summary: QuizSessionSummary;
  canRetryWrong: boolean;
}>();

const emit = defineEmits<{
  'next-round': [];
  'retry-wrong': [];
  'back-to-setup': [];
}>();

const {t} = useI18n();

const accuracyPercent = computed<number>(() => {
  if (props.summary.total <= 0) {
    return 0;
  }
  return Math.round((props.summary.correct / props.summary.total) * 100);
});
</script>
