<template>
  <section class="stats-stage" :aria-label="t('stats.stageAria')">
    <!-- Initial load skeleton -->
    <StatsSkeleton v-if="stats.initialLoading.value" />

    <!-- Initial load failure (no data yet) -->
    <div
      v-else-if="stats.error.value && !stats.data.value"
      class="empty-state-card"
      role="alert"
    >
      <span class="empty-state-medallion" aria-hidden="true">
        <AppIcon name="alert" :size="20" class="empty-state-icon" />
      </span>
      <p class="empty-state-text">{{ stats.errorMessage.value }}</p>
      <button type="button" class="btn btn-primary" @click="stats.retry()">
        {{ t('stats.retry') }}
      </button>
    </div>

    <!-- Loaded dashboard -->
    <div v-else-if="payload" class="docs-layout stats-layout">
      <aside class="docs-toc" :aria-label="t('stats.tocAria')">
        <p class="toc-heading">{{ t('stats.tocAria') }}</p>
        <nav
          ref="tocNavRef"
          class="toc-nav stats-toc-nav"
          :class="{
            'can-scroll-left': tocCanScrollLeft,
            'can-scroll-right': tocCanScrollRight,
          }"
          @scroll.passive="updateTocScrollHints"
        >
          <a
            v-for="(item, idx) in TOC_ITEMS"
            :key="item.id"
            :href="`#${item.id}`"
            class="toc-link"
            :class="{'toc-link-active': activeSection === item.id}"
            :aria-current="activeSection === item.id ? 'location' : undefined"
            @click.prevent="scrollToSection(item.id)"
          >
            <span class="toc-index tabular-nums" aria-hidden="true">
              {{ String(idx + 1).padStart(2, '0') }}
            </span>
            <span>{{ t(item.labelKey) }}</span>
          </a>
        </nav>
        <div class="toc-footer">
          <a
            class="toc-spec-link"
            href="/api/v1/stats"
            target="_blank"
            rel="noopener noreferrer"
          >
            <AppIcon name="code" :size="13" />
            <span>/api/v1/stats</span>
            <AppIcon name="external" :size="11" />
          </a>
        </div>
      </aside>

      <div
        class="docs-main stats-main"
        :class="{'is-updating': isUpdating}"
        :aria-busy="isUpdating"
      >
        <!-- Inline alert when a range switch fails while older data remains visible -->
        <div v-if="stats.error.value" class="alert-banner" role="alert">
          <AppIcon name="alert" :size="15" />
          <span>{{ switchErrorText }}</span>
          <button type="button" class="btn-link alert-retry" @click="onRetry">
            {{ t('stats.retry') }}
          </button>
        </div>

        <!-- Subtle persistence notices -->
        <div
          v-if="payload.usage.persistence === 'degraded'"
          class="notice-banner stats-degraded-notice"
          role="status"
        >
          <AppIcon name="info" :size="15" />
          <span>{{ t('stats.notice.degraded') }}</span>
        </div>
        <div
          v-else-if="payload.usage.enabled && payload.usage.persistence === 'memory'"
          class="notice-banner stats-memory-notice"
          role="status"
        >
          <AppIcon name="info" :size="15" />
          <span>{{ t('stats.notice.memory') }}</span>
        </div>

        <!-- 01 Overview -->
        <section
          id="stats-overview"
          ref="overviewSectionRef"
          class="doc-section"
          aria-labelledby="stats-overview-title"
        >
          <div class="docs-hero-card stats-hero-card">
            <div class="stats-hero-top">
              <div class="stats-hero-copy">
                <span class="stats-eyebrow">
                  <AppIcon name="chart-column" :size="13" />
                  <span>{{ t('stats.eyebrow') }}</span>
                </span>
                <h2 id="stats-overview-title" class="doc-section-title doc-hero-title">
                  {{ t('stats.title') }}
                </h2>
                <p class="doc-lead">{{ t('stats.subtitle') }}</p>
              </div>
              <RangeSelect
                :model-value="stats.range.value"
                :disabled="isUpdating"
                @update:model-value="onRangeChange"
              />
            </div>
            <p class="stats-freshness tabular-nums">
              <AppIcon name="clock" :size="13" class="stats-freshness-icon" />
              <span class="stats-freshness-text">
                <span class="stats-freshness-part">
                  <span>{{ freshnessAsOf }}</span>
                  <span class="stats-freshness-sep" aria-hidden="true">·</span>
                </span>
                <span class="stats-freshness-part">{{ freshnessInterval }}</span>
              </span>
            </p>
          </div>

          <div class="stats-kpi-grid">
            <!-- KPI 1: Requests in selected range -->
            <article class="stats-kpi-card">
              <div class="stats-kpi-head">
                <span class="stats-kpi-label">{{ t('stats.kpi.periodRequests') }}</span>
                <span class="stats-kpi-range-tag">{{ activeRangeLabel }}</span>
              </div>
              <p class="stats-kpi-value tabular-nums">
                {{
                  usageSummary
                    ? formatInteger(usageSummary.total_requests, locale)
                    : '—'
                }}
              </p>
              <div class="stats-kpi-foot">
                <template v-if="periodDeltaText">
                  <span
                    class="stats-kpi-delta tabular-nums"
                    :class="periodDeltaClass"
                    :title="periodDeltaComparison || undefined"
                    :aria-describedby="periodDeltaComparison ? 'stats-kpi-delta-desc' : undefined"
                  >
                    <template v-if="locale === 'zh-CN'">
                      <span class="stats-kpi-delta-label">{{ t('stats.kpi.vsPreviousShort') }}</span>
                      <span class="stats-kpi-delta-num">{{ periodDeltaText }}</span>
                    </template>
                    <template v-else>
                      <span class="stats-kpi-delta-num">{{ periodDeltaText }}</span>
                      <span class="stats-kpi-delta-label">{{ t('stats.kpi.vsPreviousShort') }}</span>
                    </template>
                  </span>
                  <span
                    v-if="periodDeltaComparison"
                    id="stats-kpi-delta-desc"
                    class="sr-only"
                  >
                    {{ periodDeltaComparison }}
                  </span>
                </template>
                <p v-else-if="!hasUsageSummary" class="stats-kpi-sub">
                  {{ payload.usage.enabled ? t('stats.collectingTitle') : t('stats.disabledTitle') }}
                </p>
              </div>
            </article>

            <!-- KPI 2: Today's requests -->
            <article class="stats-kpi-card">
              <div class="stats-kpi-head">
                <span class="stats-kpi-label">{{ t('stats.kpi.todayRequests') }}</span>
              </div>
              <p class="stats-kpi-value tabular-nums">
                {{
                  payload.usage.enabled
                    ? formatInteger(payload.usage.today_requests, locale)
                    : '—'
                }}
              </p>
              <p class="stats-kpi-sub">{{ t('stats.kpi.todaySub') }}</p>
            </article>

            <!-- KPI 3: Dictionary entries + core pool -->
            <article class="stats-kpi-card">
              <div class="stats-kpi-head">
                <span class="stats-kpi-label">{{ t('stats.kpi.wordCount') }}</span>
              </div>
              <p class="stats-kpi-value tabular-nums">
                {{ formatInteger(payload.corpus.word_count, locale) }}
              </p>
              <p class="stats-kpi-sub tabular-nums">
                {{
                  t('stats.kpi.corePoolSub', {
                    count: formatInteger(payload.corpus.daily_pool_word_count, locale),
                  })
                }}
              </p>
            </article>

            <!-- KPI 4: Daily editions published + examples -->
            <article class="stats-kpi-card">
              <div class="stats-kpi-head">
                <span class="stats-kpi-label">{{ t('stats.kpi.editionsTotal') }}</span>
              </div>
              <p class="stats-kpi-value tabular-nums">
                {{
                  payload.editions !== null
                    ? formatInteger(payload.editions.total, locale)
                    : '—'
                }}
              </p>
              <p class="stats-kpi-sub tabular-nums">
                {{
                  t('stats.kpi.examplesSub', {
                    count: formatInteger(payload.corpus.example_count, locale),
                  })
                }}
              </p>
            </article>
          </div>
        </section>

        <!-- 02 Traffic -->
        <section
          id="stats-traffic"
          ref="trafficSectionRef"
          class="doc-section"
          aria-labelledby="stats-traffic-title"
        >
          <div class="doc-section-head">
            <div>
              <div class="stats-section-title-row">
                <h2 id="stats-traffic-title" class="doc-section-title">
                  {{ t('stats.section.traffic') }}
                </h2>
                <span class="stats-range-badge">{{ activeRangeLabel }}</span>
              </div>
              <p class="doc-lead">{{ t('stats.section.trafficHint') }}</p>
            </div>
          </div>

          <div
            v-if="!hasUsageSummary || !usageSummary"
            class="empty-state-card stats-unavailable-card"
            role="status"
          >
            <span class="empty-state-medallion" aria-hidden="true">
              <AppIcon name="activity" :size="20" class="empty-state-icon" />
            </span>
            <p class="stats-unavailable-title">{{ usageUnavailableTitle }}</p>
            <p class="empty-state-text">{{ usageUnavailableBody }}</p>
          </div>

          <template v-else>
            <article class="stats-panel">
              <div class="stats-panel-head">
                <h3 class="stats-panel-title">{{ t('stats.chart.trendTitle') }}</h3>
                <span class="stats-panel-sub">
                  {{
                    usageSummary.granularity === 'hour'
                      ? t('stats.chart.trendGranularityHour')
                      : t('stats.chart.trendGranularityDay')
                  }}
                </span>
              </div>
              <TrendChart
                :series="usageSummary.series"
                :granularity="usageSummary.granularity"
                :timezone="usageSummary.timezone"
              />
            </article>

            <article class="stats-panel">
              <div class="stats-panel-head">
                <h3 class="stats-panel-title">{{ t('stats.chart.hourTitle') }}</h3>
                <span class="stats-panel-sub">{{ t('stats.chart.hourSubtitle') }}</span>
              </div>
              <HourOfDayChart
                :hours="usageSummary.hour_of_day"
                :in-progress-hour="hourChartInProgressHour"
              />
            </article>

            <div class="stats-two-col">
              <article class="stats-panel">
                <div class="stats-panel-head">
                  <h3 class="stats-panel-title">{{ t('stats.panel.byEndpoint') }}</h3>
                </div>
                <RankedBarList
                  :items="endpointItems"
                  :show-percent="true"
                  :total="usageSummary.total_requests"
                  :aria-label="t('stats.panel.byEndpoint')"
                  :empty-text="t('stats.emptyUsage')"
                  tone="accent"
                />
              </article>

              <article class="stats-panel">
                <div class="stats-panel-head">
                  <h3 class="stats-panel-title">{{ t('stats.panel.byFormat') }}</h3>
                </div>
                <RankedBarList
                  :items="formatItems"
                  :show-percent="true"
                  :total="usageSummary.total_requests"
                  :aria-label="t('stats.panel.byFormat')"
                  :empty-text="t('stats.emptyUsage')"
                  tone="tech"
                />
              </article>
            </div>
          </template>
        </section>

        <!-- 03 Popular -->
        <section
          id="stats-popular"
          ref="popularSectionRef"
          class="doc-section"
          aria-labelledby="stats-popular-title"
        >
          <div class="doc-section-head">
            <div>
              <div class="stats-section-title-row">
                <h2 id="stats-popular-title" class="doc-section-title">
                  {{ t('stats.section.popular') }}
                </h2>
                <span class="stats-range-badge">{{ activeRangeLabel }}</span>
              </div>
              <p class="doc-lead">{{ t('stats.section.popularHint') }}</p>
            </div>
          </div>

          <div
            v-if="!hasUsageSummary || !usageSummary"
            class="empty-state-card stats-unavailable-card"
            role="status"
          >
            <span class="empty-state-medallion" aria-hidden="true">
              <AppIcon name="flame" :size="20" class="empty-state-icon" />
            </span>
            <p class="stats-unavailable-title">{{ usageUnavailableTitle }}</p>
            <p class="empty-state-text">{{ usageUnavailableBody }}</p>
          </div>

          <div v-else class="stats-popular-grid">
            <article class="stats-panel">
              <div class="stats-panel-head">
                <h3 class="stats-panel-title">{{ t('stats.panel.hotWords') }}</h3>
              </div>
              <RankedBarList
                :items="hotWordItems"
                :headword="true"
                :interactive="true"
                :aria-label="t('stats.panel.hotWords')"
                :empty-text="t('stats.emptyPopular')"
                tone="literary"
                @select="(word) => emit('lookup-word', word)"
              />
            </article>

            <div class="stats-popular-filters">
              <article class="stats-panel">
                <div class="stats-panel-head">
                  <h3 class="stats-panel-title">{{ t('stats.panel.hotCefr') }}</h3>
                </div>
                <RankedBarList
                  :items="hotCefrItems"
                  :interactive="true"
                  :aria-label="t('stats.panel.hotCefr')"
                  :empty-text="t('stats.emptyPopular')"
                  tone="accent"
                  @select="(cefr) => emit('explore-filter', {cefr})"
                />
              </article>

              <article class="stats-panel">
                <div class="stats-panel-head">
                  <h3 class="stats-panel-title">{{ t('stats.panel.hotTags') }}</h3>
                </div>
                <RankedBarList
                  :items="hotTagItems"
                  :interactive="true"
                  :aria-label="t('stats.panel.hotTags')"
                  :empty-text="t('stats.emptyPopular')"
                  tone="tech"
                  @select="(tag) => emit('explore-filter', {tag})"
                />
              </article>
            </div>
          </div>
        </section>

        <!-- 04 Corpus -->
        <section
          id="stats-corpus"
          ref="corpusSectionRef"
          class="doc-section"
          aria-labelledby="stats-corpus-title"
        >
          <div class="doc-section-head">
            <div>
              <h2 id="stats-corpus-title" class="doc-section-title">
                {{ t('stats.section.corpus') }}
              </h2>
              <p class="doc-lead">{{ corpusLeadText }}</p>
            </div>
          </div>

          <article class="stats-panel">
            <div class="stats-panel-head">
              <h3 class="stats-panel-title">{{ t('stats.panel.cefrDist') }}</h3>
            </div>
            <SegmentedBar
              :items="corpusCefrItems"
              palette="cefr"
              :interactive="true"
              :aria-label="t('stats.panel.cefrDist')"
              @select="(cefr) => emit('explore-filter', {cefr})"
            />
          </article>

          <div class="stats-corpus-grid">
            <div class="stats-corpus-col">
              <article class="stats-panel">
                <div class="stats-panel-head">
                  <h3 class="stats-panel-title">{{ t('stats.panel.tagsDist') }}</h3>
                </div>
                <RankedBarList
                  :items="corpusTagItems"
                  :interactive="true"
                  :show-percent="true"
                  :total="payload.corpus.word_count"
                  :aria-label="t('stats.panel.tagsDist')"
                  tone="accent"
                  @select="(tag) => emit('explore-filter', {tag})"
                />
              </article>

              <article class="stats-panel">
                <div class="stats-panel-head">
                  <h3 class="stats-panel-title">{{ t('stats.panel.quoteCategories') }}</h3>
                  <span class="stats-panel-sub tabular-nums">
                    {{
                      t('stats.corpus.quotesTotal', {
                        count: formatInteger(payload.corpus.quote_count, locale),
                      })
                    }}
                  </span>
                </div>
                <SegmentedBar
                  :items="corpusQuoteCategoryItems"
                  palette="categorical"
                  :interactive="false"
                  :aria-label="t('stats.panel.quoteCategories')"
                />
              </article>
            </div>

            <div class="stats-corpus-col">
              <article class="stats-panel">
                <div class="stats-panel-head">
                  <h3 class="stats-panel-title">{{ t('stats.panel.posDist') }}</h3>
                </div>
                <RankedBarList
                  :items="corpusPosItems"
                  :show-percent="true"
                  :aria-label="t('stats.panel.posDist')"
                  tone="tech"
                />
              </article>

              <article class="stats-panel">
                <div class="stats-panel-head">
                  <h3 class="stats-panel-title">{{ t('stats.panel.ngslTiers') }}</h3>
                </div>
                <SegmentedBar
                  :items="corpusNgslItems"
                  palette="categorical"
                  :interactive="false"
                  :aria-label="t('stats.panel.ngslTiers')"
                />
              </article>

              <article class="stats-panel">
                <div class="stats-panel-head">
                  <h3 class="stats-panel-title">{{ t('stats.panel.wordLength') }}</h3>
                </div>
                <SegmentedBar
                  :items="corpusLengthItems"
                  palette="categorical"
                  :interactive="false"
                  :aria-label="t('stats.panel.wordLength')"
                />
              </article>

              <article class="stats-panel">
                <div class="stats-panel-head">
                  <h3 class="stats-panel-title">{{ t('stats.panel.collinsStars') }}</h3>
                </div>
                <SegmentedBar
                  :items="corpusCollinsItems"
                  palette="categorical"
                  :interactive="false"
                  :aria-label="t('stats.panel.collinsStars')"
                />
              </article>
            </div>
          </div>
        </section>

        <!-- 05 Almanac & Methodology -->
        <section
          id="stats-almanac"
          ref="almanacSectionRef"
          class="doc-section"
          aria-labelledby="stats-almanac-title"
        >
          <div class="doc-section-head">
            <div>
              <h2 id="stats-almanac-title" class="doc-section-title">
                {{ t('stats.section.methodology') }}
              </h2>
            </div>
          </div>

          <article class="stats-panel">
            <div class="stats-panel-head">
              <h3 class="stats-panel-title">{{ t('stats.panel.recentEditions') }}</h3>
              <span v-if="editionsSummaryText" class="stats-panel-sub tabular-nums">
                {{ editionsSummaryText }}
              </span>
            </div>

            <p
              v-if="payload.editions === null"
              class="stats-empty-note"
              role="status"
            >
              {{ t('stats.emptyEditions') }}
            </p>
            <p
              v-else-if="payload.editions.recent.length === 0"
              class="stats-empty-note"
              role="status"
            >
              {{ t('stats.editions.summaryZero') }}
            </p>
            <ol v-else class="stats-edition-strip">
              <li
                v-for="item in payload.editions.recent"
                :key="item.date"
                class="stats-edition-item"
              >
                <button
                  type="button"
                  class="stats-edition-card"
                  :aria-label="editionCardAriaLabel(item)"
                  @click="emit('open-edition', item.date)"
                >
                  <span class="stats-edition-top">
                    <span class="stats-edition-date tabular-nums">{{ item.date }}</span>
                    <span
                      v-if="item.cefr"
                      class="meta-badge meta-badge-cefr stats-edition-cefr"
                      :data-cefr="item.cefr"
                    >
                      {{ item.cefr }}
                    </span>
                  </span>
                  <span class="stats-edition-word">{{ item.word }}</span>
                </button>
              </li>
            </ol>
          </article>

          <aside class="bookplate stats-methodology" :aria-label="t('stats.method.title')">
            <div class="bookplate-frame">
              <div class="stats-methodology-head">
                <h3 class="stats-methodology-title">
                  <AppIcon name="info" :size="15" />
                  <span>{{ t('stats.method.title') }}</span>
                </h3>
                <span v-if="formattedSince" class="stats-methodology-since tabular-nums">
                  {{ t('stats.since', {time: formattedSince}) }}
                </span>
              </div>

              <ul class="stats-methodology-list">
                <li>{{ t('stats.method.counting') }}</li>
                <li>{{ t('stats.method.caching') }}</li>
                <li>{{ t('stats.method.privacy') }}</li>
                <li>{{ t('stats.method.thresholds') }}</li>
                <li>{{ t('stats.method.comparison') }}</li>
                <li>{{ t('stats.method.approx', {interval: refreshIntervalText}) }}</li>
              </ul>

              <div class="stats-methodology-foot">
                <a
                  class="stats-api-link"
                  href="/api/v1/stats"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <span>{{ t('stats.method.apiLink') }}</span>
                  <AppIcon name="external" :size="13" />
                </a>
              </div>
            </div>
          </aside>
        </section>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import '../styles/stats.css';

import {useIntersectionObserver} from '@vueuse/core';
import {computed, nextTick, onMounted, onUnmounted, ref, watch} from 'vue';
import {
  computePercentChange,
  extractLocalHour,
  formatComparisonWindow,
  formatInteger,
  formatPercentChange,
  formatTimestamp,
} from '../composables/format';
import {useI18n, type MessageKey} from '../composables/i18n';
import {useStats} from '../composables/stats';
import {
  DEFAULT_STATS_RANGE,
  type StatsEndpointName,
  type StatsFormatName,
  type StatsRange,
  type StatsRecentEdition,
} from '../types';
import AppIcon from './AppIcon.vue';
import HourOfDayChart from './stats/HourOfDayChart.vue';
import RangeSelect from './stats/RangeSelect.vue';
import RankedBarList, {type RankedBarItem} from './stats/RankedBarList.vue';
import SegmentedBar, {type SegmentedBarItem} from './stats/SegmentedBar.vue';
import StatsSkeleton from './stats/StatsSkeleton.vue';
import TrendChart from './stats/TrendChart.vue';

const props = withDefaults(
  defineProps<{
    /** Initial range parsed by `App.vue` from the URL (defaults to `'7d'`). */
    initialRange?: StatsRange;
  }>(),
  {
    initialRange: DEFAULT_STATS_RANGE,
  },
);

const emit = defineEmits<{
  'range-change': [range: StatsRange];
  'lookup-word': [word: string];
  'open-edition': [date: string];
  'explore-filter': [filter: {cefr?: string; tag?: string}];
}>();

const TOC_ITEMS: ReadonlyArray<{id: string; labelKey: MessageKey}> = [
  {id: 'stats-overview', labelKey: 'stats.toc.overview'},
  {id: 'stats-traffic', labelKey: 'stats.toc.traffic'},
  {id: 'stats-popular', labelKey: 'stats.toc.popular'},
  {id: 'stats-corpus', labelKey: 'stats.toc.corpus'},
  {id: 'stats-almanac', labelKey: 'stats.toc.almanac'},
];

const RANGE_LABEL_KEYS: Record<StatsRange, MessageKey> = {
  '24h': 'stats.range.24h',
  '3d': 'stats.range.3d',
  '7d': 'stats.range.7d',
  '14d': 'stats.range.14d',
  '30d': 'stats.range.30d',
  '90d': 'stats.range.90d',
  '180d': 'stats.range.180d',
  '1y': 'stats.range.1y',
  today: 'stats.range.today',
  week: 'stats.range.week',
  month: 'stats.range.month',
  year: 'stats.range.year',
};

const ENDPOINT_LABEL_KEYS: Record<StatsEndpointName, MessageKey> = {
  daily: 'stats.endpoint.daily',
  daily_history: 'stats.endpoint.daily_history',
  daily_calendar: 'stats.endpoint.daily_calendar',
  random_words: 'stats.endpoint.random_words',
  random_quotes: 'stats.endpoint.random_quotes',
  dictionary_search: 'stats.endpoint.dictionary_search',
  dictionary_lookup: 'stats.endpoint.dictionary_lookup',
};

const FORMAT_LABEL_KEYS: Record<StatsFormatName, MessageKey> = {
  json: 'stats.format.json',
  text: 'stats.format.text',
  csv: 'stats.format.csv',
  xml: 'stats.format.xml',
  yaml: 'stats.format.yaml',
  markdown: 'stats.format.markdown',
  svg: 'stats.format.svg',
  js: 'stats.format.js',
};

const CEFR_ORDER: Readonly<Record<string, number>> = {
  A1: 0,
  A2: 1,
  B1: 2,
  B2: 3,
  C1: 4,
  C2: 5,
};

const LENGTH_BUCKET_ORDER: Readonly<Record<string, number>> = {
  '1-4': 0,
  '5-8': 1,
  '9-12': 2,
  '13+': 3,
};

const {locale, t} = useI18n();
const stats = useStats(props.initialRange);

const activeSection = ref<string>('stats-overview');
const tocNavRef = ref<HTMLElement | null>(null);
const tocCanScrollLeft = ref<boolean>(false);
const tocCanScrollRight = ref<boolean>(false);
const overviewSectionRef = ref<HTMLElement | null>(null);
const trafficSectionRef = ref<HTMLElement | null>(null);
const popularSectionRef = ref<HTMLElement | null>(null);
const corpusSectionRef = ref<HTMLElement | null>(null);
const almanacSectionRef = ref<HTMLElement | null>(null);
let wasAtPageBottom = false;

const sectionTargets = computed<HTMLElement[]>(() =>
  [
    overviewSectionRef.value,
    trafficSectionRef.value,
    popularSectionRef.value,
    corpusSectionRef.value,
    almanacSectionRef.value,
  ].filter((el): el is HTMLElement => el !== null),
);

useIntersectionObserver(
  sectionTargets,
  (entries) => {
    if (wasAtPageBottom) {
      return;
    }
    for (const entry of entries) {
      if (entry.isIntersecting && entry.target.id) {
        activeSection.value = entry.target.id;
      }
    }
  },
  {rootMargin: '-20% 0px -65% 0px'},
);

watch(
  () => props.initialRange,
  (next) => {
    if (next !== stats.range.value) {
      void switchRange(next, false);
    }
  },
);

const payload = computed(() => stats.data.value);
const isUpdating = computed<boolean>(
  () => stats.loading.value && stats.data.value !== null,
);
const usageSummary = computed(() => {
  const data = payload.value;
  if (!data || !data.usage.enabled) {
    return null;
  }
  return data.usage.summary;
});
const hasUsageSummary = computed<boolean>(() => usageSummary.value !== null);

const displayedRange = computed<StatsRange>(
  () => usageSummary.value?.range ?? stats.loadedRange.value ?? stats.range.value,
);

const activeRangeLabel = computed<string>(() =>
  t(RANGE_LABEL_KEYS[displayedRange.value]),
);

const switchErrorText = computed<string>(() => {
  if (!stats.error.value) {
    return '';
  }
  const detail = stats.errorMessage.value;
  const failed = stats.failedRange.value;
  if (failed && payload.value) {
    return t('stats.error.rangeSwitchFailed', {
      range: t(RANGE_LABEL_KEYS[failed]),
      detail,
    });
  }
  return detail;
});

const effectiveTimezone = computed<string>(
  () =>
    stats.meta.value?.server_timezone ||
    payload.value?.usage.summary?.timezone ||
    'UTC',
);

const hourChartInProgressHour = computed<number | null>(() => {
  const summary = usageSummary.value;
  if (!summary || (summary.range !== 'today' && summary.range !== '24h')) {
    return null;
  }
  return extractLocalHour(summary.end, effectiveTimezone.value);
});

const refreshIntervalSeconds = computed<number>(() => {
  const raw = payload.value?.usage.refresh_interval_seconds;
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 300;
});

const freshnessAsOf = computed<string>(() => {
  const data = payload.value;
  if (!data) {
    return '';
  }
  const time = formatTimestamp(
    data.usage.generated_at,
    locale.value,
    effectiveTimezone.value,
  );
  return t('stats.freshnessAsOf', {
    time,
    tz: effectiveTimezone.value,
  });
});

const freshnessInterval = computed<string>(() => {
  const seconds = refreshIntervalSeconds.value;
  if (seconds >= 60) {
    return t('stats.freshnessIntervalMinutes', {
      minutes: Math.max(1, Math.round(seconds / 60)),
    });
  }
  return t('stats.freshnessIntervalSeconds', {seconds});
});

const refreshIntervalText = computed<string>(() => {
  const seconds = refreshIntervalSeconds.value;
  if (seconds >= 60) {
    return t('stats.method.intervalMinutes', {
      n: Math.max(1, Math.round(seconds / 60)),
    });
  }
  return t('stats.method.intervalSeconds', {n: seconds});
});

const periodDeltaRaw = computed<number | null>(() => {
  const summary = usageSummary.value;
  if (
    !summary ||
    summary.previous_total_requests === null ||
    summary.previous_total_requests <= 0
  ) {
    return null;
  }
  return computePercentChange(
    summary.total_requests,
    summary.previous_total_requests,
  );
});

const periodDeltaText = computed<string | null>(() => {
  const summary = usageSummary.value;
  if (
    !summary ||
    summary.previous_total_requests === null ||
    summary.previous_total_requests <= 0
  ) {
    return null;
  }
  return formatPercentChange(
    summary.total_requests,
    summary.previous_total_requests,
    locale.value,
  );
});

const periodDeltaClass = computed<string>(() => {
  const raw = periodDeltaRaw.value;
  if (raw === null || raw === 0) {
    return 'is-flat';
  }
  return raw > 0 ? 'is-up' : 'is-down';
});

const periodDeltaComparison = computed<string>(() => {
  const summary = usageSummary.value;
  if (!summary || !periodDeltaText.value) {
    return '';
  }
  const formatted = formatComparisonWindow(
    summary.previous_start,
    summary.previous_end,
    locale.value,
    effectiveTimezone.value,
    summary.end,
  );
  return formatted ? t('stats.kpi.compareRange', {range: formatted}) : '';
});

const usageUnavailableTitle = computed<string>(() =>
  payload.value?.usage.enabled === false
    ? t('stats.disabledTitle')
    : t('stats.collectingTitle'),
);

const usageUnavailableBody = computed<string>(() =>
  payload.value?.usage.enabled === false
    ? t('stats.disabledBody')
    : t('stats.collectingBody'),
);

function translateEndpoint(name: string): string {
  const key = ENDPOINT_LABEL_KEYS[name as StatsEndpointName];
  return key ? t(key) : name;
}

function translateFormat(name: string): string {
  const key = FORMAT_LABEL_KEYS[name as StatsFormatName];
  return key ? t(key) : name.toUpperCase();
}

const endpointItems = computed<RankedBarItem[]>(() =>
  (usageSummary.value?.by_endpoint ?? []).map((item) => ({
    name: item.name,
    label: translateEndpoint(item.name),
    count: item.count,
    hint: item.name,
  })),
);

const formatItems = computed<RankedBarItem[]>(() =>
  (usageSummary.value?.by_format ?? []).map((item) => ({
    name: item.name,
    label: translateFormat(item.name),
    count: item.count,
  })),
);

const hotWordItems = computed<RankedBarItem[]>(() =>
  (usageSummary.value?.hot_words ?? []).map((item) => ({
    name: item.name,
    count: item.count,
    cefr: item.cefr,
    hint: t('stats.action.lookupWord', {word: item.name}),
  })),
);

const hotCefrItems = computed<RankedBarItem[]>(() =>
  (usageSummary.value?.hot_filters.cefr ?? []).map((item) => ({
    name: item.name,
    label: `CEFR ${item.name}`,
    count: item.count,
    cefr: item.name,
    hint: t('stats.action.filterBy', {label: `CEFR ${item.name}`}),
  })),
);

const hotTagItems = computed<RankedBarItem[]>(() =>
  (usageSummary.value?.hot_filters.tags ?? []).map((item) => ({
    name: item.name,
    label: item.name.toUpperCase(),
    count: item.count,
    hint: t('stats.action.filterBy', {label: item.name}),
  })),
);

const formattedCorpusUpdatedAt = computed<string>(() => {
  const updated = payload.value?.corpus.updated_at?.trim();
  if (!updated) {
    return '';
  }
  return formatTimestamp(updated, locale.value, effectiveTimezone.value);
});

const corpusLeadText = computed<string>(() => {
  const version = payload.value?.corpus.dataset_version;
  if (version === undefined) {
    return '';
  }
  return formattedCorpusUpdatedAt.value
    ? t('stats.section.corpusHint', {
        version,
        updatedAt: formattedCorpusUpdatedAt.value,
      })
    : t('stats.section.corpusHintNoDate', {version});
});

const corpusCefrItems = computed<SegmentedBarItem[]>(() =>
  [...(payload.value?.corpus.cefr_levels ?? [])]
    .sort((a, b) => {
      const oa = CEFR_ORDER[a.name.toUpperCase()] ?? 99;
      const ob = CEFR_ORDER[b.name.toUpperCase()] ?? 99;
      return oa - ob || a.name.localeCompare(b.name);
    })
    .map((item) => ({name: item.name, count: item.count})),
);

const corpusTagItems = computed<RankedBarItem[]>(() =>
  (payload.value?.corpus.tags ?? []).map((item) => ({
    name: item.name,
    label: item.name.toUpperCase(),
    count: item.count,
    hint: t('stats.action.filterBy', {label: item.name}),
  })),
);

const corpusPosItems = computed<RankedBarItem[]>(() =>
  (payload.value?.corpus.pos_list ?? []).map((item) => ({
    name: item.name,
    label: `${item.name}.`,
    count: item.count,
  })),
);

const corpusNgslItems = computed<SegmentedBarItem[]>(() =>
  (payload.value?.corpus.ngsl_tiers ?? []).map((item) => ({
    name: item.name,
    label:
      item.name.toLowerCase() === 'unlisted'
        ? t('stats.ngsl.unlisted')
        : item.name,
    count: item.count,
  })),
);

const corpusLengthItems = computed<SegmentedBarItem[]>(() =>
  [...(payload.value?.corpus.word_length_buckets ?? [])]
    .sort((a, b) => {
      const oa = LENGTH_BUCKET_ORDER[a.name] ?? 99;
      const ob = LENGTH_BUCKET_ORDER[b.name] ?? 99;
      return oa - ob || a.name.localeCompare(b.name);
    })
    .map((item) => ({name: item.name, count: item.count})),
);

const corpusCollinsItems = computed<SegmentedBarItem[]>(() =>
  [...(payload.value?.corpus.collins_stars ?? [])]
    .sort((a, b) => Number(b.name) - Number(a.name))
    .map((item) => ({
      name: item.name,
      label:
        item.name === '0'
          ? t('stats.collins.unrated')
          : t('stats.collins.star', {n: item.name}),
      count: item.count,
    })),
);

const corpusQuoteCategoryItems = computed<SegmentedBarItem[]>(() =>
  (payload.value?.corpus.quote_categories ?? []).map((item) => ({
    name: item.name,
    count: item.count,
  })),
);

const editionsSummaryText = computed<string>(() => {
  const editions = payload.value?.editions;
  if (!editions) {
    return '';
  }
  if (editions.total === 0) {
    return t('stats.editions.summaryZero');
  }
  if (editions.first_date && editions.latest_date) {
    return t('stats.editions.summary', {
      total: formatInteger(editions.total, locale.value),
      first: editions.first_date,
      latest: editions.latest_date,
    });
  }
  return formatInteger(editions.total, locale.value);
});

const formattedSince = computed<string>(() => {
  const since = payload.value?.usage.since;
  if (!since) {
    return '';
  }
  return formatTimestamp(since, locale.value, effectiveTimezone.value);
});

function editionCardAriaLabel(item: StatsRecentEdition): string {
  if (item.cefr) {
    return t('stats.action.openEditionWithCefr', {
      date: item.date,
      word: item.word,
      cefr: item.cefr,
    });
  }
  return t('stats.action.openEdition', {
    date: item.date,
    word: item.word,
  });
}

async function switchRange(next: StatsRange, emitInitial: boolean): Promise<void> {
  if (emitInitial) {
    emit('range-change', next);
  }
  await stats.setRange(next);
  if (stats.failedRange.value === next && stats.range.value !== next) {
    emit('range-change', stats.range.value);
  }
}

function onRangeChange(next: StatsRange): void {
  if (next === stats.range.value) {
    return;
  }
  void switchRange(next, true);
}

async function onRetry(): Promise<void> {
  const target = stats.failedRange.value ?? stats.range.value;
  await stats.retry();
  if (stats.error.value === null && stats.range.value === target) {
    emit('range-change', stats.range.value);
  }
}

function updateTocScrollHints(): void {
  const nav = tocNavRef.value;
  if (!nav) {
    tocCanScrollLeft.value = false;
    tocCanScrollRight.value = false;
    return;
  }
  const maxScroll = nav.scrollWidth - nav.clientWidth;
  if (maxScroll <= 1) {
    tocCanScrollLeft.value = false;
    tocCanScrollRight.value = false;
    return;
  }
  tocCanScrollLeft.value = nav.scrollLeft > 2;
  tocCanScrollRight.value = nav.scrollLeft < maxScroll - 2;
}

function scrollActiveTocPillIntoView(sectionId: string): void {
  const nav = tocNavRef.value;
  if (!nav || nav.scrollWidth <= nav.clientWidth + 1) {
    return;
  }
  const activeLink = nav.querySelector<HTMLElement>(`a[href="#${sectionId}"]`);
  if (!activeLink) {
    return;
  }
  const padding = 28;
  const linkLeft = activeLink.offsetLeft;
  const linkRight = linkLeft + activeLink.offsetWidth;
  let nextLeft = nav.scrollLeft;
  if (linkLeft < nav.scrollLeft + padding) {
    nextLeft = Math.max(0, linkLeft - padding);
  } else if (linkRight > nav.scrollLeft + nav.clientWidth - padding) {
    nextLeft = Math.min(
      nav.scrollWidth - nav.clientWidth,
      linkRight - nav.clientWidth + padding,
    );
  } else {
    return;
  }
  if (typeof nav.scrollTo === 'function') {
    nav.scrollTo({
      left: nextLeft,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  } else {
    nav.scrollLeft = nextLeft;
  }
  updateTocScrollHints();
}

watch(activeSection, (sectionId) => {
  scrollActiveTocPillIntoView(sectionId);
});

watch([payload, locale], () => {
  void nextTick(updateTocScrollHints);
});

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function scrollToSection(id: string): void {
  activeSection.value = id;
  const el = document.getElementById(id);
  if (el && typeof el.scrollIntoView === 'function') {
    el.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'start',
    });
  }
}

function onWindowScroll(): void {
  const lastItem = TOC_ITEMS[TOC_ITEMS.length - 1];
  if (!lastItem) {
    return;
  }
  const docEl = document.documentElement;
  const scrollTop = window.scrollY ?? docEl.scrollTop;
  const viewportHeight = window.innerHeight || docEl.clientHeight;
  const scrollHeight = docEl.scrollHeight;
  const atBottom =
    scrollTop > 0 &&
    scrollHeight > viewportHeight &&
    scrollTop + viewportHeight >= scrollHeight - 24;

  if (atBottom) {
    wasAtPageBottom = true;
    activeSection.value = lastItem.id;
    return;
  }
  if (wasAtPageBottom) {
    wasAtPageBottom = false;
    const threshold = viewportHeight * 0.35;
    let current = TOC_ITEMS[0]?.id ?? 'stats-overview';
    for (const item of TOC_ITEMS) {
      const el = document.getElementById(item.id);
      if (el && el.getBoundingClientRect().top <= threshold) {
        current = item.id;
      }
    }
    activeSection.value = current;
  }
}

onMounted(() => {
  window.addEventListener('scroll', onWindowScroll, {passive: true});
  window.addEventListener('resize', updateTocScrollHints, {passive: true});
  void nextTick(updateTocScrollHints);
});

onUnmounted(() => {
  window.removeEventListener('scroll', onWindowScroll);
  window.removeEventListener('resize', updateTocScrollHints);
});
</script>
