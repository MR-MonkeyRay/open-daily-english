<template>
  <div class="stats-chart stats-hour-chart">
    <div
      class="stats-chart-canvas-wrap stats-chart-canvas-wrap-bar"
      role="img"
      :aria-label="ariaSummary"
    >
      <Bar :data="chartData" :options="chartOptions" :plugins="chartPlugins" />
    </div>

    <details class="stats-chart-details">
      <summary class="stats-chart-details-summary">
        <AppIcon name="table" :size="14" />
        <span>{{ t('stats.chart.tableToggle') }}</span>
        <AppIcon name="chevron-down" :size="14" class="disclosure-chevron" />
      </summary>
      <div class="table-wrap table-wrap-nested stats-chart-table-wrap">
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
    </details>
  </div>
</template>

<script setup lang="ts">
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
import {computed} from 'vue';
import {Bar} from 'vue-chartjs';
import {colorWithAlpha, useChartTheme} from '../../composables/chart_theme';
import {formatCompact, formatHourLabel, formatInteger} from '../../composables/format';
import {useI18n} from '../../composables/i18n';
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

const props = withDefaults(
  defineProps<{
    /** 24 integer request counts indexed by local hour `0..23`. */
    hours: readonly number[];
    /** Optional local hour index `0..23` currently in progress (for `today` / `24h`). */
    inProgressHour?: number | null;
  }>(),
  {
    inProgressHour: null,
  },
);

const {locale, t} = useI18n();
const {tokens, animation} = useChartTheme();

const activeInProgressHour = computed<number | null>(() => {
  const h = props.inProgressHour;
  return typeof h === 'number' && Number.isInteger(h) && h >= 0 && h < HOURS_PER_DAY
    ? h
    : null;
});

const normalizedHours = computed<number[]>(() =>
  Array.from({length: HOURS_PER_DAY}, (_, h) => {
    const raw = props.hours[h];
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0;
  }),
);

interface HourSummary {
  total: number;
  peakValue: number;
  peakHour: number;
}

const hourSummary = computed<HourSummary>(() => {
  const counts = normalizedHours.value;
  let total = 0;
  let peakValue = 0;
  let peakHour = -1;

  for (let h = 0; h < counts.length; h += 1) {
    const count = counts[h]!;
    total += count;
    if (count > peakValue) {
      peakValue = count;
      peakHour = h;
    }
  }

  return {total, peakValue, peakHour};
});

const ariaSummary = computed<string>(() => {
  const summary = hourSummary.value;
  if (summary.total <= 0 || summary.peakHour < 0) {
    return t('stats.chart.hourAriaEmpty');
  }
  return t('stats.chart.hourAria', {
    total: formatInteger(summary.total, locale.value),
    peakHour: formatHourLabel(summary.peakHour),
    peak: formatInteger(summary.peakValue, locale.value),
  });
});

const tableRows = computed(() => {
  const peakValue = hourSummary.value.peakValue;
  const inProg = activeInProgressHour.value;
  return normalizedHours.value.map((count, hour) => ({
    hour,
    label: HOUR_LABELS[hour]!,
    count,
    isPeak: peakValue > 0 && count === peakValue,
    isInProgress: inProg !== null && hour === inProg,
    formattedCount: formatInteger(count, locale.value),
  }));
});

const inProgressBarPlugin: Plugin<'bar'> = {
  id: 'inProgressHourBar',
  afterDatasetsDraw(chart) {
    const idx = activeInProgressHour.value;
    if (idx === null) {
      return;
    }
    const meta = chart.getDatasetMeta(0);
    const bar = meta?.data?.[idx] as unknown as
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
    const height = Math.abs(bar.base - bar.y);
    if (height < 1 || bar.width <= 0) {
      return;
    }
    const {ctx} = chart;
    const x = bar.x - bar.width / 2;
    const top = Math.min(bar.y, bar.base);
    ctx.save();
    ctx.strokeStyle = tokens.value.accentPrimary;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([3, 3]);
    ctx.strokeRect(x + 0.75, top + 0.75, Math.max(0, bar.width - 1.5), Math.max(0, height - 1.5));
    ctx.restore();
  },
};

const chartPlugins: Plugin<'bar'>[] = [inProgressBarPlugin];

const chartData = computed<ChartData<'bar', number[], string>>(() => {
  const theme = tokens.value;
  const counts = normalizedHours.value;
  const peakValue = hourSummary.value.peakValue;
  const inProg = activeInProgressHour.value;
  const baseColor = colorWithAlpha(
    theme.accentPrimary,
    theme.isDark ? 0.44 : 0.3,
  );
  const inProgressColor = colorWithAlpha(
    theme.accentPrimary,
    theme.isDark ? 0.24 : 0.16,
  );
  const peakColor = theme.accentPrimary;

  return {
    labels: [...HOUR_LABELS],
    datasets: [
      {
        label: t('stats.chart.requestsLabel'),
        data: counts,
        backgroundColor: counts.map((count, h) => {
          if (h === inProg) {
            return inProgressColor;
          }
          return peakValue > 0 && count === peakValue ? peakColor : baseColor;
        }),
        hoverBackgroundColor: peakColor,
        borderRadius: 4,
        borderSkipped: 'bottom',
        maxBarThickness: 22,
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
            const base = HOUR_LABELS[idx] ?? '';
            if (inProg !== null && idx === inProg) {
              return t('stats.chart.inProgressLabel', {label: base});
            }
            return base;
          },
          label: (item) => {
            const raw = item.parsed.y ?? 0;
            return `${t('stats.chart.requestsLabel')}: ${formatInteger(raw, loc)}`;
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
          autoSkip: false,
          callback: (value) => {
            const idx = typeof value === 'number' ? value : Number(value);
            if (!Number.isInteger(idx) || idx < 0 || idx >= HOUR_LABELS.length) {
              return null;
            }
            return idx % 4 === 0 ? HOUR_LABELS[idx]! : null;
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
