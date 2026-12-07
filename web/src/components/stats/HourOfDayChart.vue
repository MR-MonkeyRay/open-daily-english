<template>
  <div class="stats-chart stats-hour-chart">
    <div
      class="stats-chart-canvas-wrap stats-chart-canvas-wrap-bar"
      role="img"
      :aria-label="ariaSummary"
    >
      <Bar :data="chartData" :options="chartOptions" />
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

const props = defineProps<{
  /** 24 integer request counts indexed by local hour `0..23`. */
  hours: readonly number[];
}>();

const {locale, t} = useI18n();
const {tokens, animation} = useChartTheme();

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
  return normalizedHours.value.map((count, hour) => ({
    hour,
    label: HOUR_LABELS[hour]!,
    count,
    isPeak: peakValue > 0 && count === peakValue,
    formattedCount: formatInteger(count, locale.value),
  }));
});

const chartData = computed<ChartData<'bar', number[], string>>(() => {
  const theme = tokens.value;
  const counts = normalizedHours.value;
  const peakValue = hourSummary.value.peakValue;
  const baseColor = colorWithAlpha(
    theme.accentPrimary,
    theme.isDark ? 0.36 : 0.28,
  );
  const peakColor = theme.accentPrimary;

  return {
    labels: [...HOUR_LABELS],
    datasets: [
      {
        label: t('stats.chart.requestsLabel'),
        data: counts,
        backgroundColor: counts.map((count) =>
          peakValue > 0 && count === peakValue ? peakColor : baseColor,
        ),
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
          color: theme.inkMuted,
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
