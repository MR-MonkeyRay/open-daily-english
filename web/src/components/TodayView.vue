<template>
  <section
    class="reading-stage"
    :aria-label="t('today.stageAria')"
  >
    <div
      class="sr-only today-live-region"
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {{ statusAnnouncement }}
    </div>

    <div v-if="today.dailyErrorText.value" class="alert-banner" role="alert">
      <AppIcon name="alert" :size="15" />
      <span>{{ today.dailyErrorText.value }}</span>
      <div class="alert-actions">
        <button
          ref="retryBtnRef"
          type="button"
          class="btn-link alert-retry"
          @keydown="guardBusyKeydown($event)"
          @click="onRetry($event)"
        >
          {{ t('today.retry') }}
        </button>
        <button
          v-if="today.canReturnToToday.value"
          type="button"
          class="btn-link today-return-btn"
          @click="onReturnToToday"
        >
          {{ t('today.backToToday') }}
        </button>
      </div>
    </div>

    <div
      v-else-if="noticeBannerText"
      class="notice-banner"
      :class="{'notice-banner-inline': today.canReturnToToday.value}"
      role="status"
    >
      <span>{{ noticeBannerText }}</span>
      <button
        v-if="today.canReturnToToday.value"
        type="button"
        class="btn-link today-return-btn"
        @click="onReturnToToday"
      >
        {{ t('today.backToToday') }}
      </button>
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
import {computed, nextTick, onMounted, ref, watch} from 'vue';
import {
  guardBusyKeydown,
  injectPageHeadingRef,
  usePendingFocusRestore,
} from '../composables/focus_restore';
import {formatEditionDate} from '../composables/format';
import {useI18n} from '../composables/i18n';
import type {TodayEditionController} from '../composables/today_edition';
import AppIcon from './AppIcon.vue';
import QuoteBox from './QuoteBox.vue';
import WordCard from './WordCard.vue';
import WordCardSkeleton from './WordCardSkeleton.vue';

const props = withDefaults(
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
  'return-to-today': [];
}>();

const i18n = useI18n();
const {t} = i18n;
const statusAnnouncement = ref<string>('');
const retryBtnRef = ref<HTMLButtonElement | null>(null);
const pageHeadingRef = injectPageHeadingRef();
const retryFocus = usePendingFocusRestore();

const noticeBannerText = computed<string>(() => {
  const fallbackFrom = props.today.dailyFallbackFrom.value;
  if (fallbackFrom) {
    const edition = props.today.dailyEdition.value;
    if (edition && edition.date !== fallbackFrom) {
      return t('today.fallbackWithDate', {from: fallbackFrom, to: edition.date});
    }
    return t('today.fallbackLatest', {from: fallbackFrom});
  }
  const pastDate = props.today.pastEditionDate.value;
  if (pastDate) {
    return t('today.pastEdition', {
      date: formatEditionDate(pastDate, i18n.locale.value),
    });
  }
  return '';
});

function announceReturnIfPending(): void {
  const word = props.today.dailyEdition.value?.word.word;
  if (!word || props.today.isViewingPastEdition.value) {
    return;
  }
  if (!props.today.consumeReturnAnnouncement()) {
    return;
  }
  statusAnnouncement.value = t('today.returnedToToday', {word});
}

async function onRetry(event: MouseEvent): Promise<void> {
  if (!props.today.dailyErrorText.value) {
    return;
  }
  const trigger =
    event.currentTarget instanceof HTMLElement ? event.currentTarget : retryBtnRef.value;
  const pending = retryFocus.begin(trigger);
  try {
    await props.today.retryDailyEdition();
    await nextTick();
    if (!pending.isActive()) {
      return;
    }
    if (props.today.dailyErrorText.value) {
      pending.restore(retryBtnRef.value);
    } else if (props.today.dailyEdition.value) {
      pending.restore(pageHeadingRef?.value);
    }
  } finally {
    pending.cancel();
  }
}

function onReturnToToday(): void {
  statusAnnouncement.value = '';
  emit('return-to-today');
}

watch(
  () => props.today.isViewingPastEdition.value,
  (isPast) => {
    if (isPast) {
      statusAnnouncement.value = '';
    }
  },
);

watch(
  () => props.today.returnedToTodaySeq.value,
  () => {
    announceReturnIfPending();
  },
);

onMounted(() => {
  // Mount the live region empty first so screen readers notice the update when
  // Today remounts after returning via the header brand link from another view.
  void nextTick(() => announceReturnIfPending());
});
</script>
