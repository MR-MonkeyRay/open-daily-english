<template>
  <div class="cefr-radar-pod">
    <div class="cefr-radar-svg-wrap" role="img" :aria-label="ariaSummary">
      <svg class="cefr-radar-svg" viewBox="0 0 236 206" aria-hidden="true">
        <!-- Concentric Regular Hexagonal Web -->
        <polygon
          v-for="(pts, rIdx) in radar.rings"
          :key="rIdx"
          class="cefr-radar-ring"
          :points="pts"
        />
        <!-- Radial Spokes -->
        <line
          v-for="v in radar.vertices"
          :key="`spoke-${v.id}`"
          class="cefr-radar-spoke"
          x1="118"
          y1="103"
          :x2="v.axisX"
          :y2="v.axisY"
        />
        <!-- Filled Proficiency Polygon -->
        <polygon
          v-if="radar.totalCount > 0"
          class="cefr-radar-area"
          :points="radar.polygonPoints"
        />
        <!-- Interactive Vertex Dots & Axis Labels -->
        <g
          v-for="v in radar.vertices"
          :key="`vertex-${v.id}`"
          class="cefr-radar-vertex-group"
          :class="{'is-selected': selectedCefr === v.id}"
          @click="onToggleCefr(v.id)"
        >
          <circle
            class="cefr-radar-dot"
            :cx="v.pointX"
            :cy="v.pointY"
            :r="selectedCefr === v.id ? 5 : v.count > 0 ? 3.5 : 2"
          />
          <text
            class="cefr-radar-label"
            :x="v.labelX"
            :y="v.labelY"
            :text-anchor="v.textAnchor"
            dominant-baseline="central"
          >
            {{ v.id }}
          </text>
        </g>
      </svg>
    </div>

    <!-- Interactive Level Capsules: Click to cross-filter hot words, action arrow jumps to Explore -->
    <div class="cefr-radar-pills" role="group" :aria-label="ariaLabel">
      <div
        v-for="row in activeAxisRows"
        :key="row.id"
        class="cefr-radar-pill-group"
        :class="{'is-selected': selectedCefr === row.id}"
      >
        <button
          type="button"
          class="cefr-radar-pill tabular-nums"
          :aria-pressed="selectedCefr === row.id"
          :title="row.fullLabel"
          @click="onToggleCefr(row.id)"
        >
          <span class="meta-badge meta-badge-cefr" :data-cefr="row.id">{{ row.id }}</span>
          <span class="cefr-radar-pill-desc">{{ row.fullLabel }}</span>
          <span class="cefr-radar-pill-count">{{ row.formattedCount }}</span>
        </button>
        <button
          type="button"
          class="cefr-radar-jump-btn"
          :aria-label="t('stats.radar.exploreCefr', {cefr: row.id})"
          :title="t('stats.radar.exploreCefr', {cefr: row.id})"
          @click="emit('explore', row.id)"
        >
          <ArrowUpRight class="app-icon" :size="12" :stroke-width="1.85" aria-hidden="true" />
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import {ArrowUpRight} from '@lucide/vue';
import {computed} from 'vue';
import {formatInteger} from '../../composables/format';
import {useI18n} from '../../composables/i18n';
import {computeRadarGeometry} from '../../composables/stats_charts';

export interface CefrRadarItem {
  id: string;
  fullLabel: string;
  count: number;
}

const STANDARD_CEFR = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] as const;

const props = withDefaults(
  defineProps<{
  items: readonly CefrRadarItem[];
  selectedCefr: string | null;
  ariaLabel?: string;
  }>(),
  {ariaLabel: ''},
);

const emit = defineEmits<{
  'update:selectedCefr': [cefr: string | null];
  explore: [cefr: string];
}>();

const {locale, t} = useI18n();

const normalizedAxes = computed(() => {
  const byId = new Map<string, CefrRadarItem>();
  for (const item of props.items) {
    byId.set(item.id.trim().toUpperCase(), item);
  }
  return STANDARD_CEFR.map((lvl) => {
    const found = byId.get(lvl);
    return {
      id: lvl,
      label: lvl,
      fullLabel: found?.fullLabel ?? lvl,
      count: found?.count ?? 0,
    };
  });
});

const radar = computed(() =>
  computeRadarGeometry(normalizedAxes.value, {
    cx: 118,
    cy: 103,
    radius: 66,
    labelOffset: 17,
  }),
);

const activeAxisRows = computed(() =>
  normalizedAxes.value
    .filter((a) => a.count > 0)
    .sort((a, b) => b.count - a.count)
    .map((a) => ({
      ...a,
      formattedCount: formatInteger(a.count, locale.value),
    })),
);

function onToggleCefr(id: string): void {
  emit('update:selectedCefr', props.selectedCefr === id ? null : id);
}

const ariaSummary = computed<string>(() =>
  activeAxisRows.value.length > 0
    ? `${props.ariaLabel}: ${activeAxisRows.value.map((r) => `${r.id} ${r.formattedCount}`).join(', ')}`
    : props.ariaLabel,
);
</script>
