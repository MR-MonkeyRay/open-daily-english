<template>
  <p v-if="segments.length === 0 && emptyText" class="stats-empty-note" role="status">
    {{ emptyText }}
  </p>
  <div v-else class="segbar" :class="{'segbar-cefr': palette === 'cefr'}">
    <div class="segbar-track" role="group" :aria-label="ariaLabel">
      <component
        :is="interactive ? 'button' : 'span'"
        v-for="seg in segments"
        :key="seg.name"
        :type="interactive ? 'button' : undefined"
        class="segbar-segment"
        :class="{'is-interactive': interactive}"
        :data-tone="seg.tone"
        :style="{width: `${seg.pct}%`}"
        :aria-label="interactive ? seg.ariaLabel : undefined"
        :title="seg.ariaLabel"
        @click="interactive ? emit('select', seg.name) : undefined"
      />
    </div>

    <ul
      class="segbar-legend"
      :class="{'segbar-legend-grid': palette === 'cefr'}"
    >
      <li v-for="seg in segments" :key="seg.name" class="segbar-legend-item">
        <component
          :is="interactive ? 'button' : 'div'"
          :type="interactive ? 'button' : undefined"
          class="segbar-legend-entry"
          :class="{'segbar-legend-btn': interactive}"
          :data-tone="seg.tone"
          @click="interactive ? emit('select', seg.name) : undefined"
        >
          <span class="segbar-legend-top">
            <span class="segbar-swatch" :data-tone="seg.tone" aria-hidden="true" />
            <span class="segbar-legend-label">{{ seg.label }}</span>
            <span class="segbar-legend-pct tabular-nums">{{ seg.formattedPercent }}</span>
          </span>
          <span class="segbar-legend-val tabular-nums">{{ seg.formattedCount }}</span>
        </component>
      </li>
    </ul>
  </div>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import {formatInteger, formatPercent} from '../../composables/format';
import {useI18n} from '../../composables/i18n';

/** Single share slice rendered by `SegmentedBar`. */
export interface SegmentedBarItem {
  /** Canonical identifier emitted on `select`. */
  name: string;
  /** Optional display text; defaults to `name`. */
  label?: string;
  /** Non-negative count determining slice width. */
  count: number;
}

const CEFR_TONES: Readonly<Record<string, string>> = {
  A1: 'cefr-a1',
  A2: 'cefr-a2',
  B1: 'cefr-b1',
  B2: 'cefr-b2',
  C1: 'cefr-c1',
  C2: 'cefr-c2',
};

const CATEGORICAL_TONE_COUNT = 6;

const props = withDefaults(
  defineProps<{
    items: readonly SegmentedBarItem[];
    /** `'cefr'` maps A1–C2 onto solid `--chart-cefr-*`; `'categorical'` uses restrained tones. */
    palette?: 'cefr' | 'categorical';
    /** Renders segments and legend entries as clickable buttons emitting `select(name)`. */
    interactive?: boolean;
    /** Accessible label for the bar group. */
    ariaLabel?: string;
    /** Message rendered when there are no positive items. */
    emptyText?: string;
  }>(),
  {
    palette: 'cefr',
    interactive: true,
    ariaLabel: undefined,
    emptyText: '',
  },
);

const emit = defineEmits<{
  select: [name: string];
}>();

const {locale} = useI18n();

function resolveTone(name: string, index: number): string {
  if (props.palette === 'cefr') {
    const key = name.trim().toUpperCase();
    return CEFR_TONES[key] ?? 'neutral';
  }
  return `cat-${index % CATEGORICAL_TONE_COUNT}`;
}

const segments = computed(() => {
  const positive = props.items.filter(
    (item) => Number.isFinite(item.count) && item.count > 0,
  );
  const total = positive.reduce((sum, item) => sum + item.count, 0);
  if (total <= 0) {
    return [];
  }

  return positive.map((item, idx) => {
    const ratio = item.count / total;
    const pct = Number((ratio * 100).toFixed(2));
    const label = item.label ?? item.name;
    const formattedCount = formatInteger(item.count, locale.value);
    const formattedPercent = formatPercent(ratio, locale.value);
    return {
      name: item.name,
      label,
      count: item.count,
      ratio,
      pct,
      tone: resolveTone(item.name, idx),
      formattedCount,
      formattedPercent,
      ariaLabel: `${label}: ${formattedCount} (${formattedPercent})`,
    };
  });
});
</script>
