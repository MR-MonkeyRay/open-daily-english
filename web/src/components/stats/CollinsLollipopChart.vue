<template>
  <div class="collins-lollipop-card">
    <ul class="collins-matrix collins-lollipop-list" :aria-label="ariaLabel">
      <li
        v-for="row in ratedRows"
        :key="row.name"
        class="collins-row collins-lollipop-row"
      >
        <span class="collins-label-wrap">
          <span class="collins-stars" :aria-label="row.label">
            <svg
              v-for="s in 5"
              :key="s"
              class="collins-star-svg"
              :class="{'is-lit': s <= row.stars}"
              viewBox="0 0 16 16"
              aria-hidden="true"
            >
              <path
                d="M8 1.4l1.95 3.95 4.36.63-3.15 3.07.74 4.34L8 11.34l-3.9 2.05.74-4.34L1.69 5.98l4.36-.63L8 1.4z"
              />
            </svg>
          </span>
        </span>

        <!-- Brass Lollipop Stem + Weighted Circular Bead -->
        <span class="collins-lollipop-track" aria-hidden="true">
          <span
            class="collins-lollipop-stem"
            :class="{'is-high-tier': row.stars >= 4}"
            :style="{width: `${Math.max(4, row.barPct)}%`}"
          >
            <span
              class="collins-lollipop-bead"
              :class="{'is-high-tier': row.stars >= 4}"
              :style="{
                width: `${7 + row.stars * 0.9}px`,
                height: `${7 + row.stars * 0.9}px`,
              }"
            />
          </span>
        </span>

        <span class="collins-metrics tabular-nums">
          <span class="collins-count">{{ row.formattedCount }}</span>
          <span class="collins-pct">{{ row.formattedPercent }}</span>
        </span>
      </li>
    </ul>

    <!-- Broken-Axis Long-Tail Pedestal for 0★ Unrated Entries -->
    <div
      v-if="unratedRow"
      class="stats-feature-footnote is-unrated collins-unrated-pedestal tabular-nums"
    >
      <span class="stats-feature-footnote-label">{{ unratedRow.label }}</span>
      <span class="stats-feature-footnote-metrics">
        <strong>{{ unratedRow.formattedCount }}</strong>
        <span>{{ unratedRow.formattedPercent }}</span>
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import {formatInteger, formatPercent} from '../../composables/format';
import {useI18n} from '../../composables/i18n';

export interface CollinsStarDatum {
  name: string;
  count: number;
}

const props = withDefaults(
  defineProps<{
  items: readonly CollinsStarDatum[];
  ariaLabel?: string;
  }>(),
  {ariaLabel: ''},
);

const {locale, t} = useI18n();

const allValid = computed(() =>
  [...props.items].filter((item) => item.count >= 0),
);

const totalCount = computed<number>(() =>
  allValid.value.reduce((sum, item) => sum + item.count, 0),
);

const ratedRows = computed(() => {
  const rated = allValid.value
    .filter((item) => Number(item.name) > 0)
    .sort((a, b) => Number(b.name) - Number(a.name));
  const ratedMax = rated.reduce((m, item) => (item.count > m ? item.count : m), 0);
  const total = totalCount.value;

  return rated.map((item) => {
    const stars = Math.max(1, Math.min(5, Number.parseInt(item.name, 10) || 1));
    return {
      name: item.name,
      stars,
      label: t('stats.collins.star', {n: item.name}),
      barPct: ratedMax > 0 ? Number(((item.count / ratedMax) * 100).toFixed(2)) : 0,
      formattedCount: formatInteger(item.count, locale.value),
      formattedPercent: total > 0 ? formatPercent(item.count / total, locale.value) : '0%',
    };
  });
});

const unratedRow = computed(() => {
  const unrated = allValid.value.find((item) => Number(item.name) === 0);
  if (!unrated) {
    return null;
  }
  const total = totalCount.value;
  return {
    label: t('stats.collins.unrated'),
    formattedCount: formatInteger(unrated.count, locale.value),
    formattedPercent: total > 0 ? formatPercent(unrated.count / total, locale.value) : '0%',
  };
});
</script>
