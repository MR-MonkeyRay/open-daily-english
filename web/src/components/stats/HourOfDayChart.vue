<template>
  <div class="stats-chart stats-hour-chart">
    <div class="stats-chart-toolbar">
      <span class="stats-chart-toolbar-note tabular-nums">
        <template v-if="matrix.total > 0 && matrix.peakHour >= 0">
          <span class="stats-chart-swatch stats-chart-swatch-dot" aria-hidden="true" />
          <span>{{ peakSummaryText }}</span>
        </template>
        <template v-else>
          {{ t('stats.chart.hourSubtitle') }}
        </template>
      </span>

      <div class="stats-mode-seg" role="group" :aria-label="t('stats.chart.hourTitle')">
        <button
          type="button"
          class="stats-mode-btn"
          :class="{'is-active': viewMode === 'matrix'}"
          :aria-pressed="viewMode === 'matrix'"
          :aria-label="t('stats.chart.modeMatrix')"
          :title="t('stats.chart.modeMatrix')"
          @click="setMode('matrix')"
        >
          <LayoutGrid class="app-icon" :size="13" :stroke-width="1.85" aria-hidden="true" />
          <span class="stats-mode-btn-text">{{ t('stats.chart.modeMatrix') }}</span>
        </button>
        <button
          type="button"
          class="stats-mode-btn"
          :class="{'is-active': viewMode === 'bars'}"
          :aria-pressed="viewMode === 'bars'"
          :aria-label="t('stats.chart.modeBars')"
          :title="t('stats.chart.modeBars')"
          @click="setMode('bars')"
        >
          <AppIcon name="chart-column" :size="13" />
          <span class="stats-mode-btn-text">{{ t('stats.chart.modeBars') }}</span>
        </button>
        <button
          type="button"
          class="stats-mode-btn stats-table-toggle"
          :class="{'is-active': showTable}"
          :aria-pressed="showTable"
          :aria-label="showTable ? t('stats.chart.chartToggle') : t('stats.chart.tableToggle')"
          :title="showTable ? t('stats.chart.chartToggle') : t('stats.chart.tableToggle')"
          @click="toggleTable"
        >
          <Table2 class="app-icon" :size="13" :stroke-width="1.85" aria-hidden="true" />
        </button>
      </div>
    </div>

    <div class="stats-chart-stage stats-chart-stage-hour">
      <!-- Mode 1: 4×6 Circadian Quadrant Heatmap Matrix -->
      <div
        v-if="viewMode === 'matrix'"
        class="circadian-matrix-stage"
        role="group"
        :aria-label="ariaSummary"
      >
        <div class="circadian-grid" @mouseleave="hoveredHour = null">
          <div
            v-for="quad in matrix.quadrants"
            :key="quad.id"
            class="circadian-row"
          >
            <span class="circadian-quad-label tabular-nums">
              {{ t(QUADRANT_KEYS[quad.id]) }}
            </span>

            <div class="circadian-cells">
              <button
                v-for="cell in quad.cells"
                :key="cell.hour"
                type="button"
                class="circadian-cell tabular-nums"
                :class="{
                  'is-peak': cell.isPeak,
                  'is-in-progress': cell.isInProgress,
                  'is-focused': inspectedCell?.hour === cell.hour,
                }"
                :data-heat="cell.heatLevel"
                :aria-label="`${cell.rangeLabel}: ${formatInteger(cell.count, locale)}`"
                @mouseenter="hoveredHour = cell.hour"
                @focus="hoveredHour = cell.hour"
                @click="hoveredHour = cell.hour"
              >
                <span class="circadian-cell-hour">{{ String(cell.hour).padStart(2, '0') }}</span>
                <span v-if="cell.isPeak" class="circadian-peak-beacon" aria-hidden="true" />
              </button>
            </div>

            <span class="circadian-quad-share tabular-nums">
              {{ formatPercent(quad.shareOfDay, locale) }}
            </span>
          </div>
        </div>

        <div class="circadian-footer tabular-nums">
          <div v-if="inspectedCell" class="circadian-readout">
            <span class="circadian-readout-time">{{ inspectedCell.rangeLabel }}</span>
            <strong class="circadian-readout-count">
              {{ formatInteger(inspectedCell.count, locale) }}
            </strong>
            <span v-if="matrix.total > 0" class="circadian-readout-meta">
              {{ t('stats.chart.ofDay', {pct: formatPercent(inspectedCell.shareOfDay, locale)}) }}
              ·
              {{ t('stats.chart.vsMean', {ratio: inspectedCell.vsMeanRatio.toFixed(2)}) }}
            </span>
            <span v-if="inspectedCell.isInProgress" class="stats-progress-tag">
              {{ t('stats.chart.inProgressBadge') }}
            </span>
          </div>

          <div class="circadian-legend" aria-hidden="true">
            <span>{{ t('stats.chart.heatLow') }}</span>
            <span
              v-for="lvl in [0, 1, 2, 3, 4]"
              :key="lvl"
              class="circadian-legend-chip"
              :data-heat="lvl"
            />
            <span>{{ t('stats.chart.heatHigh') }}</span>
          </div>
        </div>
      </div>

      <!-- Mode 2: 24-Hour Vertical Rhythm Columns (Chart.js Bar) -->
      <div
        v-else-if="viewMode === 'bars'"
        class="stats-chart-canvas-wrap stats-chart-canvas-wrap-bar"
        role="img"
        :aria-label="ariaSummary"
      >
        <Bar :data="chartData" :options="chartOptions" :plugins="chartPlugins" />
      </div>

      <!-- Mode 3: Accessible Semantic Data Table -->
      <div
        v-else
        class="table-wrap table-wrap-nested stats-chart-table-wrap"
        tabindex="0"
        role="region"
        :aria-label="t('stats.chart.tableToggle')"
      >
        <table class="doc-table stats-data-table">
          <thead>
            <tr>
              <th scope="col">{{ t('stats.chart.colHour') }}</th>
              <th scope="col" class="stats-data-num">{{ t('stats.chart.colRequests') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in tableRows" :key="row.hour">
              <td class="tabular-nums">
                <span>{{ row.label }}</span>
                <span v-if="row.isPeak" class="stats-peak-tag">
                  {{ t('stats.chart.peakBadge') }}
                </span>
                <span v-if="row.isInProgress" class="stats-progress-tag">
                  {{ t('stats.chart.inProgressBadge') }}
                </span>
              </td>
              <td class="stats-data-num tabular-nums">{{ row.formattedCount }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import {LayoutGrid, Table2} from '@lucide/vue';
import {
  BarController,
  BarElement,
  CategoryScale,
  Chart as ChartJS,
  LinearScale,
  Tooltip,
  type ChartData,
  type ChartOptions,
  type Plugin,
} from 'chart.js';
import {computed, ref} from 'vue';
import {Bar} from 'vue-chartjs';
import {useChartTheme} from '../../composables/chart_theme';
import {
  formatCompact,
  formatHourLabel,
  formatInteger,
  formatPercent,
} from '../../composables/format';
import {useI18n, type MessageKey} from '../../composables/i18n';
import {
  computeCircadianMatrix,
  type CircadianHourCell,
  type CircadianQuadrantRow,
} from '../../composables/stats_charts';
import AppIcon from '../AppIcon.vue';

ChartJS.register(
  CategoryScale,
  LinearScale,
  BarController,
  BarElement,
  Tooltip,
);

const HOURS_PER_DAY = 24;
const HOUR_LABELS: readonly string[] = Array.from(
  {length: HOURS_PER_DAY},
  (_, h) => formatHourLabel(h),
);

const QUADRANT_KEYS: Record<CircadianQuadrantRow['id'], MessageKey> = {
  night: 'stats.chart.quadrantNight',
  morning: 'stats.chart.quadrantMorning',
  afternoon: 'stats.chart.quadrantAfternoon',
  evening: 'stats.chart.quadrantEvening',
};

type HourViewMode = 'matrix' | 'bars' | 'table';

const props = withDefaults(
  defineProps<{
    /** 24 integer request counts indexed by local hour `0..23`. */
    hours: readonly number[];
    /** Optional local hour index `0..23` currently in progress (for `today` / `24h`). */
    inProgressHour?: number | null;
    /** Initial visualization mode (`'matrix'` 4×6 circadian heatmap by default). */
    initialMode?: 'matrix' | 'bars';
  }>(),
  {
    inProgressHour: null,
    initialMode: 'matrix',
  },
);

const {locale, t} = useI18n();
const {tokens, reducedMotion, animation} = useChartTheme();
const viewMode = ref<HourViewMode>(props.initialMode);
const lastVisualMode = ref<'matrix' | 'bars'>(props.initialMode);
const hoveredHour = ref<number | null>(null);

const showTable = computed<boolean>(() => viewMode.value === 'table');

function setMode(next: 'matrix' | 'bars'): void {
  lastVisualMode.value = next;
  viewMode.value = next;
}

function toggleTable(): void {
  if (viewMode.value === 'table') {
    viewMode.value = lastVisualMode.value;
  } else {
    viewMode.value = 'table';
  }
}

const activeInProgressHour = computed<number | null>(() => {
  const h = props.inProgressHour;
  return typeof h === 'number' && Number.isInteger(h) && h >= 0 && h < HOURS_PER_DAY
    ? h
    : null;
});

const matrix = computed(() =>
  computeCircadianMatrix(props.hours, activeInProgressHour.value),
);

const allCells = computed<CircadianHourCell[]>(() =>
  matrix.value.quadrants.flatMap((q) => q.cells),
);

const inspectedCell = computed<CircadianHourCell | null>(() => {
  const cells = allCells.value;
  if (cells.length === 0) {
    return null;
  }
  if (hoveredHour.value !== null && cells[hoveredHour.value]) {
    return cells[hoveredHour.value]!;
  }
  if (matrix.value.peakHour >= 0 && cells[matrix.value.peakHour]) {
    return cells[matrix.value.peakHour]!;
  }
  if (activeInProgressHour.value !== null && cells[activeInProgressHour.value]) {
    return cells[activeInProgressHour.value]!;
  }
  return cells[0]!;
});

const peakSummaryText = computed<string>(() => {
  const m = matrix.value;
  if (m.total <= 0 || m.peakHour < 0) {
    return '';
  }
  return t('stats.chart.hourPeakSummary', {
    hour: formatHourLabel(m.peakHour),
    count: formatInteger(m.peakValue, locale.value),
  });
});

const ariaSummary = computed<string>(() => {
  const m = matrix.value;
  if (m.total <= 0 || m.peakHour < 0) {
    return t('stats.chart.hourAriaEmpty');
  }
  return t('stats.chart.hourAria', {
    total: formatInteger(m.total, locale.value),
    peakHour: formatHourLabel(m.peakHour),
    peak: formatInteger(m.peakValue, locale.value),
  });
});

const tableRows = computed(() => {
  const peakValue = matrix.value.peakValue;
  const inProg = activeInProgressHour.value;
  return allCells.value.map((cell) => ({
    hour: cell.hour,
    label: HOUR_LABELS[cell.hour]!,
    count: cell.count,
    isPeak: peakValue > 0 && cell.count === peakValue,
    isInProgress: inProg !== null && cell.hour === inProg,
    formattedCount: formatInteger(cell.count, locale.value),
  }));
});

const peakHourDotPlugin: Plugin<'bar'> = {
  id: 'peakHourDot',
  afterDatasetsDraw(chart) {
    const peakVal = matrix.value.peakValue;
    if (peakVal <= 0) {
      return;
    }
    const meta = chart.getDatasetMeta(0);
    if (!meta || meta.hidden) {
      return;
    }
    const {ctx} = chart;
    const theme = tokens.value;
    ctx.save();
    ctx.fillStyle = theme.accentPrimary;
    for (let i = 0; i < allCells.value.length; i += 1) {
      if (allCells.value[i]!.count !== peakVal) {
        continue;
      }
      const bar = meta.data[i] as unknown as Partial<{x: number; y: number}> | undefined;
      if (!bar || typeof bar.x !== 'number' || typeof bar.y !== 'number') {
        continue;
      }
      const dotY = Math.max(4, bar.y - 5);
      ctx.beginPath();
      ctx.arc(bar.x, dotY, 2.25, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  },
};

const inProgressHourBarPlugin: Plugin<'bar'> = {
  id: 'inProgressHourBar',
  afterDatasetsDraw(chart) {
    const inProg = activeInProgressHour.value;
    if (inProg === null) {
      return;
    }
    const meta = chart.getDatasetMeta(0);
    const bar = meta?.data?.[inProg] as unknown as
      | Partial<{x: number; y: number; base: number; width: number}>
      | undefined;
    if (
      !bar ||
      typeof bar.x !== 'number' ||
      typeof bar.y !== 'number' ||
      typeof bar.base !== 'number' ||
      typeof bar.width !== 'number'
    ) {
      return;
    }
    const {ctx} = chart;
    const theme = tokens.value;
    const w = Math.max(4, bar.width - 1);
    const top = Math.min(bar.y, bar.base - 3);
    const h = Math.max(3, bar.base - top);
    ctx.save();
    ctx.strokeStyle = theme.accentPrimary;
    ctx.lineWidth = 1.25;
    ctx.setLineDash([3, 3]);
    ctx.strokeRect(bar.x - w / 2, top, w, h);
    ctx.restore();
  },
};

const chartPlugins: Plugin<'bar'>[] = [peakHourDotPlugin, inProgressHourBarPlugin];

const chartData = computed<ChartData<'bar', number[], string>>(() => {
  const theme = tokens.value;
  const peakValue = matrix.value.peakValue;
  const inProg = activeInProgressHour.value;
  const baseFill = theme.chartBarBase;
  const peakFill = theme.accentPrimary;
  const inProgressFill = theme.chartBarInProgress;

  const colors = allCells.value.map((cell, hour) => {
    if (inProg !== null && hour === inProg) {
      return inProgressFill;
    }
    if (peakValue > 0 && cell.count === peakValue) {
      return peakFill;
    }
    return baseFill;
  });

  return {
    labels: [...HOUR_LABELS],
    datasets: [
      {
        label: t('stats.chart.requestsLabel'),
        data: allCells.value.map((c) => c.count),
        backgroundColor: colors,
        hoverBackgroundColor: peakFill,
        borderRadius: 3,
        borderSkipped: 'bottom',
        barPercentage: 0.76,
        categoryPercentage: 0.86,
      },
    ],
  };
});

const chartOptions = computed<ChartOptions<'bar'>>(() => {
  const theme = tokens.value;
  const loc = locale.value;
  const inProg = activeInProgressHour.value;

  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: animation.value,
    transitions: reducedMotion.value
      ? {
          active: {animation: {duration: 0}},
          resize: {animation: {duration: 0}},
        }
      : undefined,
    layout: {
      padding: {
        top: 10,
      },
    },
    plugins: {
      legend: {
        display: false,
      },
      tooltip: {
        backgroundColor: theme.isDark ? '#1f2624' : theme.bgSurface,
        titleColor: theme.inkPrimary,
        bodyColor: theme.inkSecondary,
        borderColor: theme.borderStrong,
        borderWidth: 1,
        padding: {top: 7, right: 10, bottom: 7, left: 10},
        cornerRadius: 8,
        displayColors: false,
        titleFont: {
          family: theme.fontMono,
          size: 11.5,
          weight: 600,
        },
        bodyFont: {
          family: theme.fontMono,
          size: 12,
        },
        callbacks: {
          title: (items) => {
            const idx = items[0]?.dataIndex;
            const base = idx !== undefined ? HOUR_LABELS[idx] ?? '' : '';
            if (idx !== undefined && inProg !== null && idx === inProg) {
              return t('stats.chart.inProgressLabel', {label: base});
            }
            return base;
          },
          label: (item) =>
            `${t('stats.chart.requestsLabel')}: ${formatInteger(item.parsed.y ?? 0, loc)}`,
        },
      },
    },
    scales: {
      x: {
        grid: {
          display: false,
        },
        border: {
          color: theme.borderHairline,
        },
        ticks: {
          color: theme.inkSecondary,
          maxRotation: 0,
          autoSkip: false,
          font: {
            family: theme.fontMono,
            size: 10.5,
          },
          callback: (value) => {
            const idx = typeof value === 'number' ? value : Number(value);
            if (!Number.isInteger(idx) || idx < 0 || idx >= HOURS_PER_DAY) {
              return null;
            }
            return idx % 6 === 0 ? HOUR_LABELS[idx]! : '';
          },
        },
      },
      y: {
        beginAtZero: true,
        grid: {
          color: theme.chartGrid,
        },
        border: {
          display: false,
        },
        ticks: {
          color: theme.inkSecondary,
          precision: 0,
          maxTicksLimit: 4,
          font: {
            family: theme.fontMono,
            size: 10.5,
          },
          callback: (value) => formatCompact(Number(value), loc),
        },
      },
    },
  };
});
</script>
