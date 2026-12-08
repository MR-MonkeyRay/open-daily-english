<template>
  <div class="pos-rose-card">
    <div v-if="rose.petals.length === 0" class="stats-empty-note" role="status">—</div>

    <div v-else class="pos-rose-body" @mouseleave="hoveredId = null">
      <!-- Left: Pure SVG Nightingale Polar Rose + Center Serif Stamp -->
      <div class="pos-rose-stage" role="img" :aria-label="ariaSummary">
        <svg class="pos-rose-svg" viewBox="0 0 168 168" aria-hidden="true">
          <circle
            v-for="r in rose.rings"
            :key="r"
            class="pos-rose-ring"
            cx="84"
            cy="84"
            :r="r"
            fill="none"
          />
          <path
            v-for="petal in rose.petals"
            :key="petal.id"
            class="pos-rose-petal"
            :class="{
              'is-active': activePetal?.id === petal.id,
              'is-dim': hoveredId !== null && activePetal?.id !== petal.id,
            }"
            :data-tone="petal.tone"
            :d="petal.pathD"
            @mouseenter="hoveredId = petal.id"
            @click="togglePin(petal.id)"
          />
          <circle class="pos-rose-core" cx="84" cy="84" r="26.5" />
        </svg>

        <div v-if="activePetal" class="pos-rose-center tabular-nums">
          <em class="pos-rose-center-abbr">{{ activePetal.label }}</em>
          <span class="pos-rose-center-pct">{{ formatHonestPct(activePetal.share) }}</span>
        </div>
      </div>

      <!-- Right: Deterministic Zero-Overlap POS Stamp Ledger -->
      <ul class="pos-rose-ledger" :aria-label="ariaLabel">
        <li v-for="petal in rose.petals" :key="`row-${petal.id}`">
          <button
            type="button"
            class="pos-rose-row pos-treemap-cell tabular-nums"
            :class="{
              'is-active': activePetal?.id === petal.id,
              'is-pinned': pinnedId === petal.id,
            }"
            :data-tone="petal.tone"
            :title="`${petal.label} ${petal.fullName}: ${formatInteger(petal.count, locale)} (${formatHonestPct(petal.share)})`"
            @mouseenter="hoveredId = petal.id"
            @focus="hoveredId = petal.id"
            @blur="hoveredId = null"
            @click="togglePin(petal.id)"
          >
            <span class="pos-rose-swatch" :data-tone="petal.tone" aria-hidden="true" />
            <span class="pos-rose-label">
              <em class="pos-rose-abbr">{{ petal.label }}</em>
              <span class="pos-rose-name">{{ petal.fullName }}</span>
            </span>
            <span class="pos-rose-pct">{{ formatHonestPct(petal.share) }}</span>
          </button>
        </li>
      </ul>
    </div>
  </div>
</template>

<script setup lang="ts">
import {computed, ref} from 'vue';
import {formatInteger, formatPercent} from '../../composables/format';
import {useI18n, type MessageKey} from '../../composables/i18n';
import {computePolarRose, type PolarRosePetal} from '../../composables/stats_charts';

export interface PosDatum {
  name: string;
  count: number;
}

const POS_NAME_KEYS: Readonly<Record<string, MessageKey>> = {
  n: 'stats.pos.n',
  v: 'stats.pos.v',
  adj: 'stats.pos.adj',
  adv: 'stats.pos.adv',
  phrase: 'stats.pos.phrase',
  prep: 'stats.pos.prep',
  conj: 'stats.pos.conj',
  pron: 'stats.pos.pron',
  interj: 'stats.pos.interj',
};

const TONES = ['accent', 'tech', 'brass', 'literary', 'slate', 'accent'] as const;

const props = withDefaults(
  defineProps<{
    items: readonly PosDatum[];
    ariaLabel?: string;
  }>(),
  {ariaLabel: ''},
);

const {locale, t} = useI18n();
const hoveredId = ref<string | null>(null);
const pinnedId = ref<string | null>(null);

function formatHonestPct(ratio: number): string {
  if (ratio <= 0) return '0%';
  if (ratio < 0.001) return '<0.1%';
  return formatPercent(ratio, locale.value);
}

const rose = computed(() => {
  const sorted = [...props.items]
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  return computePolarRose(
    sorted.map((item, idx) => {
      const clean = item.name.trim().toLowerCase();
      const key = POS_NAME_KEYS[clean];
      return {
        id: item.name,
        label: clean === 'phrase' ? 'phr.' : `${clean}.`,
        fullName: key ? t(key) : item.name,
        count: item.count,
        tone: TONES[idx % TONES.length]!,
      };
    }),
    {
      maxPetals: 6,
      otherLabel: 'etc.',
      otherFullName: t('stats.pos.other'),
      cx: 84,
      cy: 84,
      rInner: 28,
      rMax: 77,
    },
  );
});

const activePetal = computed<PolarRosePetal | null>(() => {
  const list = rose.value.petals;
  if (list.length === 0) {
    return null;
  }
  const target = hoveredId.value ?? pinnedId.value;
  if (target) {
    const hit = list.find((p) => p.id === target);
    if (hit) {
      return hit;
    }
  }
  return list[0]!;
});

function togglePin(id: string): void {
  pinnedId.value = pinnedId.value === id ? null : id;
}

const ariaSummary = computed<string>(() =>
  rose.value.petals
    .map((p) => `${p.fullName} ${formatHonestPct(p.share)}`)
    .join(', '),
);
</script>
