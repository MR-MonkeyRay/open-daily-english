<template>
  <div
    class="docs-layout docs-skeleton"
    role="status"
    aria-busy="true"
    :aria-label="accessibleLabel"
  >
    <aside class="docs-toc" aria-hidden="true">
      <div class="docs-skeleton-toc">
        <div class="skeleton-line skeleton-w-45" />
        <div class="skeleton-line skeleton-w-85" />
        <div class="skeleton-line skeleton-w-70" />
        <div class="skeleton-line skeleton-w-85" />
        <div class="skeleton-line skeleton-w-45" />
      </div>
    </aside>

    <div class="docs-main" aria-hidden="true">
      <div class="docs-hero-card docs-skeleton-card">
        <div class="skeleton-line skeleton-title" />
        <div class="skeleton-line skeleton-w-85" />
        <div class="skeleton-pill-row">
          <div class="skeleton-line skeleton-pill" />
          <div class="skeleton-line skeleton-pill" />
        </div>
        <div class="skeleton-divider" />
        <div class="skeleton-line skeleton-w-70" />
        <div class="skeleton-line skeleton-w-85" />
      </div>

      <div class="docs-hero-card docs-skeleton-card">
        <div class="skeleton-line skeleton-w-45" />
        <div class="skeleton-divider" />
        <div class="skeleton-line skeleton-w-85" />
        <div class="skeleton-line skeleton-w-70" />
        <div class="skeleton-line skeleton-w-85" />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import {useI18n} from '../composables/i18n';

const props = withDefaults(
  defineProps<{
    /** Accessible announcement shown while API docs are loading. */
    label?: string;
  }>(),
  {
    label: '',
  },
);

const {t} = useI18n();
const accessibleLabel = computed<string>(() => props.label || t('docs.loadingAria'));
</script>
