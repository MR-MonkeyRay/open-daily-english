<template>
  <div class="length-ruler-card" @mouseleave="hoveredBucket = null">
    <div v-if="buckets.length === 0" class="stats-empty-note" role="status">—</div>

    <template v-else>
      <!-- 1D Proportional Luminance Spectrum + Millimeter Ruler Scale -->
      <div class="length-spectrum-wrap" role="group" :aria-label="ariaSummary">
        <div class="length-spectrum-track">
          <button
            v-for="(bucket, idx) in buckets"
            :key="bucket.name"
            type="button"
            class="length-spectrum-seg"
            :class="{
              'is-active': hoveredBucket === bucket.name,
              'is-dim': hoveredBucket !== null && hoveredBucket !== bucket.name,
            }"
            :data-tier="idx"
            :style="{flexGrow: Math.max(4, bucket.sharePct)}"
            :aria-label="bucket.label"
            :title="bucket.label"
            @mouseenter="hoveredBucket = bucket.name"
            @focus="hoveredBucket = bucket.name"
            @blur="hoveredBucket = null"
            @click="hoveredBucket = hoveredBucket === bucket.name ? null : bucket.name"
          />
        </div>

        <div class="length-ruler-ticks tabular-nums" aria-hidden="true">
          <span v-for="mark in [0, 25, 50, 75, 100]" :key="mark" class="length-ruler-mark">
            {{ mark }}%
          </span>
        </div>
      </div>

      <!-- 4-Column Caliper Readout Cards -->
      <div class="length-readout-grid" role="group" :aria-label="ariaLabel">
        <div
          v-for="(bucket, idx) in buckets"
          :key="`col-${bucket.name}`"
          class="length-col length-caliper-card tabular-nums"
          :class="{
            'is-peak': bucket.isPeak,
            'is-active': hoveredBucket === bucket.name,
          }"
          @mouseenter="hoveredBucket = bucket.name"
        >
          <div class="length-caliper-top">
            <span class="length-caliper-swatch" :data-tier="idx" aria-hidden="true" />
            <span class="length-col-bucket">
              {{ t('stats.panel.wordLengthUnit', {bucket: bucket.name}) }}
            </span>
          </div>
          <strong class="length-col-pct">{{ bucket.formattedPercent }}</strong>
          <span class="length-col-count">{{ bucket.formattedCount }}</span>
          <span v-if="bucket.isPeak" class="length-peak-badge">
            {{ t('stats.corpus.rulerPeakBadge') }}
          </span>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import {computed, ref} from 'vue';
import {formatInteger, formatPercent} from '../../composables/format';
import {useI18n} from '../../composables/i18n';

export interface WordLengthDatum {
  name: string;
  count: number;
}

const LENGTH_BUCKET_ORDER: Readonly<Record<string, number>> = {
  '1-4': 0,
  '5-8': 1,
  '9-12': 2,
  '13+': 3,
};

const props = withDefaults(
  defineProps<{
  items: readonly WordLengthDatum[];
  ariaLabel?: string;
  }>(),
  {ariaLabel: ''},
);

const {locale, t} = useI18n();
const hoveredBucket = ref<string | null>(null);

const buckets = computed(() => {
  const sorted = [...props.items]
    .filter((item) => item.count > 0)
    .sort((a, b) => {
      const oa = LENGTH_BUCKET_ORDER[a.name] ?? 99;
      const ob = LENGTH_BUCKET_ORDER[b.name] ?? 99;
      return oa - ob || a.name.localeCompare(b.name);
    });
  const total = sorted.reduce((sum, item) => sum + item.count, 0);
  const max = sorted.reduce((m, item) => (item.count > m ? item.count : m), 0);

  return sorted.map((item) => {
    const formattedCount = formatInteger(item.count, locale.value);
    const formattedPercent = total > 0 ? formatPercent(item.count / total, locale.value) : '0%';
    const unitLabel = t('stats.panel.wordLengthUnit', {bucket: item.name});
    return {
      name: item.name,
      count: item.count,
      isPeak: max > 0 && item.count === max,
      sharePct: total > 0 ? (item.count / total) * 100 : 0,
      formattedCount,
      formattedPercent,
      label: `${unitLabel}: ${formattedCount} (${formattedPercent})`,
    };
  });
});

const ariaSummary = computed<string>(() => {
  const detail = buckets.value
    .map(
      (b) =>
        `${t('stats.panel.wordLengthUnit', {bucket: b.name})} ${b.formattedPercent}`,
    )
    .join(', ');
  return props.ariaLabel ? `${props.ariaLabel}: ${detail}` : detail;
});
</script>
