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
      <button
        ref="initialRetryBtnRef"
        type="button"
        class="btn btn-primary"
        @keydown="guardBusyKeydown($event)"
        @click="onInitialRetry($event)"
      >
        {{ t('stats.retry') }}
      </button>
    </div>

    <!-- Statistics and corpus charts -->
    <div v-else-if="payload" class="stats-workspace">
      <!-- Page header -->
      <header class="stats-masthead">
        <h2 ref="pageTitleRef" class="stats-page-title" tabindex="-1">{{ t('stats.title') }}</h2>
        <p class="stats-freshness tabular-nums">
          {{ updatedAtText }}
        </p>
      </header>

      <!-- Sticky toolbar: section links and 12 range options -->
      <div class="stats-command-bar">
        <nav class="stats-zone-nav" :aria-label="t('stats.tocAria')">
          <a
            v-for="zone in ZONE_NAV_ITEMS"
            :key="zone.id"
            :href="`#${zone.id}`"
            class="stats-zone-pill"
            :class="{'is-active': activeZone === zone.id}"
            :aria-current="activeZone === zone.id ? 'location' : undefined"
            @click.prevent="scrollToSection(zone.id)"
          >
            <span>{{ t(zone.labelKey) }}</span>
          </a>
        </nav>

        <RangeSelect
          :model-value="stats.range.value"
          @update:model-value="onRangeChange"
        />
      </div>

      <!-- Inline alert when a range switch fails while older data remains visible -->
      <div v-if="stats.error.value" class="alert-banner" role="alert">
        <AppIcon name="alert" :size="15" />
        <span>{{ switchErrorText }}</span>
        <button
          ref="inlineRetryBtnRef"
          type="button"
          class="btn-link alert-retry"
          @keydown="guardBusyKeydown($event)"
          @click="onRetry($event)"
        >
          {{ t('stats.retry') }}
        </button>
      </div>

      <!-- Persistence notices (degraded warning or memory-only note) -->
      <div
        v-if="payload.usage.persistence === 'degraded'"
        class="notice-banner stats-degraded-notice"
        role="status"
      >
        <Info class="app-icon" :size="15" :stroke-width="1.85" aria-hidden="true" />
        <span>{{ t('stats.notice.degraded') }}</span>
      </div>
      <div
        v-else-if="payload.usage.enabled && payload.usage.persistence === 'memory'"
        class="notice-banner stats-memory-notice"
        role="status"
      >
        <Info class="app-icon" :size="15" :stroke-width="1.85" aria-hidden="true" />
        <span>{{ t('stats.notice.memory') }}</span>
      </div>

      <!-- =================================================================
           ZONE A: Traffic and filterable top lookups
           ================================================================= -->
      <div
        id="stats-zone-usage"
        ref="usageZoneRef"
        class="stats-zone-dynamic"
        :class="{'is-updating': isUpdating}"
        :aria-busy="isUpdating"
      >
        <div class="stats-zone-progress" aria-hidden="true" />

        <!-- Traffic -->
        <section
          id="stats-overview"
          class="stats-pulse-folio"
          :aria-label="t('stats.section.overview')"
        >
          <!-- Row A1: Four summary cards -->
          <div class="stats-kpi-ribbon">
            <!-- KPI 1: Period Requests + Monotone Area Sparkline -->
            <article class="stats-kpi-card is-dynamic">
              <div class="stats-kpi-head">
                <span class="stats-kpi-label">{{ t('stats.kpi.periodRequests') }}</span>
                <span class="stats-kpi-range-tag">{{ activeRangeLabel }}</span>
              </div>
              <div class="stats-kpi-body-row">
                <p class="stats-kpi-value tabular-nums">
                  {{
                    usageSummary
                      ? formatInteger(usageSummary.total_requests, locale)
                      : '—'
                  }}
                </p>
                <svg
                  v-if="kpiSparkline"
                  class="kpi-micro-sparkline"
                  viewBox="0 0 92 28"
                  aria-hidden="true"
                >
                  <path class="kpi-spark-area" :d="kpiSparkline.areaPath" />
                  <path class="kpi-spark-line" :d="kpiSparkline.linePath" />
                  <circle
                    class="kpi-spark-dot"
                    :cx="kpiSparkline.lastX"
                    :cy="kpiSparkline.lastY"
                    r="2.4"
                  />
                </svg>
              </div>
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
                <p v-else class="stats-kpi-sub">{{ t('stats.kpi.noBaseline') }}</p>
              </div>
            </article>

            <!-- KPI 2: Today's requests and 24 hourly bars -->
            <article class="stats-kpi-card is-dynamic">
              <div class="stats-kpi-head">
                <span class="stats-kpi-label">{{ t('stats.kpi.todayRequests') }}</span>
              </div>
              <div class="stats-kpi-body-row">
                <p class="stats-kpi-value tabular-nums">
                  {{
                    payload.usage.enabled
                      ? formatInteger(payload.usage.today_requests, locale)
                      : '—'
                  }}
                </p>
                <svg
                  v-if="kpiHourBarcode.length > 0"
                  class="kpi-micro-barcode"
                  viewBox="0 0 72 24"
                  aria-hidden="true"
                >
                  <rect
                    v-for="bar in kpiHourBarcode"
                    :key="bar.hour"
                    :x="bar.x"
                    :y="bar.y"
                    width="2"
                    :height="bar.h"
                    rx="1"
                    :class="{
                      'is-peak': bar.isPeak,
                      'is-current': bar.isCurrent,
                    }"
                  />
                </svg>
              </div>
            </article>

            <!-- KPI 3: Dictionary entries and share eligible for the daily word -->
            <article class="stats-kpi-card">
              <div class="stats-kpi-head">
                <span class="stats-kpi-label">{{ t('stats.kpi.wordCount') }}</span>
              </div>
              <div class="stats-kpi-body-row">
                <p class="stats-kpi-value tabular-nums">
                  {{ formatInteger(payload.corpus.word_count, locale) }}
                </p>
                <svg class="kpi-micro-ring" viewBox="0 0 36 36" aria-hidden="true">
                  <circle class="kpi-ring-track" cx="18" cy="18" r="14" pathLength="100" />
                  <circle
                    class="kpi-ring-arc"
                    cx="18"
                    cy="18"
                    r="14"
                    pathLength="100"
                    :stroke-dasharray="`${corePoolRingDash} 100`"
                  />
                </svg>
              </div>
              <p class="stats-kpi-sub tabular-nums">
                {{
                  t('stats.kpi.corePoolSub', {
                    count: formatInteger(payload.corpus.daily_pool_word_count, locale),
                  })
                }}
              </p>
            </article>

            <!-- KPI 4: Bilingual Examples & Quotes -->
            <article class="stats-kpi-card">
              <div class="stats-kpi-head">
                <span class="stats-kpi-label">{{ t('stats.kpi.exampleCount') }}</span>
              </div>
              <div class="stats-kpi-body-row">
                <p class="stats-kpi-value tabular-nums">
                  {{ formatInteger(payload.corpus.example_count, locale) }}
                </p>
              </div>
              <div class="kpi-ratio-pill" aria-hidden="true">
                <span class="kpi-ratio-seg is-examples" :style="{flexGrow: exampleRatioFlex}" />
                <span class="kpi-ratio-seg is-quotes" :style="{flexGrow: quoteRatioFlex}" />
              </div>
              <p class="stats-kpi-sub tabular-nums">
                {{
                  t('stats.kpi.quotesSub', {
                    count: formatInteger(payload.corpus.quote_count, locale),
                  })
                }}
              </p>
            </article>
          </div>

          <!-- Rows A2–A4: Traffic charts -->
          <div id="stats-traffic" class="stats-pulse-body">
            <div
              v-if="!hasUsageSummary || !usageSummary"
              class="empty-state-card stats-unavailable-card"
              role="status"
            >
              <span class="empty-state-medallion" aria-hidden="true">
                <Activity class="app-icon empty-state-icon" :size="20" :stroke-width="1.85" aria-hidden="true" />
              </span>
              <p class="stats-unavailable-title">{{ usageUnavailableTitle }}</p>
              <p class="empty-state-text">{{ usageUnavailableBody }}</p>
            </div>

            <template v-else>
              <!-- 12-column trend chart (area, bars, moving average and table) -->
              <div class="stats-trend-hero">
                <div class="stats-panel-head">
                  <h3 class="stats-panel-title">{{ t('stats.chart.trendTitle') }}</h3>
                </div>
                <TrendChart
                  :series="usageSummary.series"
                  :granularity="usageSummary.granularity"
                  :timezone="usageSummary.timezone"
                />
              </div>

              <!-- Hourly usage, response formats and endpoint counts -->
              <div class="stats-telemetry-triad">
                <!-- Left (7 cols): 4×6 hourly heatmap or 24 hourly bars -->
                <article class="stats-bento-cell is-span-7">
                  <div class="stats-panel-head">
                    <h3 class="stats-panel-title">{{ t('stats.chart.hourTitle') }}</h3>
                  </div>
                  <HourOfDayChart
                    :hours="usageSummary.hour_of_day"
                    :in-progress-hour="hourChartInProgressHour"
                  />
                </article>

                <!-- Right (5 cols): Response format doughnut chart and 2×4 button grid -->
                <article class="stats-bento-cell is-span-5">
                  <div class="stats-panel-head">
                    <h3 class="stats-panel-title">{{ t('stats.panel.byFormat') }}</h3>
                    <button
                      type="button"
                      class="icon-btn stats-table-toggle"
                      :class="{'is-active': formatDonutRef?.showTable}"
                      :aria-pressed="Boolean(formatDonutRef?.showTable)"
                      :aria-label="t('stats.chart.tableToggle')"
                      :title="t('stats.chart.tableToggle')"
                      @click="formatDonutRef?.toggleTable()"
                    >
                      <component
                        :is="formatDonutRef?.showTable ? ChartPie : Table2"
                        class="app-icon"
                        :size="13"
                        :stroke-width="1.85"
                        aria-hidden="true"
                      />
                    </button>
                  </div>
                  <InteractiveDonutChart
                    ref="formatDonutRef"
                    :items="formatDonutItems"
                    :aria-label="t('stats.panel.byFormat')"
                    :empty-text="t('stats.emptyUsage')"
                    :max-slices="5"
                    :mono-labels="true"
                    :hide-toolbar="true"
                  />
                </article>

                <!-- 12-column endpoint chart (bars and ratios for three groups) -->
                <article class="stats-bento-cell is-span-12 stats-endpoint-cell">
                  <div class="stats-panel-head">
                    <h3 class="stats-panel-title">{{ t('stats.panel.byEndpoint') }}</h3>
                  </div>
                  <EndpointDomainChart
                    :items="endpointDomainItems"
                    :aria-label="t('stats.panel.byEndpoint')"
                    :empty-text="t('stats.emptyUsage')"
                  />
                </article>
              </div>
            </template>
          </div>
        </section>

        <!-- Top lookups and filters -->
        <section
          id="stats-popular"
          class="stats-section"
          aria-labelledby="stats-popular-title"
        >
          <div class="stats-section-header">
            <div class="stats-section-title-group">
              <h2 id="stats-popular-title" class="stats-section-heading">
                {{ t('stats.section.popular') }}
              </h2>
            </div>
          </div>

          <div
            v-if="!hasUsageSummary || !usageSummary"
            class="empty-state-card stats-unavailable-card"
            role="status"
          >
            <span class="empty-state-medallion" aria-hidden="true">
              <Flame class="app-icon empty-state-icon" :size="20" :stroke-width="1.85" aria-hidden="true" />
            </span>
            <p class="stats-unavailable-title">{{ usageUnavailableTitle }}</p>
            <p class="empty-state-text">{{ usageUnavailableBody }}</p>
          </div>

          <div v-else class="stats-popular-bento">
            <div class="stats-popular-left">
              <!-- Top lookups: ranks 1–3 as cards, 4–10 as a list with five-dot indicators -->
              <article ref="specimenBoardRef" class="stats-specimen-board">
                <div class="stats-panel-head">
                  <h3 class="stats-panel-title">{{ t('stats.panel.hotWords') }}</h3>
                  <div v-if="selectedRadarCefr" class="specimen-filter-status tabular-nums">
                    <span class="specimen-filter-count">
                      {{ t('stats.radar.matchedWords', {n: matchedHotWordCount}) }}
                    </span>
                    <button
                      type="button"
                      class="specimen-filter-reset"
                      @click="clearRadarCefrFilter"
                    >
                      <span>{{ t('stats.radar.clearFilter', {cefr: selectedRadarCefr}) }}</span>
                      <AppIcon name="x" :size="11" />
                    </button>
                  </div>
                </div>

                <div
                  v-if="hotWordItems.length === 0"
                  class="stats-specimen-empty"
                  role="status"
                >
                  <p class="stats-empty-note">{{ t('stats.emptyPopular') }}</p>
                  <button
                    type="button"
                    class="btn btn-secondary btn-sm"
                    @click="emit('explore-filter', {})"
                  >
                    <AppIcon name="compass" :size="14" />
                    <span>{{ t('stats.action.exploreWords') }}</span>
                  </button>
                </div>

                <template v-else>
                  <ol class="specimen-podium" :aria-label="t('stats.panel.hotWords')">
                    <li
                      v-for="(item, idx) in podiumHotWords"
                      :key="item.name"
                      class="specimen-podium-slot"
                    >
                      <a
                        :href="buildExploreWordHref(item.name)"
                        class="specimen-podium-card ranked-row-btn"
                        :class="{
                          'is-matched': isHotWordMatched(item.cefr),
                          'is-dimmed': selectedRadarCefr !== null && !isHotWordMatched(item.cefr),
                        }"
                        :title="item.hint"
                        @click="onHotWordClick($event, item.name)"
                      >
                        <span class="specimen-podium-top">
                          <span class="specimen-rank-seal tabular-nums">
                            {{ String(idx + 1).padStart(2, '0') }}
                          </span>
                          <span
                            v-if="item.cefr"
                            class="meta-badge meta-badge-cefr ranked-cefr"
                            :data-cefr="item.cefr"
                          >
                            {{ item.cefr }}
                          </span>
                        </span>
                        <span class="specimen-headword">{{ item.name }}</span>
                        <span class="specimen-card-foot">
                          <span class="specimen-count tabular-nums">
                            {{
                              t('stats.action.lookupCount', {
                                count: formatInteger(item.count, locale),
                              })
                            }}
                          </span>
                          <span class="specimen-dots" aria-hidden="true">
                            <span
                              v-for="d in 5"
                              :key="d"
                              class="specimen-dot"
                              :class="{'is-lit': d <= item.intensityDots}"
                            />
                          </span>
                        </span>
                      </a>
                    </li>
                  </ol>

                  <ol
                    v-if="registerHotWords.length > 0"
                    class="specimen-register"
                    :style="{'--register-rows': Math.ceil(registerHotWords.length / 2)}"
                    :start="4"
                  >
                    <li
                      v-for="(item, idx) in registerHotWords"
                      :key="item.name"
                      class="specimen-register-slot"
                    >
                      <a
                        :href="buildExploreWordHref(item.name)"
                        class="specimen-register-row ranked-row-btn"
                        :class="{
                          'is-matched': isHotWordMatched(item.cefr),
                          'is-dimmed': selectedRadarCefr !== null && !isHotWordMatched(item.cefr),
                        }"
                        :title="item.hint"
                        @click="onHotWordClick($event, item.name)"
                      >
                        <span class="specimen-register-rank tabular-nums">
                          {{ String(idx + 4).padStart(2, '0') }}
                        </span>
                        <span class="specimen-register-word">{{ item.name }}</span>
                        <span
                          v-if="item.cefr"
                          class="meta-badge meta-badge-cefr ranked-cefr"
                          :data-cefr="item.cefr"
                        >
                          {{ item.cefr }}
                        </span>

                        <span class="specimen-register-count tabular-nums">
                          {{ formatInteger(item.count, locale) }}
                        </span>
                      </a>
                    </li>
                  </ol>
                </template>
              </article>

              <article v-if="hotTagCapsules.length > 0" class="stats-panel stats-tag-companion">
                <div class="stats-panel-head">
                  <h3 class="stats-panel-title">{{ t('stats.panel.hotTags') }}</h3>
                </div>
                <div class="hot-tag-cloud" role="group" :aria-label="t('stats.panel.hotTags')">
                  <button
                    v-for="tag in hotTagCapsules"
                    :key="tag.name"
                    type="button"
                    class="hot-tag-capsule tabular-nums"
                    :data-heat="tag.heatTier"
                    :title="tag.hint"
                    @click="emit('explore-filter', {tag: tag.name})"
                  >
                    <span class="hot-tag-name">{{ tag.label }}</span>
                    <span class="hot-tag-count">{{ tag.formattedCount }}</span>
                  </button>
                </div>
              </article>
            </div>

            <!-- Six-axis CEFR chart and popular filter buttons coloured by count -->
            <article class="stats-panel stats-filter-companion">
              <div class="stats-panel-head">
                <h3 class="stats-panel-title">{{ t('stats.panel.hotFilters') }}</h3>
              </div>

              <p
                v-if="hotCefrRadarItems.length === 0"
                class="stats-empty-note"
                role="status"
              >
                {{ t('stats.emptyPopular') }}
              </p>

              <div v-else class="stats-filter-groups">
                <div class="stats-filter-group">
                  <span class="stats-filter-group-label">{{ t('stats.panel.hotCefr') }}</span>
                  <CefrRadarChart
                    v-model:selected-cefr="selectedRadarCefr"
                    :items="hotCefrRadarItems"
                    :aria-label="t('stats.panel.hotCefr')"
                    @explore="(cefr) => emit('explore-filter', {cefr})"
                  />
                </div>
              </div>
            </article>
          </div>
        </section>
      </div>

      <!-- =================================================================
           ZONE B: Corpus stats (seven charts in three rows)
           ================================================================= -->
      <section
        id="stats-corpus"
        ref="corpusZoneRef"
        class="stats-section stats-corpus-section"
        aria-labelledby="stats-corpus-title"
      >
        <div class="stats-archival-divider" aria-hidden="true" />

        <div class="stats-section-header">
          <h2 id="stats-corpus-title" class="stats-section-heading">
            {{ t('stats.section.corpus') }}
          </h2>
        </div>

        <!-- Band B1 (6 + 6 cols): CEFR distribution and exam counts -->
        <div class="stats-atlas-band is-two-col">
          <article class="stats-atlas-card">
            <div class="stats-atlas-head">
              <h3 class="stats-panel-title">{{ t('stats.panel.cefrDist') }}</h3>
            </div>
            <CefrDistributionChart
              :items="payload.corpus.cefr_levels"
              :aria-label="t('stats.panel.cefrDist')"
              @select="(cefr) => emit('explore-filter', {cefr})"
            />
          </article>

          <article class="stats-atlas-card">
            <div class="stats-atlas-head">
              <h3 class="stats-panel-title">{{ t('stats.panel.tagsDist') }}</h3>
            </div>
            <ExamSkylineChart
              :items="payload.corpus.tags"
              @select="(tag) => emit('explore-filter', {tag})"
            />
          </article>
        </div>

        <!-- Band B2 (4 + 4 + 4 cols): Part-of-speech chart, 10×10 NGSL grid and Collins ratings -->
        <div class="stats-atlas-band is-three-col">
          <article class="stats-atlas-card">
            <div class="stats-atlas-head">
              <h3 class="stats-panel-title">{{ t('stats.panel.posDist') }}</h3>
            </div>
            <PosPolarRoseChart
              :items="payload.corpus.pos_list"
              :aria-label="t('stats.panel.posDist')"
            />
          </article>

          <article class="stats-atlas-card stats-atlas-card-overflow">
            <div class="stats-panel-head">
              <div
                ref="ngslHelpRef"
                class="stats-title-with-help"
                @mouseenter="onNgslHelpMouseEnter"
                @mouseleave="onNgslHelpMouseLeave"
                @focusout="onNgslHelpFocusOut"
                @keydown.esc="onNgslHelpEscape"
              >
                <h3 class="stats-panel-title">{{ t('stats.panel.ngslTiers') }}</h3>
                <button
                  type="button"
                  class="stats-help-btn"
                  :aria-expanded="ngslHelpOpen"
                  :aria-controls="ngslHelpOpen ? NGSL_HELP_POPOVER_ID : undefined"
                  :aria-describedby="ngslHelpOpen ? NGSL_HELP_POPOVER_ID : undefined"
                  :aria-label="t('stats.ngsl.helpAria')"
                  @pointerdown="onNgslHelpPointerDown"
                  @pointercancel="onNgslHelpPointerCancel"
                  @click="onNgslHelpClick"
                  @focus="onNgslHelpFocus"
                >
                  ?
                </button>
                <Transition name="range-popover">
                  <div
                    v-if="ngslHelpOpen"
                    :id="NGSL_HELP_POPOVER_ID"
                    class="stats-help-popover"
                    role="tooltip"
                  >
                    <ul class="stats-help-list">
                      <li class="stats-help-item">{{ t('stats.ngsl.helpNgsl') }}</li>
                      <li class="stats-help-item">{{ t('stats.ngsl.helpBsl') }}</li>
                      <li class="stats-help-item">{{ t('stats.ngsl.helpTsl') }}</li>
                      <li class="stats-help-item">{{ t('stats.ngsl.helpNawl') }}</li>
                    </ul>
                  </div>
                </Transition>
              </div>
            </div>
            <NgslWaffleChart
              :items="payload.corpus.ngsl_tiers"
              :aria-label="t('stats.panel.ngslTiers')"
            />
          </article>

          <article class="stats-atlas-card">
            <div class="stats-atlas-head">
              <h3 class="stats-panel-title">{{ t('stats.panel.collinsStars') }}</h3>
            </div>
            <CollinsLollipopChart
              :items="payload.corpus.collins_stars"
              :aria-label="t('stats.panel.collinsStars')"
            />
          </article>
        </div>

        <!-- Band B3 (7 + 5 cols): Word lengths and quote categories -->
        <div class="stats-atlas-band is-asymmetric-7-5">
          <article class="stats-atlas-card">
            <div class="stats-atlas-head">
              <h3 class="stats-panel-title">{{ t('stats.panel.wordLength') }}</h3>
            </div>
            <WordLengthRulerChart
              :items="payload.corpus.word_length_buckets"
              :aria-label="t('stats.panel.wordLength')"
            />
          </article>

          <article class="stats-atlas-card">
            <div class="stats-panel-head">
              <h3 class="stats-panel-title">{{ t('stats.panel.quoteCategories') }}</h3>
              <button
                type="button"
                class="icon-btn stats-table-toggle"
                :class="{'is-active': quoteDonutRef?.showTable}"
                :aria-pressed="Boolean(quoteDonutRef?.showTable)"
                :aria-label="t('stats.chart.tableToggle')"
                :title="t('stats.chart.tableToggle')"
                @click="quoteDonutRef?.toggleTable()"
              >
                <component
                  :is="quoteDonutRef?.showTable ? ChartPie : Table2"
                  class="app-icon"
                  :size="13"
                  :stroke-width="1.85"
                  aria-hidden="true"
                />
              </button>
            </div>
            <InteractiveDonutChart
              ref="quoteDonutRef"
              :items="quoteDonutItems"
              :aria-label="t('stats.panel.quoteCategories')"
              :count-label="t('stats.donut.colQuotes')"
              :max-slices="5"
              :hide-toolbar="true"
            />
          </article>
        </div>
      </section>
    </div>
  </section>
</template>

<script setup lang="ts">
import '../styles/stats.css';

import {Activity, ChartPie, Flame, Info, Table2} from '@lucide/vue';
import {onClickOutside, useIntersectionObserver} from '@vueuse/core';
import {computed, nextTick, ref, watch} from 'vue';
import {canonicalExamTag, examTagCodeSuffix} from '../composables/exam_tags';
import {buildExploreWordHref, isPlainPrimaryClick} from '../composables/explore_link';
import {
  guardBusyKeydown,
  injectPageHeadingRef,
  usePendingFocusRestore,
} from '../composables/focus_restore';
import {
  computePercentChange,
  extractLocalHour,
  formatComparisonWindow,
  formatInteger,
  formatPercentChange,
  formatUpdatedYmdHm,
} from '../composables/format';
import {useI18n, type MessageKey} from '../composables/i18n';
import {playWAAPI, scrollToElementById} from '../composables/motion';
import {STATS_RANGE_LABEL_KEYS, useStats} from '../composables/stats';
import {
  computeSparklineGeometry,
  type SparklineGeometry,
} from '../composables/stats_charts';
import {
  DEFAULT_STATS_RANGE,
  type StatsEndpointName,
  type StatsFormatName,
  type StatsRange,
} from '../types';
import AppIcon from './AppIcon.vue';
import CefrDistributionChart from './stats/CefrDistributionChart.vue';
import CefrRadarChart, {type CefrRadarItem} from './stats/CefrRadarChart.vue';
import CollinsLollipopChart from './stats/CollinsLollipopChart.vue';
import EndpointDomainChart, {type EndpointDatum} from './stats/EndpointDomainChart.vue';
import ExamSkylineChart from './stats/ExamSkylineChart.vue';
import HourOfDayChart from './stats/HourOfDayChart.vue';
import InteractiveDonutChart, {type DonutChartDatum} from './stats/InteractiveDonutChart.vue';
import NgslWaffleChart from './stats/NgslWaffleChart.vue';
import PosPolarRoseChart from './stats/PosPolarRoseChart.vue';
import RangeSelect from './stats/RangeSelect.vue';
import StatsSkeleton from './stats/StatsSkeleton.vue';
import TrendChart from './stats/TrendChart.vue';
import WordLengthRulerChart from './stats/WordLengthRulerChart.vue';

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
  'explore-filter': [filter: {cefr?: string; tag?: string}];
}>();

function onHotWordClick(event: MouseEvent, word: string): void {
  if (!isPlainPrimaryClick(event)) {
    return;
  }
  event.preventDefault();
  emit('lookup-word', word);
}

const ZONE_NAV_ITEMS: ReadonlyArray<{id: string; labelKey: MessageKey}> = [
  {id: 'stats-zone-usage', labelKey: 'stats.zone.telemetry'},
  {id: 'stats-corpus', labelKey: 'stats.zone.corpus'},
];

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

const CEFR_DESC_KEYS: Readonly<Record<string, MessageKey>> = {
  A1: 'explore.cefrA1',
  A2: 'explore.cefrA2',
  B1: 'explore.cefrB1',
  B2: 'explore.cefrB2',
  C1: 'explore.cefrC1',
  C2: 'explore.cefrC2',
};

const TAG_FULL_LABEL_KEYS: Readonly<Record<string, MessageKey>> = {
  zk: 'stats.tagFull.zk',
  gk: 'stats.tagFull.gk',
  cet4: 'stats.tagFull.cet4',
  cet6: 'stats.tagFull.cet6',
  ky: 'stats.tagFull.ky',
  ielts: 'stats.tagFull.ielts',
  toefl: 'stats.tagFull.toefl',
  gre: 'stats.tagFull.gre',
  oxford: 'stats.tagFull.oxford',
};

const QUOTE_CAT_KEYS: Readonly<Record<string, MessageKey>> = {
  quote: 'stats.quoteCat.quote',
  proverb: 'stats.quoteCat.proverb',
  idiom: 'stats.quoteCat.idiom',
};

const {locale, t} = useI18n();
const stats = useStats(props.initialRange);

const activeZone = ref<string>('stats-zone-usage');
const formatDonutRef = ref<InstanceType<typeof InteractiveDonutChart> | null>(null);
const quoteDonutRef = ref<InstanceType<typeof InteractiveDonutChart> | null>(null);
const selectedRadarCefr = ref<string | null>(null);
const specimenBoardRef = ref<HTMLElement | null>(null);
const usageZoneRef = ref<HTMLElement | null>(null);
const pageTitleRef = ref<HTMLElement | null>(null);
const initialRetryBtnRef = ref<HTMLButtonElement | null>(null);
const inlineRetryBtnRef = ref<HTMLButtonElement | null>(null);
const pageHeadingRef = injectPageHeadingRef();
const retryFocus = usePendingFocusRestore();

function clearRadarCefrFilter(): void {
  selectedRadarCefr.value = null;
  // Move focus to the first focusable neighbour in the top-lookups board when the reset button unmounts.
  void nextTick(() => {
    specimenBoardRef.value
      ?.querySelector<HTMLElement>('a.ranked-row-btn, .stats-specimen-empty button')
      ?.focus();
  });
}
const NGSL_HELP_POPOVER_ID = 'stats-ngsl-help-popover';
const ngslHelpRef = ref<HTMLElement | null>(null);
const ngslHelpOpen = ref<boolean>(false);
let ngslHelpPinned = false;
let ngslHelpFocused = false;
let ngslHelpPointerHandled = false;

function closeNgslHelp(): void {
  ngslHelpOpen.value = false;
  ngslHelpPinned = false;
  ngslHelpFocused = false;
  ngslHelpPointerHandled = false;
}

function onNgslHelpMouseEnter(): void {
  ngslHelpOpen.value = true;
}

function onNgslHelpMouseLeave(): void {
  ngslHelpPointerHandled = false;
  if (!ngslHelpPinned && !ngslHelpFocused) {
    ngslHelpOpen.value = false;
  }
}

function onNgslHelpPointerDown(): void {
  if (!ngslHelpOpen.value || (!ngslHelpPinned && !ngslHelpFocused)) {
    ngslHelpPointerHandled = true;
  }
}

function onNgslHelpPointerCancel(): void {
  ngslHelpPointerHandled = false;
}

function onNgslHelpFocus(): void {
  ngslHelpFocused = true;
  ngslHelpOpen.value = true;
}

function onNgslHelpClick(): void {
  if (ngslHelpPointerHandled) {
    ngslHelpPointerHandled = false;
    ngslHelpPinned = true;
    ngslHelpOpen.value = true;
    return;
  }
  if (ngslHelpOpen.value) {
    closeNgslHelp();
  } else {
    ngslHelpPinned = true;
    ngslHelpOpen.value = true;
  }
}

function onNgslHelpEscape(event: KeyboardEvent): void {
  if (!ngslHelpOpen.value) {
    return;
  }
  event.stopPropagation();
  closeNgslHelp();
}

function onNgslHelpFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget as Node | null;
  if (next && ngslHelpRef.value?.contains(next)) {
    return;
  }
  closeNgslHelp();
}

onClickOutside(ngslHelpRef, () => {
  closeNgslHelp();
});

// Close hover-opened NGSL help on Escape wherever focus is, without intercepting
// dialogs/menus above it or leaving a window listener attached while closed.
watch(ngslHelpOpen, (open, _prev, onCleanup) => {
  if (!open || typeof window === 'undefined') {
    return;
  }
  const onWindowKeydown = (event: KeyboardEvent) => {
    if (
      event.key !== 'Escape' ||
      event.defaultPrevented ||
      event.isComposing ||
      ngslHelpRef.value?.closest('[inert]') ||
      document.querySelector('[aria-modal="true"], dialog[open]')
    ) {
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (
      target &&
      !ngslHelpRef.value?.contains(target) &&
      target.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')
    ) {
      return;
    }
    closeNgslHelp();
  };
  window.addEventListener('keydown', onWindowKeydown);
  onCleanup(() => {
    window.removeEventListener('keydown', onWindowKeydown);
  });
});
const corpusZoneRef = ref<HTMLElement | null>(null);

const zoneTargets = computed<HTMLElement[]>(() =>
  [
    usageZoneRef.value,
    corpusZoneRef.value,
  ].filter((el): el is HTMLElement => el !== null),
);

useIntersectionObserver(
  zoneTargets,
  (entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting && entry.target.id) {
        activeZone.value = entry.target.id;
      }
    }
  },
  {rootMargin: '-18% 0px -62% 0px'},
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
  t(STATS_RANGE_LABEL_KEYS[displayedRange.value]),
);

// KPI chart data
const kpiSparkline = computed<SparklineGeometry | null>(() => {
  const pts = (usageSummary.value?.series ?? [])
    .map((pt) => pt.count)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  return pts.length >= 2 ? computeSparklineGeometry(pts, 92, 28, 3) : null;
});

const kpiHourBarcode = computed(() => {
  const hours = usageSummary.value?.hour_of_day;
  if (!hours || hours.length === 0) {
    return [];
  }
  const clean = Array.from({length: 24}, (_, h) => Math.max(0, hours[h] ?? 0));
  const max = clean.reduce((m, v) => (v > m ? v : m), 0);
  const curHour = hourChartInProgressHour.value;
  return clean.map((val, hour) => {
    const h = max > 0 ? Math.max(3, Math.round((val / max) * 20)) : 3;
    return {
      hour,
      x: hour * 3,
      y: 22 - h,
      h,
      isPeak: max > 0 && val === max,
      isCurrent: curHour === hour,
    };
  });
});

const corePoolRingDash = computed<number>(() => {
  const total = payload.value?.corpus.word_count ?? 0;
  const pool = payload.value?.corpus.daily_pool_word_count ?? 0;
  if (total <= 0 || pool <= 0) {
    return 0;
  }
  const pct = (pool / total) * 100;
  return Number(Math.min(100, Math.max(4, pct)).toFixed(1));
});

const exampleRatioFlex = computed<number>(() =>
  Math.max(1, payload.value?.corpus.example_count ?? 1),
);
const quoteRatioFlex = computed<number>(() =>
  Math.max(1, Math.round((payload.value?.corpus.quote_count ?? 1) * 3.5)),
);

const switchErrorText = computed<string>(() => {
  if (!stats.error.value) {
    return '';
  }
  const detail = stats.errorMessage.value;
  const failed = stats.failedRange.value;
  if (failed && payload.value) {
    return t('stats.error.rangeSwitchFailed', {
      range: t(STATS_RANGE_LABEL_KEYS[failed]),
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

const updatedAtText = computed<string>(() => {
  const data = payload.value;
  if (!data) {
    return '';
  }
  const time = formatUpdatedYmdHm(
    data.usage.generated_at,
    effectiveTimezone.value,
  );
  return t('stats.updatedAt', {time});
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

const endpointDomainItems = computed<EndpointDatum[]>(() =>
  (usageSummary.value?.by_endpoint ?? []).map((item) => ({
    name: item.name,
    label: translateEndpoint(item.name),
    count: item.count,
  })),
);

const formatDonutItems = computed<DonutChartDatum[]>(() =>
  (usageSummary.value?.by_format ?? []).map((item) => ({
    id: item.name,
    label: translateFormat(item.name),
    count: item.count,
  })),
);

interface EnrichedHotWord {
  name: string;
  count: number;
  cefr: string | null;
  hint: string;
  intensityDots: number;
}

const hotWordItems = computed<EnrichedHotWord[]>(() => {
  const raw = usageSummary.value?.hot_words ?? [];
  const max = raw.reduce((m, item) => (item.count > m ? item.count : m), 0);
  return raw.map((item) => ({
    name: item.name,
    count: item.count,
    cefr: item.cefr,
    hint: t('stats.action.lookupWord', {word: item.name}),
    intensityDots:
      max > 0 ? Math.max(1, Math.min(5, Math.round((item.count / max) * 5))) : 1,
  }));
});

const podiumHotWords = computed<EnrichedHotWord[]>(() =>
  hotWordItems.value.slice(0, 3),
);

const registerHotWords = computed<EnrichedHotWord[]>(() =>
  hotWordItems.value.slice(3, 10),
);

function isHotWordMatched(cefr: string | null): boolean {
  if (!selectedRadarCefr.value) {
    return false;
  }
  return (cefr ?? '').trim().toUpperCase() === selectedRadarCefr.value;
}

const matchedHotWordCount = computed<number>(() => {
  if (!selectedRadarCefr.value) {
    return 0;
  }
  return hotWordItems.value.filter((item) => isHotWordMatched(item.cefr)).length;
});

const hotCefrRadarItems = computed<CefrRadarItem[]>(() =>
  (usageSummary.value?.hot_filters.cefr ?? [])
    .filter((item) => item.count > 0)
    .map((item) => {
      const upper = item.name.trim().toUpperCase();
      const descKey = CEFR_DESC_KEYS[upper];
      return {
        id: upper,
        fullLabel: descKey ? t(descKey) : `CEFR ${upper}`,
        count: item.count,
      };
    }),
);

const hotTagCapsules = computed(() => {
  const list = [...(usageSummary.value?.hot_filters.tags ?? [])]
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count);
  const max = list.reduce((m, item) => (item.count > m ? item.count : m), 0);
  const codeSuffix = examTagCodeSuffix(list.map(({name}) => name));
  return list.map((item) => {
    const key = canonicalExamTag(item.name);
    const label = (Object.hasOwn(TAG_FULL_LABEL_KEYS, key)
      ? t(TAG_FULL_LABEL_KEYS[key])
      : item.name.toUpperCase()) + codeSuffix(item.name);
    const ratio = max > 0 ? item.count / max : 0;
    const heatTier: 1 | 2 | 3 = ratio >= 0.72 ? 3 : ratio >= 0.38 ? 2 : 1;
    return {
      name: item.name,
      label,
      count: item.count,
      heatTier,
      formattedCount: formatInteger(item.count, locale.value),
      hint: t('stats.action.filterBy', {label}),
    };
  });
});

function translateQuoteCategory(raw: string): string {
  const key = QUOTE_CAT_KEYS[raw.trim().toLowerCase()];
  if (key) {
    return t(key);
  }
  return raw
    .trim()
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

const quoteDonutItems = computed<DonutChartDatum[]>(() =>
  [...(payload.value?.corpus.quote_categories ?? [])]
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .map((item) => ({
      id: item.name,
      label: translateQuoteCategory(item.name),
      count: item.count,
    })),
);

async function switchRange(next: StatsRange, emitInitial: boolean): Promise<void> {
  retryFocus.cancel();
  selectedRadarCefr.value = null;
  if (emitInitial) {
    emit('range-change', next);
  }
  await stats.setRange(next);
  if (stats.failedRange.value === next && stats.range.value !== next) {
    emit('range-change', stats.range.value);
  } else if (usageZoneRef.value) {
    const kpiNodes = usageZoneRef.value.querySelectorAll<HTMLElement>(
      '.stats-kpi-card.is-dynamic .stats-kpi-value',
    );
    kpiNodes.forEach((node, idx) => {
      playWAAPI(
        node,
        [
          {transform: 'translate3d(0, 6px, 0)', opacity: 0.45},
          {transform: 'translate3d(0, 0, 0)', opacity: 1},
        ],
        {duration: 210 + idx * 25, easing: 'cubic-bezier(0.23, 1, 0.32, 1)'},
      );
    });
  }
}

function onRangeChange(next: StatsRange): void {
  if (next === stats.range.value) {
    return;
  }
  void switchRange(next, true);
}

async function onInitialRetry(event: MouseEvent): Promise<void> {
  const trigger =
    event.currentTarget instanceof HTMLElement ? event.currentTarget : initialRetryBtnRef.value;
  const pending = retryFocus.begin(trigger);
  try {
    await stats.retry();
    await nextTick();
    if (!pending.isActive() || stats.loading.value) {
      return;
    }
    if (stats.error.value) {
      pending.restore(initialRetryBtnRef.value ?? inlineRetryBtnRef.value);
    } else if (stats.data.value) {
      pending.restore(pageHeadingRef?.value ?? pageTitleRef.value);
    }
  } finally {
    pending.cancel();
  }
}

async function onRetry(event: MouseEvent): Promise<void> {
  const trigger =
    event.currentTarget instanceof HTMLElement ? event.currentTarget : inlineRetryBtnRef.value;
  const pending = retryFocus.begin(trigger);
  const target = stats.failedRange.value ?? stats.range.value;
  try {
    await stats.retry();
    if (stats.error.value === null && stats.range.value === target) {
      emit('range-change', stats.range.value);
    }
    await nextTick();
    if (!pending.isActive() || stats.loading.value) {
      return;
    }
    if (stats.error.value) {
      pending.restore(inlineRetryBtnRef.value ?? initialRetryBtnRef.value);
    } else {
      pending.restore(pageHeadingRef?.value ?? pageTitleRef.value);
    }
  } finally {
    pending.cancel();
  }
}

function scrollToSection(id: string): void {
  activeZone.value = id;
  scrollToElementById(id, {block: 'start'});
}
</script>
