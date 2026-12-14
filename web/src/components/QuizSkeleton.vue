<template>
  <div
    class="quiz-skeleton"
    role="status"
    aria-busy="true"
    :aria-label="accessibleLabel"
  >
    <div class="quiz-skeleton-header" aria-hidden="true">
      <div class="skeleton-line quiz-skeleton-heading" />
      <div class="skeleton-pill-row">
        <div class="skeleton-line skeleton-pill quiz-skeleton-tab" />
        <div class="skeleton-line skeleton-pill quiz-skeleton-tab" />
        <div class="skeleton-line skeleton-pill quiz-skeleton-tab" />
      </div>
    </div>

    <div class="quiz-skeleton-card" aria-hidden="true">
      <div class="skeleton-line skeleton-title" />
      <div class="skeleton-line skeleton-w-70" />
      <div class="skeleton-divider" />
      <div class="skeleton-line skeleton-w-85" />
      <div class="skeleton-line skeleton-w-70" />
      <div class="skeleton-pill-row">
        <div class="skeleton-line skeleton-pill" />
        <div class="skeleton-line skeleton-pill" />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import {useI18n} from '../composables/i18n';

const props = withDefaults(
  defineProps<{
    /** Accessible announcement shown while the quiz view is loading. */
    label?: string;
  }>(),
  {
    label: '',
  },
);

const {t} = useI18n();
const accessibleLabel = computed<string>(() => props.label || t('quiz.loadingAria'));
</script>
