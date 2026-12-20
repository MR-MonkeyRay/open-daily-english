<template>
  <section
    class="empty-state-card async-view-error"
    role="alert"
    :aria-labelledby="titleId"
  >
    <span class="empty-state-medallion async-view-error-medallion" aria-hidden="true">
      <AppIcon name="alert" :size="20" class="empty-state-icon" />
    </span>
    <h2 :id="titleId" class="async-view-error-title">{{ titleText }}</h2>
    <p class="empty-state-text">{{ messageText }}</p>
    <div class="async-view-error-actions">
      <button
        type="button"
        class="btn btn-primary"
        @keydown="guardBusyKeydown($event)"
        @click="emit('retry')"
      >
        <AppIcon name="refresh" :size="15" />
        <span>{{ t('asyncView.retry') }}</span>
      </button>
      <button
        type="button"
        class="btn btn-secondary"
        @click="emit('reload')"
      >
        <span>{{ t('asyncView.reload') }}</span>
      </button>
    </div>
  </section>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import type {AsyncViewId} from '../composables/async_view';
import {guardBusyKeydown} from '../composables/focus_restore';
import {useI18n, type MessageKey} from '../composables/i18n';
import AppIcon from './AppIcon.vue';

const props = withDefaults(
  defineProps<{
    /** Which lazy-loaded tab failed to load. */
    view: AsyncViewId;
    /** True when the failure came from a Vite stale-chunk preload error. */
    isPreloadError?: boolean;
  }>(),
  {
    isPreloadError: false,
  },
);

const emit = defineEmits<{
  retry: [];
  reload: [];
}>();

const {t} = useI18n();

const VIEW_LABEL_KEYS: Record<AsyncViewId, MessageKey> = {
  quiz: 'nav.quiz',
  stats: 'nav.stats',
  docs: 'nav.docs',
};

const titleId = computed<string>(() => `async-view-error-title-${props.view}`);
const viewLabel = computed<string>(() => t(VIEW_LABEL_KEYS[props.view]));
const titleText = computed<string>(() =>
  t(
    props.isPreloadError ? 'asyncView.preloadFailedTitle' : 'asyncView.loadFailedTitle',
    {view: viewLabel.value},
  ),
);
const messageText = computed<string>(() =>
  t(props.isPreloadError ? 'asyncView.preloadFailedMessage' : 'asyncView.loadFailedMessage'),
);
</script>
