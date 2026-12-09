<template>
  <div class="stats-chart stats-trend-chart">
    <div v-if="series.length > 0" class="stats-chart-toolbar">
      <dl v-if="hasData" class="stats-chart-kpis tabular-nums">
        <div class="stats-chart-kpi-item">
          <dt>
            <span class="stats-chart-swatch stats-chart-swatch-line" aria-hidden="true" />
            <span>{{ t('stats.chart.totalShort') }}</span>
          </dt>
          <dd>{{ formattedTotal }}</dd>
        </div>
        <div class="stats-chart-kpi-item">
          <dt>
            <span class="stats-chart-swatch stats-chart-swatch-dashed" aria-hidden="true" />
            <span>{{ t('stats.chart.averageLabel') }}</span>
          </dt>
          <dd>{{ formattedAverage }}</dd>
        </div>
        <div class="stats-chart-kpi-item">
          <dt>
            <span class="stats-chart-swatch stats-chart-swatch-dot" aria-hidden="true" />
            <span>{{ t('stats.chart.peakBadge') }}</span>
          </dt>
          <dd>
            <span>{{ formattedPeak }}</span>
            <span class="stats-chart-kpi-meta">{{ statsSummary.peakLabel }}</span>
          </dd>
        </div>
      </dl>
      <span v-else class="stats-chart-toolbar-note">{{ t('stats.emptyUsage') }}</span>

      <div class="stats-chart-controls">
        <button
          v-if="canShowMovingAvg && viewMode === 'area'"
          type="button"
          class="stats-ma-toggle"
          :class="{'is-active': showMovingAvg}"
          :aria-pressed="showMovingAvg"
          :title="t('stats.chart.movingAvg')"
          @click="showMovingAvg = !showMovingAvg"
        >
          <span class="stats-chart-swatch stats-chart-swatch-ma" aria-hidden="true" />
          <span>{{ t('stats.chart.movingAvgShort') }}</span>
        </button>

        <div class="stats-mode-seg" role="group" :aria-label="t('stats.chart.trendTitle')">
          <button
            type="button"
            class="stats-mode-btn"
            :class="{'is-active': viewMode === 'area'}"
            :aria-pressed="viewMode === 'area'"
            :aria-label="t('stats.chart.modeArea')"
            :title="t('stats.chart.modeArea')"
            @click="setMode('area')"
          >
            <ChartArea class="app-icon" :size="13" :stroke-width="1.85" aria-hidden="true" />
            <span class="stats-mode-btn-text">{{ t('stats.chart.modeArea') }}</span>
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
    </div>

    <div class="stats-chart-stage stats-chart-stage-trend">
      <div
        v-if="!showTable"
        class="stats-chart-canvas-wrap stats-chart-canvas-wrap-trend"
        role="img"
        :aria-label="ariaSummary"
      >
        <template v-if="series.length > 0">
          <Line
            v-if="viewMode === 'area'"
            :data="chartData"
            :options="chartOptions"
            :plugins="chartPlugins"
          />
          <Bar
            v-else
            :data="barChartData"
            :options="barChartOptions"
            :plugins="barChartPlugins"
          />
        </template>
        <p v-else class="stats-empty-note stats-chart-empty" role="status">
          {{ t('stats.emptyUsage') }}
        </p>
      </div>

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
              <th scope="col">{{ t('stats.chart.colTime') }}</th>
              <th scope="col" class="stats-data-num">{{ t('stats.chart.colRequests') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in tableRows" :key="row.key">
              <td class="tabular-nums">
                <span>{{ row.label }}</span>
                <span v-if="row.isPeak" class="stats-peak-tag">
                  {{ t('stats.chart.peakBadge') }}
                </span>
                <span v-if="row.isInProgress" class="stats-progress-tag">
                  {{ t('stats.chart.inProgressBadge') }}
                </span>
              </td>
              <td
                class="stats-data-num tabular-nums"
                :class="{'stats-data-null': row.count === null}"
              >
                {{ row.formattedCount }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import {ChartArea, Table2} from '@lucide/vue';
import {
  BarController,
  BarElement,
  CategoryScale,
  Chart as ChartJS,
  Filler,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip,
  type ChartData,
  type ChartOptions,
  type Plugin,
  type ScriptableContext,
  type ScriptableLineSegmentContext,
} from 'chart.js';
import {computed, ref} from 'vue';
import {Bar, Line} from 'vue-chartjs';
import {colorWithAlpha, useChartTheme} from '../../composables/chart_theme';
import {
  formatCompact,
  formatInteger,
  formatSeriesLabels,
} from '../../composables/format';
import {useI18n} from '../../composables/i18n';
import {computeMovingAverage} from '../../composables/stats_charts';
import type {StatsGranularity, StatsSeriesPoint} from '../../types';
import AppIcon from '../AppIcon.vue';

ChartJS.register(
  CategoryScale,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  BarController,
  BarElement,
  Filler,
  Tooltip,
);

const TICK_THIN_THRESHOLD = 60;
const THINNED_TICK_TARGET = 9;

type TrendViewMode = 'area' | 'bars' | 'table';

const props = defineProps<{
  /** Time-ordered series points (`oldest -> newest`). */
  series: readonly StatsSeriesPoint[];
  /** Bucket granularity (`'hour'` or `'day'`). */
  granularity: StatsGranularity;
  /** Server IANA timezone used when formatting hour labels and tooltips. */
  timezone?: string;
}>();

const {locale, t} = useI18n();
const {tokens, reducedMotion, animation} = useChartTheme();
const viewMode = ref<TrendViewMode>('area');
const lastChartMode = ref<'area' | 'bars'>('area');
const showMovingAvg = ref<boolean>(false);

const showTable = computed<boolean>(() => viewMode.value === 'table');

function setMode(next: 'area' | 'bars'): void {
  lastChartMode.value = next;
  viewMode.value = next;
}

function toggleTable(): void {
  if (viewMode.value === 'table') {
    viewMode.value = lastChartMode.value;
  } else {
    viewMode.value = 'table';
  }
}

const formattedSeriesLabels = computed(() =>
  formatSeriesLabels(
    props.series.map((pt) => pt.t),
    props.granularity,
    props.timezone,
  ),
);

const axisLabels = computed<string[]>(() => formattedSeriesLabels.value.axis);
const tableLabels = computed<string[]>(() => formattedSeriesLabels.value.table);

interface TrendStatsSummary {
  hasData: boolean;
  nonNullCount: number;
  total: number;
  average: number;
  peakCount: number;
  peakIndex: number;
  peakLabel: string;
  firstNonNullIndex: number;
  lastNonNullIndex: number;
  leadingNullCount: number;
}

const statsSummary = computed<TrendStatsSummary>(() => {
  let nonNullCount = 0;
  let total = 0;
  let peakCount = -1;
  let peakIndex = -1;
  let peakLabel = '';
  let firstNonNullIndex = -1;
  let lastNonNullIndex = -1;

  for (let i = 0; i < props.series.length; i += 1) {
    const count = props.series[i]!.count;
    if (count === null) {
      continue;
    }
    if (firstNonNullIndex === -1) {
      firstNonNullIndex = i;
    }
    lastNonNullIndex = i;
    nonNullCount += 1;
    total += count;
    if (count > peakCount) {
      peakCount = count;
      peakIndex = i;
      peakLabel = tableLabels.value[i] ?? props.series[i]!.t;
    }
  }

  if (nonNullCount === 0) {
    return {
      hasData: false,
      nonNullCount: 0,
      total: 0,
      average: 0,
      peakCount: 0,
      peakIndex: -1,
      peakLabel: '',
      firstNonNullIndex: -1,
      lastNonNullIndex: -1,
      leadingNullCount: props.series.length,
    };
  }

  return {
    hasData: true,
    nonNullCount,
    total,
    average: total / nonNullCount,
    peakCount,
    peakIndex,
    peakLabel,
    firstNonNullIndex,
    lastNonNullIndex,
    leadingNullCount: firstNonNullIndex,
  };
});

const hasData = computed<boolean>(() => statsSummary.value.hasData);
const canShowMovingAvg = computed<boolean>(() => statsSummary.value.nonNullCount >= 5);

const formattedTotal = computed<string>(() =>
  formatInteger(statsSummary.value.total, locale.value),
);

const formattedAverage = computed<string>(() =>
  formatInteger(Math.round(statsSummary.value.average), locale.value),
);

const formattedPeak = computed<string>(() =>
  formatInteger(statsSummary.value.peakCount, locale.value),
);

const ariaSummary = computed<string>(() => {
  const s = statsSummary.value;
  if (!s.hasData) {
    return t('stats.chart.trendAriaEmpty');
  }
  return t('stats.chart.trendAria', {
    total: formatInteger(s.total, locale.value),
    avg: formatInteger(Math.round(s.average), locale.value),
    peak: formatInteger(s.peakCount, locale.value),
    peakTime: s.peakLabel,
  });
});

const tableRows = computed(() => {
  const lastIdx = props.series.length - 1;
  const peakVal = statsSummary.value.peakCount;
  return props.series.map((pt, idx) => ({
    key: `${idx}-${pt.t}`,
    label: tableLabels.value[idx] ?? pt.t,
    count: pt.count,
    isPeak: statsSummary.value.hasData && peakVal > 0 && pt.count === peakVal,
    isInProgress: idx === lastIdx && pt.count !== null,
    formattedCount:
      pt.count === null
        ? t('stats.chart.noDataCell')
        : formatInteger(pt.count, locale.value),
  }));
});

const notCollectedBandState = computed(() => {
  const theme = tokens.value;
  return {
    leadingNullCount: statsSummary.value.leadingNullCount,
    totalCount: props.series.length,
    label: t('stats.chart.noDataCell'),
    fillColor: colorWithAlpha(theme.inkSecondary, theme.isDark ? 0.1 : 0.065),
    borderColor: colorWithAlpha(theme.borderStrong, theme.isDark ? 0.72 : 0.62),
    textColor: theme.inkSecondary,
    fontFamily: theme.fontSans,
  };
});

function drawNotCollectedBand(chart: ChartJS): void {
  const {ctx, chartArea, scales} = chart;
  const xScale = scales.x;
  if (!chartArea || !xScale) {
    return;
  }
  const band = notCollectedBandState.value;
  if (band.leadingNullCount <= 0 || band.totalCount <= 0) {
    return;
  }
  const left = chartArea.left;
  const right =
    band.leadingNullCount >= band.totalCount
      ? chartArea.right
      : Math.min(
          chartArea.right,
          (xScale.getPixelForValue(band.leadingNullCount - 1) +
            xScale.getPixelForValue(band.leadingNullCount)) /
            2,
        );
  const width = right - left;
  if (width <= 0) {
    return;
  }

  ctx.save();
  ctx.fillStyle = band.fillColor;
  ctx.fillRect(left, chartArea.top, width, chartArea.bottom - chartArea.top);

  if (band.leadingNullCount < band.totalCount) {
    ctx.strokeStyle = band.borderColor;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(right, chartArea.top);
    ctx.lineTo(right, chartArea.bottom);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.font = `500 11px ${band.fontFamily}`;
  const textWidth = ctx.measureText(band.label).width;
  if (width >= textWidth + 12) {
    ctx.fillStyle = band.textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(band.label, left + width / 2, chartArea.top + 8);
  }
  ctx.restore();
}

const notCollectedBandPlugin: Plugin<'line'> = {
  id: 'notCollectedBand',
  beforeDatasetsDraw(chart) {
    drawNotCollectedBand(chart);
  },
};

const notCollectedBandBarPlugin: Plugin<'bar'> = {
  id: 'notCollectedBandBar',
  beforeDatasetsDraw(chart) {
    drawNotCollectedBand(chart);
  },
};

const verticalCrosshairPlugin: Plugin<'line'> = {
  id: 'verticalCrosshair',
  afterDatasetsDraw(chart) {
    const active = chart.tooltip?.getActiveElements?.();
    const first = active?.[0];
    const {chartArea, ctx} = chart;
    if (!first || !chartArea || typeof first.element?.x !== 'number') {
      return;
    }
    const x = first.element.x;
    if (!Number.isFinite(x) || x < chartArea.left || x > chartArea.right) {
      return;
    }
    ctx.save();
    ctx.strokeStyle = tokens.value.chartCrosshair;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 2]);
    ctx.beginPath();
    ctx.moveTo(x, chartArea.top);
    ctx.lineTo(x, chartArea.bottom);
    ctx.stroke();
    ctx.restore();
  },
};

const inProgressPointIndex = computed<number | null>(() => {
  const lastIdx = props.series.length - 1;
  return lastIdx >= 0 && props.series[lastIdx]?.count !== null ? lastIdx : null;
});

const inProgressPointHaloPlugin: Plugin<'line'> = {
  id: 'inProgressPointHalo',
  afterDatasetsDraw(chart) {
    const idx = inProgressPointIndex.value;
    if (idx === null) {
      return;
    }
    const meta = chart.getDatasetMeta(0);
    if (meta?.hidden) {
      return;
    }
    const point = meta?.data?.[idx] as unknown as
      | Partial<{x: number; y: number; skip: boolean}>
      | undefined;
    if (
      !point ||
      point.skip ||
      typeof point.x !== 'number' ||
      typeof point.y !== 'number' ||
      !Number.isFinite(point.x) ||
      !Number.isFinite(point.y)
    ) {
      return;
    }
    const theme = tokens.value;
    const {ctx} = chart;
    ctx.save();
    ctx.beginPath();
    ctx.arc(point.x, point.y, 7.75, 0, Math.PI * 2);
    ctx.strokeStyle = colorWithAlpha(
      theme.accentPrimary,
      theme.isDark ? 0.28 : 0.2,
    );
    ctx.lineWidth = 3.5;
    ctx.stroke();
    ctx.restore();
  },
};

const meanBaselineBarPlugin: Plugin<'bar'> = {
  id: 'meanBaselineBar',
  afterDatasetsDraw(chart) {
    if (!statsSummary.value.hasData) {
      return;
    }
    const {ctx, chartArea, scales} = chart;
    const yScale = scales.y;
    if (!chartArea || !yScale) {
      return;
    }
    const meanY = yScale.getPixelForValue(statsSummary.value.average);
    if (!Number.isFinite(meanY) || meanY < chartArea.top || meanY > chartArea.bottom) {
      return;
    }
    ctx.save();
    ctx.strokeStyle = colorWithAlpha(
      tokens.value.inkSecondary,
      tokens.value.isDark ? 0.78 : 0.68,
    );
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(chartArea.left, meanY);
    ctx.lineTo(chartArea.right, meanY);
    ctx.stroke();
    ctx.restore();
  },
};

const chartPlugins: Plugin<'line'>[] = [
  notCollectedBandPlugin,
  verticalCrosshairPlugin,
  inProgressPointHaloPlugin,
];

const barChartPlugins: Plugin<'bar'>[] = [
  notCollectedBandBarPlugin,
  meanBaselineBarPlugin,
];

const movingAverageSeries = computed<Array<number | null>>(() => {
  const windowSize = props.granularity === 'hour' ? 4 : 7;
  return computeMovingAverage(
    props.series.map((pt) => pt.count),
    windowSize,
  );
});

const chartData = computed<ChartData<'line', Array<number | null>, string>>(() => {
  const theme = tokens.value;
  const dense = props.series.length > TICK_THIN_THRESHOLD;
  const medium = props.series.length > 16;
  const accent = theme.accentPrimary;
  const fillTopAlpha = theme.isDark ? 0.25 : 0.2;
  const fillMidAlpha = theme.isDark ? 0.075 : 0.055;
  const lastIndex = props.series.length - 1;
  const inProgressIdx = inProgressPointIndex.value;
  const inProgressFill = theme.isDark ? theme.bgSubtle : theme.accentSoft;

  const pointRadii = props.series.map((pt, idx) => {
    if (pt.count === null) {
      return 0;
    }
    if (idx === inProgressIdx) {
      return 5;
    }
    const prev = idx > 0 ? props.series[idx - 1]!.count : null;
    const next = idx < lastIndex ? props.series[idx + 1]!.count : null;
    if (prev === null && next === null) {
      return 4;
    }
    if (dense) {
      return 0;
    }
    return medium ? 1.75 : 2.5;
  });

  const pointHoverRadii = props.series.map((pt, idx) =>
    idx === inProgressIdx && pt.count !== null ? 6 : 4.5,
  );

  const pointBackgroundColors = props.series.map((_, idx) =>
    idx === inProgressIdx ? inProgressFill : theme.bgSurface,
  );

  const pointBorderWidths = props.series.map((_, idx) =>
    idx === inProgressIdx ? 2.25 : 1.75,
  );

  const datasets: ChartData<'line', Array<number | null>, string>['datasets'] = [
    {
      label: t('stats.chart.requestsLabel'),
      data: props.series.map((pt) => pt.count),
      spanGaps: false,
      borderColor: accent,
      borderWidth: 2,
      tension: 0.24,
      cubicInterpolationMode: 'monotone',
      fill: 'origin',
      segment: {
        borderDash: (ctx: ScriptableLineSegmentContext) =>
          ctx.p1DataIndex === lastIndex ? [4, 4] : undefined,
      },
      backgroundColor: (ctx: ScriptableContext<'line'>) => {
        const {chartArea, ctx: canvasCtx} = ctx.chart;
        if (
          !chartArea ||
          !canvasCtx ||
          typeof canvasCtx.createLinearGradient !== 'function'
        ) {
          return colorWithAlpha(accent, fillTopAlpha * 0.5);
        }
        const gradient = canvasCtx.createLinearGradient(
          0,
          chartArea.top,
          0,
          chartArea.bottom,
        );
        gradient.addColorStop(0, colorWithAlpha(accent, fillTopAlpha));
        gradient.addColorStop(0.58, colorWithAlpha(accent, fillMidAlpha));
        gradient.addColorStop(1, colorWithAlpha(accent, 0));
        return gradient;
      },
      pointRadius: pointRadii,
      pointHoverRadius: pointHoverRadii,
      pointHitRadius: 10,
      pointBackgroundColor: pointBackgroundColors,
      pointBorderColor: accent,
      pointBorderWidth: pointBorderWidths,
    },
  ];

  if (statsSummary.value.hasData) {
    const {average: avg, firstNonNullIndex, lastNonNullIndex} = statsSummary.value;
    datasets.push({
      label: t('stats.chart.averageLabel'),
      data: props.series.map((_, idx) =>
        idx >= firstNonNullIndex && idx <= lastNonNullIndex ? avg : null,
      ),
      borderColor: colorWithAlpha(theme.inkSecondary, theme.isDark ? 0.78 : 0.68),
      borderWidth: 1.25,
      borderDash: [5, 4],
      fill: false,
      tension: 0,
      pointRadius: 0,
      pointHoverRadius: 0,
      pointHitRadius: 0,
    });
  }

  if (showMovingAvg.value && canShowMovingAvg.value) {
    datasets.push({
      label: t('stats.chart.movingAvg'),
      data: movingAverageSeries.value,
      spanGaps: false,
      borderColor: theme.chartSeriesBrass,
      borderWidth: 1.85,
      tension: 0.3,
      cubicInterpolationMode: 'monotone',
      fill: false,
      pointRadius: 0,
      pointHoverRadius: 3.5,
      pointHitRadius: 6,
    });
  }

  return {
    labels: axisLabels.value,
    datasets,
  };
});

const barChartData = computed<ChartData<'bar', Array<number | null>, string>>(() => {
  const theme = tokens.value;
  const peakIdx = statsSummary.value.peakIndex;
  const inProgIdx = inProgressPointIndex.value;

  const bgColors = props.series.map((pt, idx) => {
    if (pt.count === null) {
      return 'transparent';
    }
    if (idx === peakIdx && statsSummary.value.peakCount > 0) {
      return theme.accentPrimary;
    }
    if (idx === inProgIdx) {
      return theme.chartBarInProgress;
    }
    return theme.chartBarBase;
  });

  return {
    labels: axisLabels.value,
    datasets: [
      {
        label: t('stats.chart.requestsLabel'),
        data: props.series.map((pt) => pt.count),
        backgroundColor: bgColors,
        hoverBackgroundColor: theme.accentPrimary,
        borderRadius: 4,
        borderSkipped: 'bottom',
        maxBarThickness: 28,
      },
    ],
  };
});

function buildSharedScalesAndTooltip() {
  const theme = tokens.value;
  const labels = axisLabels.value;
  const fullLabels = tableLabels.value;
  const loc = locale.value;
  const shouldThin = labels.length > TICK_THIN_THRESHOLD;
  const step = shouldThin
    ? Math.max(1, Math.ceil(labels.length / THINNED_TICK_TARGET))
    : 1;
  const lastIndex = labels.length - 1;
  const lastStepped = shouldThin ? Math.floor(lastIndex / step) * step : lastIndex;
  const lastPointInProgress = inProgressPointIndex.value !== null;

  return {
    tooltip: {
      backgroundColor: theme.isDark ? '#1f2624' : theme.bgSurface,
      titleColor: theme.inkPrimary,
      bodyColor: theme.inkSecondary,
      borderColor: theme.borderStrong,
      borderWidth: 1,
      padding: {top: 8, right: 11, bottom: 8, left: 11},
      cornerRadius: 8,
      boxWidth: 8,
      boxHeight: 8,
      boxPadding: 5,
      usePointStyle: true,
      titleFont: {
        family: theme.fontMono,
        size: 11.5,
        weight: 600 as const,
      },
      bodyFont: {
        family: theme.fontMono,
        size: 12,
      },
      filter: (item: {datasetIndex: number; parsed: {y: number | null | undefined}}) =>
        !(item.datasetIndex >= 1 && (item.parsed.y === null || item.parsed.y === undefined)),
      callbacks: {
        title: (items: ReadonlyArray<{dataIndex: number}>) => {
          const idx = items[0]?.dataIndex;
          if (idx === undefined) {
            return '';
          }
          const base = fullLabels[idx] ?? labels[idx] ?? '';
          if (idx === lastIndex && lastPointInProgress) {
            return t('stats.chart.inProgressLabel', {label: base});
          }
          return base;
        },
        label: (item: {dataset: {label?: string}; parsed: {y: number | null | undefined}}) => {
          const labelPrefix = item.dataset.label ?? '';
          const raw = item.parsed.y;
          if (raw === null || raw === undefined) {
            return `${labelPrefix}: ${t('stats.chart.noDataCell')}`;
          }
          return `${labelPrefix}: ${formatInteger(Math.round(raw), loc)}`;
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
          font: {
            family: theme.fontMono,
            size: 11,
          },
          maxRotation: 0,
          autoSkip: !shouldThin,
          maxTicksLimit: shouldThin ? THINNED_TICK_TARGET + 2 : 9,
          callback: (value: string | number) => {
            const idx = typeof value === 'number' ? value : Number(value);
            if (!Number.isInteger(idx) || idx < 0 || idx >= labels.length) {
              return null;
            }
            if (!shouldThin) {
              return labels[idx] ?? null;
            }
            if (idx % step === 0) {
              return labels[idx] ?? null;
            }
            if (
              idx === lastIndex &&
              lastIndex - lastStepped >= Math.ceil(step * 0.5)
            ) {
              return labels[idx] ?? null;
            }
            return null;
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
          dash: [3, 3],
        },
        ticks: {
          color: theme.inkSecondary,
          precision: 0,
          maxTicksLimit: 4,
          font: {
            family: theme.fontMono,
            size: 11,
          },
          callback: (value: string | number) => formatCompact(Number(value), loc),
        },
      },
    },
  };
}

const chartOptions = computed<ChartOptions<'line'>>(() => {
  const shared = buildSharedScalesAndTooltip();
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
        right: 10,
      },
    },
    interaction: {
      mode: 'index',
      intersect: false,
    },
    plugins: {
      legend: {display: false},
      tooltip: shared.tooltip,
    },
    scales: shared.scales,
  };
});

const barChartOptions = computed<ChartOptions<'bar'>>(() => {
  const shared = buildSharedScalesAndTooltip();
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
        right: 10,
      },
    },
    interaction: {
      mode: 'index',
      intersect: false,
    },
    plugins: {
      legend: {display: false},
      tooltip: shared.tooltip,
    },
    scales: shared.scales,
  };
});
</script>
