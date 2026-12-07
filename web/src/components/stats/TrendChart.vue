<template>
  <div class="stats-chart stats-trend-chart">
    <div v-if="hasData" class="stats-chart-legend">
      <span class="stats-chart-legend-item">
        <span class="stats-chart-swatch stats-chart-swatch-line" aria-hidden="true" />
        <span>{{ t('stats.chart.requestsLabel') }}</span>
      </span>
      <span class="stats-chart-legend-item">
        <span class="stats-chart-swatch stats-chart-swatch-dashed" aria-hidden="true" />
        <span>
          {{ t('stats.chart.averageLabel') }}
          <strong class="tabular-nums">{{ formattedAverage }}</strong>
        </span>
      </span>
    </div>

    <div
      class="stats-chart-canvas-wrap stats-chart-canvas-wrap-trend"
      role="img"
      :aria-label="ariaSummary"
    >
      <Line
        v-if="series.length > 0"
        :data="chartData"
        :options="chartOptions"
        :plugins="chartPlugins"
      />
      <p v-else class="stats-empty-note stats-chart-empty" role="status">
        {{ t('stats.emptyUsage') }}
      </p>
    </div>

    <details v-if="series.length > 0" class="stats-chart-details">
      <summary class="stats-chart-details-summary">
        <AppIcon name="table" :size="14" />
        <span>{{ t('stats.chart.tableToggle') }}</span>
        <AppIcon name="chevron-down" :size="14" class="disclosure-chevron" />
      </summary>
      <div class="table-wrap table-wrap-nested stats-chart-table-wrap">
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
    </details>
  </div>
</template>

<script setup lang="ts">
import {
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
import {computed} from 'vue';
import {Line} from 'vue-chartjs';
import {colorWithAlpha, useChartTheme} from '../../composables/chart_theme';
import {
  formatCompact,
  formatInteger,
  formatSeriesLabels,
} from '../../composables/format';
import {useI18n} from '../../composables/i18n';
import type {StatsGranularity, StatsSeriesPoint} from '../../types';
import AppIcon from '../AppIcon.vue';

ChartJS.register(
  CategoryScale,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Filler,
  Tooltip,
);

const TICK_THIN_THRESHOLD = 60;
const THINNED_TICK_TARGET = 10;

const props = defineProps<{
  /** Time-ordered series points (`oldest -> newest`). */
  series: readonly StatsSeriesPoint[];
  /** Bucket granularity (`'hour'` or `'day'`). */
  granularity: StatsGranularity;
  /** Server IANA timezone used when formatting hour labels and tooltips. */
  timezone?: string;
}>();

const {locale, t} = useI18n();
const {tokens, animation} = useChartTheme();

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
  total: number;
  average: number;
  peakCount: number;
  peakLabel: string;
  firstNonNullIndex: number;
  lastNonNullIndex: number;
  leadingNullCount: number;
}

const statsSummary = computed<TrendStatsSummary>(() => {
  let nonNullCount = 0;
  let total = 0;
  let peakCount = -1;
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
      peakLabel = tableLabels.value[i] ?? props.series[i]!.t;
    }
  }

  if (nonNullCount === 0) {
    return {
      hasData: false,
      total: 0,
      average: 0,
      peakCount: 0,
      peakLabel: '',
      firstNonNullIndex: -1,
      lastNonNullIndex: -1,
      leadingNullCount: props.series.length,
    };
  }

  return {
    hasData: true,
    total,
    average: total / nonNullCount,
    peakCount,
    peakLabel,
    firstNonNullIndex,
    lastNonNullIndex,
    leadingNullCount: firstNonNullIndex,
  };
});

const hasData = computed<boolean>(() => statsSummary.value.hasData);

const formattedAverage = computed<string>(() =>
  formatInteger(Math.round(statsSummary.value.average), locale.value),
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
  return props.series.map((pt, idx) => ({
    key: `${idx}-${pt.t}`,
    label: tableLabels.value[idx] ?? pt.t,
    count: pt.count,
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
    fillColor: colorWithAlpha(theme.inkSecondary, theme.isDark ? 0.11 : 0.08),
    borderColor: colorWithAlpha(theme.borderStrong, theme.isDark ? 0.75 : 0.65),
    textColor: theme.inkSecondary,
    fontFamily: theme.fontSans,
  };
});

const notCollectedBandPlugin: Plugin<'line'> = {
  id: 'notCollectedBand',
  beforeDatasetsDraw(chart) {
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

const chartPlugins: Plugin<'line'>[] = [
  notCollectedBandPlugin,
  inProgressPointHaloPlugin,
];

const chartData = computed<ChartData<'line', Array<number | null>, string>>(() => {
  const theme = tokens.value;
  const dense = props.series.length > TICK_THIN_THRESHOLD;
  const accent = theme.accentPrimary;
  const fillTopAlpha = theme.isDark ? 0.28 : 0.22;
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
    return dense ? 0 : 2.5;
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
      tension: 0.25,
      // Monotone keeps the curve from overshooting real counts (or dipping below 0).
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
          return colorWithAlpha(accent, fillTopAlpha * 0.6);
        }
        const gradient = canvasCtx.createLinearGradient(
          0,
          chartArea.top,
          0,
          chartArea.bottom,
        );
        gradient.addColorStop(0, colorWithAlpha(accent, fillTopAlpha));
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
      borderColor: colorWithAlpha(theme.inkSecondary, theme.isDark ? 0.85 : 0.72),
      borderWidth: 1.25,
      borderDash: [5, 4],
      fill: false,
      tension: 0,
      pointRadius: 0,
      pointHoverRadius: 0,
      pointHitRadius: 0,
    });
  }

  return {
    labels: axisLabels.value,
    datasets,
  };
});

const chartOptions = computed<ChartOptions<'line'>>(() => {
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
    responsive: true,
    maintainAspectRatio: false,
    animation: animation.value,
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
      legend: {
        display: false,
      },
      tooltip: {
        backgroundColor: theme.bgSurface,
        titleColor: theme.inkPrimary,
        bodyColor: theme.inkSecondary,
        borderColor: theme.borderHairline,
        borderWidth: 1,
        padding: 10,
        cornerRadius: 8,
        titleFont: {
          family: theme.fontMono,
          size: 12,
          weight: 600,
        },
        bodyFont: {
          family: theme.fontSans,
          size: 12,
        },
        filter: (item) =>
          !(item.datasetIndex === 1 && (item.parsed.y === null || item.parsed.y === undefined)),
        callbacks: {
          title: (items) => {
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
          label: (item) => {
            const labelPrefix = item.dataset.label ?? '';
            const raw = item.parsed.y;
            if (raw === null || raw === undefined) {
              return `${labelPrefix}: ${t('stats.chart.noDataCell')}`;
            }
            return `${labelPrefix}: ${formatInteger(raw, loc)}`;
          },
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
          maxTicksLimit: shouldThin ? THINNED_TICK_TARGET + 2 : 12,
          callback: (value) => {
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
          color: theme.isDark
            ? colorWithAlpha(theme.borderHairline, 0.8)
            : theme.borderSubtle,
        },
        border: {
          display: false,
        },
        ticks: {
          color: theme.inkSecondary,
          precision: 0,
          maxTicksLimit: 5,
          font: {
            family: theme.fontMono,
            size: 11,
          },
          callback: (value) => formatCompact(Number(value), loc),
        },
      },
    },
  };
});
</script>
