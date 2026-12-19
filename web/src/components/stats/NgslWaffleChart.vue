<template>
  <div class="ngsl-waffle-card">
    <div v-if="waffle.coreTotal <= 0" class="stats-empty-note" role="status">—</div>

    <template v-else>
      <!-- Core vocabulary share of the 770k-word corpus -->
      <div class="ngsl-macro-bar tabular-nums">
        <div class="ngsl-macro-labels">
          <span>{{ coreShareText }}</span>
          <span v-if="unlistedRow" class="ngsl-macro-unlisted">
            {{ unlistedRow.label }} {{ unlistedRow.formattedCount }}
          </span>
        </div>
        <div class="ngsl-macro-track" aria-hidden="true">
          <span class="ngsl-macro-core" :style="{width: `${Math.max(3, coreOfTotalPct)}%`}" />
        </div>
      </div>

      <!-- 10×10 frequency grid and interactive legend -->
      <div class="ngsl-waffle-body" @mouseleave="hoveredTier = null">
        <div
          class="ngsl-waffle-grid"
          role="img"
          :aria-label="ariaSummary"
        >
          <span
            v-for="cell in waffle.cells"
            :key="cell.index"
            class="ngsl-waffle-tile"
            :class="{
              'is-active': hoveredTier === cell.tierId,
              'is-dim': hoveredTier !== null && hoveredTier !== cell.tierId,
            }"
            :data-tone="cell.tone"
          />
        </div>

        <ul class="ngsl-tier-legend">
          <li v-for="tier in tierRows" :key="tier.id">
            <button
              type="button"
              class="ngsl-tier-btn tabular-nums"
              :class="{'is-active': hoveredTier === tier.id}"
              @mouseenter="hoveredTier = tier.id"
              @focus="hoveredTier = tier.id"
              @blur="hoveredTier = null"
              @click="hoveredTier = hoveredTier === tier.id ? null : tier.id"
            >
              <span class="ngsl-tier-swatch" :data-tone="tier.tone" aria-hidden="true" />
              <span class="ngsl-tier-name">{{ tier.label }}</span>
              <span class="ngsl-tier-count">{{ tier.formattedCount }}</span>
              <span class="ngsl-tier-pct">{{ tier.formattedCoreShare }}</span>
            </button>
          </li>
        </ul>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import {computed, ref} from 'vue';
import {formatCompact, formatInteger, formatPercent} from '../../composables/format';
import {useI18n} from '../../composables/i18n';
import {computeWaffleAllocation} from '../../composables/stats_charts';

export interface NgslTierDatum {
  name: string;
  count: number;
}

const TIER_TONES: Readonly<Record<string, string>> = {
  ngsl: 'accent',
  bsl: 'tech',
  tsl: 'brass',
  nawl: 'literary',
};

const FALLBACK_TONES = ['accent', 'tech', 'brass', 'literary'] as const;

const props = withDefaults(
  defineProps<{
  items: readonly NgslTierDatum[];
  ariaLabel?: string;
  }>(),
  {ariaLabel: ''},
);

const {locale, t} = useI18n();
const hoveredTier = ref<string | null>(null);

const fullTotal = computed<number>(() =>
  props.items.reduce((sum, item) => sum + Math.max(0, item.count), 0),
);

const coreInputs = computed(() =>
  [...props.items]
    .filter((item) => item.count > 0 && item.name.trim().toLowerCase() !== 'unlisted')
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .map((item, idx) => {
      const key = item.name.trim().toLowerCase();
      return {
        id: item.name,
        label: item.name.toUpperCase(),
        count: item.count,
        tone: TIER_TONES[key] ?? FALLBACK_TONES[idx % FALLBACK_TONES.length]!,
      };
    }),
);

const waffle = computed(() => computeWaffleAllocation(coreInputs.value, 100));

const coreOfTotalPct = computed<number>(() =>
  fullTotal.value > 0 ? (waffle.value.coreTotal / fullTotal.value) * 100 : 0,
);

const coreShareText = computed<string>(() =>
  t('stats.corpus.waffleCoreShare', {
    core: formatInteger(waffle.value.coreTotal, locale.value),
    pct: fullTotal.value > 0
      ? formatPercent(waffle.value.coreTotal / fullTotal.value, locale.value)
      : '0%',
  }),
);

const unlistedRow = computed(() => {
  const raw = props.items.find((i) => i.name.trim().toLowerCase() === 'unlisted');
  if (!raw || raw.count <= 0) {
    return null;
  }
  return {
    label: t('stats.ngsl.unlisted'),
    formattedCount:
      raw.count >= 100_000
        ? formatCompact(raw.count, locale.value)
        : formatInteger(raw.count, locale.value),
  };
});

const tierRows = computed(() =>
  waffle.value.tiers.map((tier) => ({
    ...tier,
    formattedCount:
      tier.count >= 100_000
        ? formatCompact(tier.count, locale.value)
        : formatInteger(tier.count, locale.value),
    formattedCoreShare: formatPercent(tier.share, locale.value),
  })),
);

const ariaSummary = computed<string>(() =>
  `${props.ariaLabel}: ${tierRows.value.map((r) => `${r.label} ${formatInteger(r.count, locale.value)}`).join(', ')}`,
);
</script>
