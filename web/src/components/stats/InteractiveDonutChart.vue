<template>
  <div class="stats-donut-card">
    <div v-if="positiveItems.length === 0" class="stats-empty-note" role="status">
      {{ emptyText }}
    </div>

    <template v-else>
      <div v-if="!hideToolbar" class="stats-donut-bar is-minimal">
        <button
          type="button"
          class="icon-btn stats-table-toggle"
          :class="{'is-active': showTable}"
          :aria-pressed="showTable"
          :aria-label="t('stats.chart.tableToggle')"
          :title="t('stats.chart.tableToggle')"
          @click="showTable = !showTable"
        >
          <component
            :is="showTable ? ChartPie : Table2"
            class="app-icon"
            :size="13"
            :stroke-width="1.85"
            aria-hidden="true"
          />
        </button>
      </div>

      <div v-if="!showTable" class="stats-donut-layout" @mouseleave="clearHover">
        <!-- Crack-Free SVG Annular Ring + Dynamic Center Readout -->
        <div class="stats-donut-ring-wrap" role="img" :aria-label="ariaSummary">
          <svg
            class="stats-donut-svg"
            viewBox="0 0 180 180"
            aria-hidden="true"
          >
            <circle
              class="stats-donut-track"
              cx="90"
              cy="90"
              r="66"
              fill="none"
              stroke-width="24"
            />
            <template v-for="slice in donut.slices" :key="slice.id">
              <circle
                v-if="slice.isFullCircle"
                class="stats-donut-arc"
                :class="{'is-active': isSliceActive(slice), 'is-dim': hasFocus && !isSliceActive(slice)}"
                :data-tone="slice.tone"
                cx="90"
                cy="90"
                r="66"
                fill="none"
                stroke-width="24"
                @mouseenter="hoverSlice(slice.id)"
                @click="togglePin(slice.id)"
              />
              <path
                v-else
                class="stats-donut-path"
                :class="{'is-active': isSliceActive(slice), 'is-dim': hasFocus && !isSliceActive(slice)}"
                :data-tone="slice.tone"
                :d="slice.pathD"
                @mouseenter="hoverSlice(slice.id)"
                @click="togglePin(slice.id)"
              />
            </template>
          </svg>

          <div class="stats-donut-center tabular-nums">
            <span class="stats-donut-center-label">{{ centerReadout.label }}</span>
            <strong class="stats-donut-center-value">{{ centerReadout.value }}</strong>
            <span class="stats-donut-center-sub" :data-tone="centerReadout.tone">
              {{ centerReadout.sub }}
            </span>
          </div>
        </div>

        <!-- 2-Column Protocol / Category Chips -->
        <ul class="stats-donut-chips" :class="{'is-compact': positiveItems.length > 5}">
          <li v-for="chip in chipRows" :key="chip.id">
            <button
              type="button"
              class="stats-donut-chip tabular-nums"
              :class="{
                'is-active': activeTargetId === chip.id || (activeTargetId === '__other__' && chip.inOther),
                'is-pinned': pinnedId === chip.id,
              }"
              :title="`${chip.label}: ${chip.formattedCount} (${chip.formattedShare})`"
              @mouseenter="hoveredId = chip.id"
              @focus="hoveredId = chip.id"
              @blur="clearHover"
              @click="togglePin(chip.id)"
            >
              <span class="stats-donut-chip-dot" :data-tone="chip.tone" aria-hidden="true" />
              <span class="stats-donut-chip-name" :class="{'is-mono': monoLabels}">
                {{ chip.label }}
              </span>
              <span class="stats-donut-chip-pct">{{ chip.formattedShare }}</span>
            </button>
          </li>
        </ul>
      </div>

      <div
        v-else
        class="table-wrap table-wrap-nested stats-chart-table-wrap"
        tabindex="0"
        role="region"
        :aria-label="ariaLabel"
      >
        <table class="doc-table stats-data-table">
          <thead>
            <tr>
              <th scope="col">{{ t('stats.donut.colItem') }}</th>
              <th scope="col" class="stats-data-num">{{ t('stats.chart.colRequests') }}</th>
              <th scope="col" class="stats-data-num">{{ t('stats.donut.colShare') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="chip in chipRows" :key="chip.id">
              <td>{{ chip.label }}</td>
              <td class="stats-data-num tabular-nums">{{ chip.formattedCount }}</td>
              <td class="stats-data-num tabular-nums">{{ chip.formattedShare }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import {ChartPie, Table2} from '@lucide/vue';
import {computed, ref} from 'vue';
import {formatCompact, formatInteger, formatPercent} from '../../composables/format';
import {useI18n} from '../../composables/i18n';
import {
  computeDonutSlices,
  type DonutArcSlice,
  type DonutInputItem,
} from '../../composables/stats_charts';

export interface DonutChartDatum {
  id: string;
  label: string;
  count: number;
  hint?: string;
}

const TONE_SEQUENCE = ['accent', 'tech', 'brass', 'literary', 'slate'] as const;

const props = withDefaults(
  defineProps<{
    items: readonly DonutChartDatum[];
    ariaLabel?: string;
    emptyText?: string;
    maxSlices?: number;
    monoLabels?: boolean;
    unitLabel?: string;
    hideToolbar?: boolean;
  }>(),
  {
    ariaLabel: '',
    emptyText: '—',
    maxSlices: 5,
    monoLabels: false,
    unitLabel: '',
    hideToolbar: false,
  },
);

const {locale, t} = useI18n();
const showTable = ref<boolean>(false);
const hoveredId = ref<string | null>(null);
const pinnedId = ref<string | null>(null);

defineExpose({
  showTable,
  toggleTable: () => {
    showTable.value = !showTable.value;
  },
});

function formatHonestShare(ratio: number): string {
  if (ratio <= 0) {
    return '0%';
  }
  if (ratio < 0.001) {
    return '<0.1%';
  }
  return formatPercent(ratio, locale.value);
}

const positiveItems = computed<DonutInputItem[]>(() => {
  const sorted = [...props.items]
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  return sorted.map((item, idx) => ({
    id: item.id,
    label: item.label,
    count: item.count,
    hint: item.hint,
    tone:
      idx < props.maxSlices - 1 || sorted.length <= props.maxSlices
        ? TONE_SEQUENCE[idx % TONE_SEQUENCE.length]!
        : 'slate',
  }));
});

const tailCount = computed<number>(() =>
  Math.max(0, positiveItems.value.length - (props.maxSlices - 1)),
);

const donut = computed(() =>
  computeDonutSlices(positiveItems.value, {
    maxSlices: props.maxSlices,
    otherLabel: t('stats.donut.otherLabel', {n: tailCount.value}),
  }),
);

const otherMemberSet = computed<ReadonlySet<string>>(() => {
  const other = donut.value.slices.find((s) => s.isOther);
  return new Set(other?.memberIds ?? []);
});

const chipRows = computed(() => {
  const total = donut.value.total;
  return positiveItems.value.map((item) => ({
    ...item,
    inOther: otherMemberSet.value.has(item.id),
    formattedCount: formatInteger(item.count, locale.value),
    formattedShare: total > 0 ? formatHonestShare(item.count / total) : '0%',
  }));
});

const activeTargetId = computed<string | null>(() => hoveredId.value ?? pinnedId.value);
const hasFocus = computed<boolean>(() => activeTargetId.value !== null);

function isSliceActive(slice: DonutArcSlice): boolean {
  const target = activeTargetId.value;
  if (!target) {
    return false;
  }
  if (slice.id === target) {
    return true;
  }
  return slice.isOther && slice.memberIds.includes(target);
}

function hoverSlice(id: string): void {
  hoveredId.value = id;
}

function clearHover(): void {
  hoveredId.value = null;
}

function togglePin(id: string): void {
  pinnedId.value = pinnedId.value === id ? null : id;
}

const centerReadout = computed<{
  label: string;
  value: string;
  sub: string;
  tone: string;
}>(() => {
  const total = donut.value.total;
  const target = activeTargetId.value;

  if (target === '__other__') {
    const otherSlice = donut.value.slices.find((s) => s.isOther);
    if (otherSlice) {
      return {
        label: otherSlice.label,
        value: formatCompact(otherSlice.count, locale.value),
        sub: formatHonestShare(otherSlice.share),
        tone: 'slate',
      };
    }
  }

  if (target) {
    const item = positiveItems.value.find((i) => i.id === target);
    if (item && total > 0) {
      return {
        label: item.label,
        value:
          item.count >= 100_000
            ? formatCompact(item.count, locale.value)
            : formatInteger(item.count, locale.value),
        sub: formatHonestShare(item.count / total),
        tone: item.tone,
      };
    }
  }

  const lead = positiveItems.value[0];
  return {
    label: t('stats.donut.totalLabel'),
    value:
      total >= 100_000
        ? formatCompact(total, locale.value)
        : formatInteger(total, locale.value),
    sub: lead && total > 0
      ? `${lead.label} ${formatHonestShare(lead.count / total)}`
      : props.unitLabel,
    tone: 'accent',
  };
});

const ariaSummary = computed<string>(() => {
  const lead = chipRows.value[0];
  if (!lead) {
    return props.ariaLabel;
  }
  return `${props.ariaLabel}: ${formatInteger(donut.value.total, locale.value)} (${lead.label} ${lead.formattedShare})`;
});
</script>
