<template>
  <div class="endpoint-domain-chart">
    <div v-if="totalCount <= 0" class="stats-empty-note" role="status">
      {{ emptyText }}
    </div>

    <template v-else>
      <!-- Toolbar: group filters and right-aligned table toggle -->
      <div class="endpoint-domain-toolbar">
        <div class="endpoint-domain-pills" role="group" :aria-label="ariaLabel">
          <button
            type="button"
            class="endpoint-domain-pill"
            :class="{'is-active': effectiveDomain === 'all'}"
            :aria-pressed="effectiveDomain === 'all'"
            @click="selectedDomain = 'all'"
          >
            <span>{{ t('stats.domain.all') }}</span>
          </button>
          <button
            v-for="dom in domainSummaries"
            :key="dom.id"
            type="button"
            class="endpoint-domain-pill tabular-nums"
            :class="{'is-active': effectiveDomain === dom.id}"
            :data-domain="dom.id"
            :aria-pressed="effectiveDomain === dom.id"
            @click="toggleDomain(dom.id)"
          >
            <span class="endpoint-domain-dot" :data-domain="dom.id" aria-hidden="true" />
            <span>{{ dom.label }}</span>
            <span class="endpoint-domain-pct">{{ dom.formattedShare }}</span>
          </button>
        </div>

        <button
          type="button"
          class="icon-btn stats-table-toggle"
          :class="{'is-active': showTable}"
          :aria-pressed="showTable"
          :aria-label="showTable ? t('stats.chart.chartToggle') : t('stats.chart.tableToggle')"
          :title="showTable ? t('stats.chart.chartToggle') : t('stats.chart.tableToggle')"
          @click="showTable = !showTable"
        >
          <AppIcon v-if="showTable" name="chart-column" :size="14" />
          <Table2 v-else class="app-icon" :size="14" :stroke-width="1.85" aria-hidden="true" />
        </button>
      </div>

      <!-- 8 columns for endpoint bars, 4 for request ratios -->
      <div class="endpoint-domain-body">
        <template v-if="!showTable">
          <div class="endpoint-canvas-wrap" :class="{'is-mobile-horiz': isNarrowMobile}" role="img" :aria-label="ariaSummary">
            <Bar :data="chartData" :options="chartOptions" />
          </div>
          <span class="sr-only">
            {{ visibleRows.map((r) => `${r.label}: ${r.formattedCount}`).join(' · ') }}
          </span>
        </template>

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
              <tr v-for="row in visibleRows" :key="row.name">
                <td>
                  <span>{{ row.label }}</span>
                  <code class="endpoint-route-tag">{{ row.shortRoute }}</code>
                </td>
                <td class="stats-data-num tabular-nums">{{ row.formattedCount }}</td>
                <td class="stats-data-num tabular-nums">{{ row.formattedShare }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <dl class="endpoint-funnel-aside tabular-nums">
          <div class="endpoint-funnel-card">
            <dt>{{ t('stats.domain.lookupDepth') }}</dt>
            <dd>{{ lookupDepthRatio }}</dd>
          </div>
          <div class="endpoint-funnel-card">
            <dt>{{ t('stats.domain.archiveDepth') }}</dt>
            <dd>{{ archiveDepthRatio }}</dd>
          </div>
        </dl>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import {Table2} from '@lucide/vue';
import {useMediaQuery} from '@vueuse/core';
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
import {computed, ref, watch} from 'vue';
import {Bar} from 'vue-chartjs';
import {colorWithAlpha, useChartTheme} from '../../composables/chart_theme';
import {formatCompact, formatInteger, formatPercent} from '../../composables/format';
import {useI18n, type MessageKey} from '../../composables/i18n';
import AppIcon from '../AppIcon.vue';

ChartJS.register(
  CategoryScale,
  LinearScale,
  BarController,
  BarElement,
  Tooltip,
);

export type EndpointDomainId = 'daily' | 'lookup' | 'random';

export interface EndpointDatum {
  name: string;
  label: string;
  count: number;
}

const DOMAIN_BY_ENDPOINT: Readonly<Record<string, EndpointDomainId>> = {
  daily: 'daily',
  daily_history: 'daily',
  daily_calendar: 'daily',
  dictionary_lookup: 'lookup',
  dictionary_search: 'lookup',
  random_words: 'random',
  random_quotes: 'random',
};

const SHORT_ROUTE_BY_ENDPOINT: Readonly<Record<string, string>> = {
  daily: '/daily',
  daily_history: '/history',
  daily_calendar: '/calendar',
  dictionary_lookup: '/lookup',
  dictionary_search: '/search',
  random_words: '/words',
  random_quotes: '/quotes',
};

const DOMAIN_LABEL_KEYS: Record<EndpointDomainId, MessageKey> = {
  daily: 'stats.domain.daily',
  lookup: 'stats.domain.lookup',
  random: 'stats.domain.random',
};

const props = withDefaults(
  defineProps<{
    items: readonly EndpointDatum[];
    ariaLabel?: string;
    emptyText?: string;
  }>(),
  {
    ariaLabel: '',
    emptyText: '—',
  },
);

const {locale, t} = useI18n();
const {tokens, reducedMotion, animation} = useChartTheme();
const isNarrowMobile = useMediaQuery('(max-width: 640px)');
const selectedDomain = ref<'all' | EndpointDomainId>('all');
const showTable = ref<boolean>(false);

function toggleDomain(id: EndpointDomainId): void {
  selectedDomain.value = effectiveDomain.value === id ? 'all' : id;
}

const totalCount = computed<number>(() =>
  props.items.reduce((sum, item) => sum + Math.max(0, item.count), 0),
);

interface EnrichedEndpointRow extends EndpointDatum {
  domain: EndpointDomainId;
  shortRoute: string;
  formattedCount: string;
  formattedShare: string;
}

const allRows = computed<EnrichedEndpointRow[]>(() => {
  const total = totalCount.value;
  return [...props.items]
    .filter((item) => item.count >= 0)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .map((item) => ({
      ...item,
      domain: DOMAIN_BY_ENDPOINT[item.name] ?? 'daily',
      shortRoute: SHORT_ROUTE_BY_ENDPOINT[item.name] ?? `/${item.name}`,
      formattedCount: formatInteger(item.count, locale.value),
      formattedShare: total > 0 ? formatPercent(item.count / total, locale.value) : '0%',
    }));
});

const domainSummaries = computed(() => {
  const total = totalCount.value;
  const order: readonly EndpointDomainId[] = ['daily', 'lookup', 'random'];
  return order
    .map((id) => {
      const count = allRows.value
        .filter((r) => r.domain === id)
        .reduce((s, r) => s + r.count, 0);
      return {
        id,
        label: t(DOMAIN_LABEL_KEYS[id]),
        count,
        formattedShare: total > 0 ? formatPercent(count / total, locale.value) : '0%',
      };
    })
    .filter((d) => d.count > 0);
});

// Fall back to "all" immediately when the active group has no rows in a new range.
const effectiveDomain = computed<'all' | EndpointDomainId>(() =>
  selectedDomain.value !== 'all' &&
  domainSummaries.value.some((d) => d.id === selectedDomain.value)
    ? selectedDomain.value
    : 'all',
);

watch(domainSummaries, (summaries) => {
  if (
    selectedDomain.value !== 'all' &&
    !summaries.some((d) => d.id === selectedDomain.value)
  ) {
    selectedDomain.value = 'all';
  }
});

const visibleRows = computed<EnrichedEndpointRow[]>(() =>
  effectiveDomain.value === 'all'
    ? allRows.value
    : allRows.value.filter((r) => r.domain === effectiveDomain.value),
);

const lookupDepthRatio = computed<string>(() => {
  const map = new Map(props.items.map((i) => [i.name, i.count]));
  const lookup = map.get('dictionary_lookup') ?? 0;
  const search = map.get('dictionary_search') ?? 0;
  if (search <= 0) {
    return lookup > 0 ? `${formatInteger(lookup, locale.value)} : 0` : '—';
  }
  return `${(lookup / search).toFixed(2)}×`;
});

const archiveDepthRatio = computed<string>(() => {
  const map = new Map(props.items.map((i) => [i.name, i.count]));
  const daily = map.get('daily') ?? 0;
  const archive = (map.get('daily_history') ?? 0) + (map.get('daily_calendar') ?? 0);
  if (daily <= 0) {
    return archive > 0 ? `${formatInteger(archive, locale.value)} : 0` : '—';
  }
  return formatPercent(archive / daily, locale.value);
});

function domainFill(domain: EndpointDomainId): string {
  const theme = tokens.value;
  if (domain === 'lookup') return theme.techPrimary;
  if (domain === 'random') return theme.literaryPrimary;
  return theme.accentPrimary;
}

const chartData = computed<ChartData<'bar', number[], string>>(() => {
  const rows = visibleRows.value;
  const horiz = isNarrowMobile.value;
  return {
    labels: rows.map((r) => r.shortRoute),
    datasets: [
      {
        label: t('stats.chart.requestsLabel'),
        data: rows.map((r) => r.count),
        backgroundColor: rows.map((r) => colorWithAlpha(domainFill(r.domain), tokens.value.isDark ? 0.86 : 0.84)),
        hoverBackgroundColor: rows.map((r) => domainFill(r.domain)),
        borderRadius: 4,
        borderSkipped: horiz ? 'left' : 'bottom',
        maxBarThickness: horiz ? 20 : 36,
      },
    ],
  };
});

const chartOptions = computed<ChartOptions<'bar'>>(() => {
  const theme = tokens.value;
  const rows = visibleRows.value;
  const loc = locale.value;
  const total = totalCount.value;
  const horiz = isNarrowMobile.value;

  const categoryAxis = {
    grid: {display: false},
    border: {color: theme.borderHairline},
    ticks: {
      color: theme.inkSecondary,
      maxRotation: 0,
      autoSkip: false,
      font: {family: theme.fontMono, size: 11},
    },
  };

  const valueAxis = {
    beginAtZero: true,
    grid: {color: theme.chartGrid},
    border: {display: false},
    ticks: {
      color: theme.inkSecondary,
      precision: 0,
      maxTicksLimit: 4,
      font: {family: theme.fontMono, size: 10.5},
      callback: (value: string | number) => formatCompact(Number(value), loc),
    },
  };

  return {
    indexAxis: horiz ? 'y' : 'x',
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
      padding: {top: 6, right: 8},
    },
    plugins: {
      legend: {display: false},
      tooltip: {
        backgroundColor: theme.isDark ? '#1f2624' : theme.bgSurface,
        titleColor: theme.inkPrimary,
        bodyColor: theme.inkSecondary,
        borderColor: theme.borderStrong,
        borderWidth: 1,
        padding: {top: 7, right: 10, bottom: 7, left: 10},
        cornerRadius: 8,
        displayColors: false,
        titleFont: {family: theme.fontSans, size: 12, weight: 600},
        bodyFont: {family: theme.fontMono, size: 11.5},
        callbacks: {
          title: (items) => {
            const idx = items[0]?.dataIndex;
            const row = idx !== undefined ? rows[idx] : undefined;
            return row ? `${row.label} (${row.shortRoute})` : '';
          },
          label: (item) => {
            const val = (horiz ? item.parsed.x : item.parsed.y) ?? 0;
            const pct = total > 0 ? formatPercent(val / total, loc) : '0%';
            return `${formatInteger(val, loc)} (${pct})`;
          },
        },
      },
    },
    scales: horiz
      ? {x: valueAxis, y: categoryAxis}
      : {x: categoryAxis, y: valueAxis},
  };
});

const ariaSummary = computed<string>(() => {
  const lead = visibleRows.value[0];
  return lead
    ? `${props.ariaLabel}: ${lead.label} (${lead.formattedCount})`
    : props.ariaLabel;
});
</script>
