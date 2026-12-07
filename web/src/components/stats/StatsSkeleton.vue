<template>
  <div
    class="stats-skeleton"
    role="status"
    aria-busy="true"
    :aria-label="accessibleLabel"
  >
    <div class="stats-skeleton-masthead">
      <div class="skeleton-line skeleton-w-45 stats-skeleton-heading" />
      <div class="skeleton-line skeleton-pill" />
    </div>

    <div class="stats-skeleton-folio">
      <div class="stats-skeleton-kpis">
        <div v-for="n in 4" :key="n" class="stats-skeleton-card">
          <div class="skeleton-line skeleton-w-45" />
          <div class="skeleton-line stats-skeleton-figure" />
          <div class="skeleton-line skeleton-w-70" />
        </div>
      </div>

      <div class="skeleton-divider" />

      <div class="stats-skeleton-chart">
        <div class="stats-skeleton-chart-col">
          <div class="stats-skeleton-chart-head">
            <div class="skeleton-line stats-skeleton-heading" />
            <div class="skeleton-line skeleton-pill" />
          </div>
          <div class="skeleton-line stats-skeleton-canvas" />
        </div>
        <div class="stats-skeleton-chart-col">
          <div class="stats-skeleton-chart-head">
            <div class="skeleton-line skeleton-w-45" />
            <div class="skeleton-line skeleton-pill" />
          </div>
          <div class="skeleton-line stats-skeleton-canvas" />
        </div>
      </div>
    </div>

    <div class="stats-skeleton-grid">
      <div v-for="panel in 2" :key="panel" class="stats-skeleton-card stats-skeleton-panel">
        <div class="skeleton-line skeleton-w-45" />
        <div class="skeleton-divider" />
        <div class="skeleton-line skeleton-w-85" />
        <div class="skeleton-line skeleton-w-70" />
        <div class="skeleton-line skeleton-w-85" />
        <div class="skeleton-line skeleton-w-45" />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import {useI18n} from '../../composables/i18n';

const props = withDefaults(
  defineProps<{
    /** Accessible announcement shown while stats are loading. */
    label?: string;
  }>(),
  {
    label: '',
  },
);

const {t} = useI18n();
const accessibleLabel = computed<string>(
  () => props.label || t('stats.loadingAria'),
);
</script>
