<template>
  <div class="cefr-dist-chart">
    <div v-if="columns.length === 0" class="stats-empty-note" role="status">—</div>

    <div
      v-else
      class="cefr-dist-grid"
      :style="{'--cefr-cols': columns.length}"
      role="group"
      :aria-label="ariaLabel"
    >
      <!-- Row 2 Overlay: Monotone Cubic Density Envelope locked 1:1 to the 136px bar-well track -->
      <svg
        v-if="envelope"
        class="cefr-dist-envelope-svg"
        viewBox="0 0 600 136"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="cefr-ridge-grad" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stop-color="var(--accent-primary)" stop-opacity="0.16" />
            <stop offset="50%" stop-color="var(--tech-primary)" stop-opacity="0.16" />
            <stop offset="100%" stop-color="var(--literary-primary)" stop-opacity="0.16" />
          </linearGradient>
          <linearGradient id="cefr-ridge-stroke" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stop-color="var(--accent-primary)" />
            <stop offset="50%" stop-color="var(--tech-primary)" />
            <stop offset="100%" stop-color="var(--literary-primary)" />
          </linearGradient>
        </defs>
        <path class="cefr-dist-ridge-area" :d="envelope.areaPath" fill="url(#cefr-ridge-grad)" />
        <path
          class="cefr-dist-ridge-line"
          :d="envelope.linePath"
          fill="none"
          stroke="url(#cefr-ridge-stroke)"
          stroke-width="2"
          vector-effect="non-scaling-stroke"
        />
      </svg>

      <!-- Interactive Pedagogical Columns (preserves button.segbar-segment[data-tone="cefr-*"]) -->
      <button
        v-for="(col, idx) in columns"
        :key="col.name"
        type="button"
        class="cefr-dist-col segbar-segment tabular-nums"
        :class="{'is-peak': col.isPeak}"
        :style="{gridColumn: idx + 1}"
        :data-tone="col.tone"
        :title="`${col.name}: ${col.formattedCount} (${col.formattedShare})`"
        :aria-label="`${col.name}: ${col.formattedCount} (${col.formattedShare})`"
        @click="emit('select', col.name)"
      >
        <span class="cefr-dist-pct">{{ col.formattedShare }}</span>
        <span class="cefr-dist-well" aria-hidden="true">
          <span
            class="cefr-dist-bar"
            :data-tone="col.tone"
            :style="{height: `${col.heightPct}%`}"
          />
        </span>
        <span class="cefr-dist-meta">
          <span class="meta-badge meta-badge-cefr" :data-cefr="col.upper">{{ col.upper }}</span>
          <span class="cefr-dist-count">{{ col.formattedCompact }}</span>
        </span>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import {formatCompact, formatInteger, formatPercent} from '../../composables/format';
import {useI18n} from '../../composables/i18n';
import {buildMonotoneCubicPath} from '../../composables/stats_charts';

export interface CefrDistDatum {
  name: string;
  count: number;
}

const CEFR_ORDER: Readonly<Record<string, number>> = {
  A1: 0,
  A2: 1,
  B1: 2,
  B2: 3,
  C1: 4,
  C2: 5,
};

const SVG_W = 600;
const SVG_H = 136;

const props = withDefaults(
  defineProps<{
    items: readonly CefrDistDatum[];
    ariaLabel?: string;
  }>(),
  {ariaLabel: ''},
);

const emit = defineEmits<{
  select: [cefr: string];
}>();

const {locale} = useI18n();

const sortedItems = computed(() =>
  [...props.items]
    .filter((item) => item.count > 0)
    .sort((a, b) => {
      const oa = CEFR_ORDER[a.name.toUpperCase()] ?? 99;
      const ob = CEFR_ORDER[b.name.toUpperCase()] ?? 99;
      return oa - ob || a.name.localeCompare(b.name);
    }),
);

const columns = computed(() => {
  const list = sortedItems.value;
  const total = list.reduce((sum, item) => sum + item.count, 0);
  const max = list.reduce((m, item) => (item.count > m ? item.count : m), 0);

  return list.map((item) => {
    const upper = item.name.trim().toUpperCase();
    const lower = upper.toLowerCase();
    const tone = /^([abc][12])$/.test(lower) ? `cefr-${lower}` : 'cefr-b1';
    const ratio = max > 0 ? item.count / max : 0;
    const heightPct = max > 0 ? Math.max(8, Math.round(ratio * 1000) / 10) : 0;
    return {
      name: item.name,
      upper,
      tone,
      count: item.count,
      isPeak: max > 0 && item.count === max,
      heightPct,
      formattedCount: formatInteger(item.count, locale.value),
      formattedCompact:
        item.count >= 10_000
          ? formatCompact(item.count, locale.value)
          : formatInteger(item.count, locale.value),
      formattedShare: total > 0 ? formatPercent(item.count / total, locale.value) : '0%',
    };
  });
});

const envelope = computed<{linePath: string; areaPath: string} | null>(() => {
  const cols = columns.value;
  const n = cols.length;
  if (n < 2) {
    return null;
  }
  // Account for 8px grid gap across ~510px container width for exact bar-center X alignment
  const gapSvg = (8 / 510) * SVG_W;
  const colW = (SVG_W - (n - 1) * gapSvg) / n;

  const pts = cols.map((col, idx) => ({
    x: colW / 2 + idx * (colW + gapSvg),
    y: SVG_H * (1 - col.heightPct / 100),
  }));

  const linePath = buildMonotoneCubicPath(pts);
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  const areaPath = `${linePath} L ${last.x} ${SVG_H} L ${first.x} ${SVG_H} Z`;
  return {linePath, areaPath};
});
</script>
