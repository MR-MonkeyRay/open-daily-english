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
              <td class="tabular-nums">{{ row.label }}</td>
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
  type ScriptableContext,
} from 'chart.js';
import {computed} from 'vue';
import {Line} from 'vue-chartjs';
import {colorWithAlpha, useChartTheme} from '../../composables/chart_theme';
import {
  formatCompact,
  formatInteger,
  formatSeriesAxisLabel,
  formatSeriesTableLabel,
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

const axisLabels = computed<string[]>(() =>
  props.series.map((pt) =>
    formatSeriesAxisLabel(pt.t, props.granularity, props.timezone),
  ),
);

const tableLabels = computed<string[]>(() =>
  props.series.map((pt) =>
    formatSeriesTableLabel(pt.t, props.granularity, props.timezone),
  ),
);

interface TrendStatsSummary {
  hasData: boolean;
  total: number;
  average: number;
  peakCount: number;
  peakLabel: string;
}

const statsSummary = computed<TrendStatsSummary>(() => {
  let nonNullCount = 0;
  let total = 0;
  let peakCount = -1;
  let peakLabel = '';

  for (let i = 0; i < props.series.length; i += 1) {
    const count = props.series[i]!.count;
    if (count === null) {
      continue;
    }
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
    };
  }

  return {
    hasData: true,
    total,
    average: total / nonNullCount,
    peakCount,
    peakLabel,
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

const tableRows = computed(() =>
  props.series.map((pt, idx) => ({
    key: `${idx}-${pt.t}`,
    label: tableLabels.value[idx] ?? pt.t,
    count: pt.count,
    formattedCount:
      pt.count === null
        ? t('stats.chart.noDataCell')
        : formatInteger(pt.count, locale.value),
  })),
);

const chartData = computed<ChartData<'line', Array<number | null>, string>>(() => {
  const theme = tokens.value;
  const dense = props.series.length > TICK_THIN_THRESHOLD;
  const accent = theme.accentPrimary;
  const fillTopAlpha = theme.isDark ? 0.28 : 0.22;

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
      pointRadius: dense ? 0 : 2.5,
      pointHoverRadius: 4.5,
      pointHitRadius: 10,
      pointBackgroundColor: theme.bgSurface,
      pointBorderColor: accent,
      pointBorderWidth: 1.75,
    },
  ];

  if (statsSummary.value.hasData) {
    const avg = statsSummary.value.average;
    datasets.push({
      label: t('stats.chart.averageLabel'),
      data: props.series.map(() => avg),
      borderColor: colorWithAlpha(theme.inkMuted, theme.isDark ? 0.7 : 0.65),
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

  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: animation.value,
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
        callbacks: {
          title: (items) => {
            const idx = items[0]?.dataIndex;
            if (idx === undefined) {
              return '';
            }
            return fullLabels[idx] ?? labels[idx] ?? '';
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
          color: theme.inkMuted,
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
          color: theme.borderSubtle,
        },
        border: {
          display: false,
        },
        ticks: {
          color: theme.inkMuted,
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
