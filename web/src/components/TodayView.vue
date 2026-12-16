<template>
  <section
    class="reading-stage"
    :aria-label="t('today.stageAria')"
  >
    <div v-if="today.isViewingHistoryDate.value" class="today-history-chip-bar">
      <button
        type="button"
        class="edition-today-pill"
        @click="today.resetToToday()"
      >
        {{ t('today.backToToday') }}
      </button>
    </div>

    <div v-if="today.dailyErrorText.value" class="alert-banner" role="alert">
      <AppIcon name="alert" :size="15" />
      <span>{{ today.dailyErrorText.value }}</span>
      <button type="button" class="btn-link alert-retry" @click="today.retryDailyEdition">
        {{ t('today.retry') }}
      </button>
    </div>

    <div
      v-if="today.dailyFallbackFrom.value"
      class="notice-banner"
      role="status"
    >
      <template
        v-if="today.dailyEdition.value && today.dailyEdition.value.date !== today.dailyFallbackFrom.value"
      >
        {{ t('today.fallbackWithDate', {from: today.dailyFallbackFrom.value, to: today.dailyEdition.value.date}) }}
      </template>
      <template v-else>
        {{ t('today.fallbackLatest', {from: today.dailyFallbackFrom.value}) }}
      </template>
    </div>

    <Transition :name="today.dailyTransitionName.value" mode="out-in">
      <div
        v-if="today.dailyEdition.value"
        :key="`${today.dailyEdition.value.date}-${today.dailyEdition.value.word.id}`"
        class="editorial-spread"
      >
        <div class="spread-primary">
          <WordCard
            :word="today.dailyEdition.value.word"
            :dataset-version="datasetVersion"
            :show-quiz-cta="true"
            @quiz="emit('start-quiz')"
          />
        </div>
        <aside class="spread-companion">
          <QuoteBox :quote="today.dailyEdition.value.quote" />
        </aside>
      </div>
      <WordCardSkeleton
        v-else-if="!today.dailyErrorText.value"
        key="daily-skeleton"
        :label="t('today.loadingAria')"
      />
    </Transition>
  </section>
</template>

<script setup lang="ts">
import {useI18n} from '../composables/i18n';
import type {TodayEditionController} from '../composables/today_edition';
import AppIcon from './AppIcon.vue';
import QuoteBox from './QuoteBox.vue';
import WordCard from './WordCard.vue';
import WordCardSkeleton from './WordCardSkeleton.vue';

withDefaults(
  defineProps<{
    today: TodayEditionController;
    datasetVersion?: number | null;
  }>(),
  {
    datasetVersion: null,
  },
);

const emit = defineEmits<{
  'start-quiz': [];
}>();

const {t} = useI18n();
</script>
