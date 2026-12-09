<template>
  <div class="app-root">
    <header class="topbar">
      <div class="topbar-inner">
        <a
          href="/"
          class="brand-mark"
          :aria-label="t('brand.homeAria')"
          @click.prevent="setView('today')"
        >
          <span class="brand-badge" aria-hidden="true">
            <AppIcon name="book-open" :size="14" :stroke-width="2.1" />
          </span>
          <span class="brand-wordmark">Open Daily English</span>
        </a>

        <nav class="primary-nav" :aria-label="t('nav.aria')">
          <button
            v-for="tab in NAV_TABS"
            :key="tab.id"
            type="button"
            class="nav-link"
            :class="{'nav-link-active': activeView === tab.id}"
            :aria-current="activeView === tab.id ? 'page' : undefined"
            @click="setView(tab.id)"
          >
            <AppIcon :name="tab.icon" :size="15" class="nav-link-icon" />
            <span>{{ t(tab.labelKey) }}</span>
          </button>
        </nav>

        <div class="topbar-actions">
          <button
            type="button"
            class="icon-btn locale-toggle-btn"
            :aria-label="t('topbar.localeSwitchAria')"
            :title="t('topbar.localeSwitchTitle')"
            @click="i18n.toggleLocale"
          >
            <Transition name="icon-swap" mode="out-in">
              <span :key="i18n.locale.value" class="locale-toggle-text">
                {{ t('topbar.localeToggleLabel') }}
              </span>
            </Transition>
          </button>
          <button
            type="button"
            class="icon-btn theme-toggle-btn"
            :aria-label="t('topbar.themeAria', {label: nextThemeLabel})"
            :title="t('topbar.themeTitle', {label: nextThemeLabel})"
            @click="theme.toggleTheme"
          >
            <Transition name="icon-swap" mode="out-in">
              <AppIcon
                :key="theme.effectiveTheme.value"
                :name="themeIconName"
                :size="17"
              />
            </Transition>
          </button>
        </div>
      </div>
    </header>

    <main class="page-container">
      <h1 class="sr-only">{{ pageHeading }}</h1>
      <div
        v-if="showPreloadErrorBanner"
        class="alert-banner preload-error-banner"
        role="alert"
      >
        <AppIcon name="alert" :size="15" />
        <span>{{ t('asyncView.preloadBanner') }}</span>
        <button
          type="button"
          class="btn-link alert-retry"
          @click="reloadPage"
        >
          {{ t('asyncView.reload') }}
        </button>
      </div>
      <Transition name="view-fade" mode="out-in" @after-leave="onViewAfterLeave">
        <!-- View 1: Today -->
        <section
          v-if="activeView === 'today'"
          key="today"
          class="reading-stage"
          :aria-label="t('today.stageAria')"
        >
          <div ref="editionBarRef" class="edition-bar">
            <div class="edition-nav" role="group" :aria-label="t('today.dateAria')">
              <div class="edition-capsule">
                <button
                  type="button"
                  class="edition-step-btn"
                  :disabled="!activeEditionDate"
                  :aria-label="t('today.prevDayAria')"
                  :title="t('today.prevDayTitle')"
                  @click="stepEditionDate(-1)"
                >
                  <AppIcon name="chevron-left" :size="15" />
                </button>

                <div ref="dateMenuRef" class="edition-date-popover-wrap" @focusout="onDateMenuFocusOut">
                  <button
                    ref="dateTriggerRef"
                    type="button"
                    class="edition-date-trigger"
                    :class="{'is-open': dateMenuOpen}"
                    :aria-expanded="dateMenuOpen"
                    aria-haspopup="dialog"
                    aria-controls="edition-date-popover"
                    :title="t('today.dateTitle', {tz: serverTimezoneLabel})"
                    @click="toggleDateMenu"
                  >
                    <AppIcon name="calendar" :size="14" class="edition-cal-icon" />
                    <span class="edition-date-label tabular-nums">{{ formattedEditionDate }}</span>
                    <span v-if="formattedEditionWeekday" class="edition-weekday">
                      {{ formattedEditionWeekday }}
                    </span>
                    <AppIcon
                      name="chevron-down"
                      :size="13"
                      class="edition-caret"
                      :class="{'is-open': dateMenuOpen}"
                    />
                  </button>

                  <Transition name="popover-fade">
                    <div
                      v-if="dateMenuOpen"
                      id="edition-date-popover"
                      ref="datePopoverRef"
                      class="edition-popover"
                      role="dialog"
                      :aria-label="t('today.historyAria')"
                    >
                      <div v-if="historyEditions.length > 0" class="edition-popover-section">
                        <span class="edition-popover-heading">{{ t('today.recentEditions') }}</span>
                        <div class="edition-popover-list">
                          <button
                            v-for="item in historyEditions"
                            :key="item.date"
                            type="button"
                            class="edition-history-row"
                            :class="{'is-active': selectedDate === item.date}"
                            :aria-label="t('today.viewDateAria', {date: item.date})"
                            @click="selectHistoryDate(item.date)"
                          >
                            <span class="history-row-date tabular-nums">{{ formatShortDate(item.date) }}</span>
                            <span class="history-row-word">{{ item.word || '—' }}</span>
                            <span v-if="item.date === maxSelectableDate" class="history-row-tag">
                              {{ t('today.todayTag') }}
                            </span>
                          </button>
                        </div>
                      </div>

                      <div class="edition-popover-footer">
                        <button
                          type="button"
                          class="edition-popover-action"
                          @click="openCalendarFromMenu"
                        >
                          <AppIcon name="calendar" :size="13" />
                          <span>{{ t('today.browseCalendar') }}</span>
                          <AppIcon name="chevron-right" :size="13" class="edition-popover-action-caret" />
                        </button>
                      </div>
                    </div>
                  </Transition>
                </div>

                <button
                  type="button"
                  class="edition-step-btn"
                  :disabled="!isViewingHistoryDate"
                  :aria-label="t('today.nextDayAria')"
                  :title="t('today.nextDayTitle')"
                  @click="stepEditionDate(1)"
                >
                  <AppIcon name="chevron-right" :size="15" />
                </button>
              </div>

              <button
                v-if="isViewingHistoryDate"
                type="button"
                class="edition-today-pill"
                @click="resetToToday"
              >
                {{ t('today.backToToday') }}
              </button>
            </div>

            <span
              class="edition-rollover tabular-nums"
              :title="t('today.rolloverTooltip', {tz: serverTimezoneLabel})"
            >
              <span class="rollover-pulse" aria-hidden="true" />
              <AppIcon name="clock" :size="13" class="rollover-icon" />
              <span class="rollover-prefix">{{ t('today.rolloverPrefix') }}</span>
              <span class="rollover-time">{{ formattedRollover }}</span>
            </span>
          </div>

          <div v-if="dailyErrorText" class="alert-banner" role="alert">
            <AppIcon name="alert" :size="15" />
            <span>{{ dailyErrorText }}</span>
            <button type="button" class="btn-link alert-retry" @click="retryDailyEdition">
              {{ t('today.retry') }}
            </button>
          </div>

          <div
            v-if="dailyFallbackFrom"
            class="notice-banner"
            role="status"
          >
            <template
              v-if="dailyEdition && dailyEdition.date !== dailyFallbackFrom"
            >
              {{ t('today.fallbackWithDate', {from: dailyFallbackFrom, to: dailyEdition.date}) }}
            </template>
            <template v-else>
              {{ t('today.fallbackLatest', {from: dailyFallbackFrom}) }}
            </template>
          </div>

          <Transition :name="dailyTransitionName" mode="out-in">
            <div
              v-if="dailyEdition"
              :key="`${dailyEdition.date}-${dailyEdition.word.id}`"
              class="editorial-spread"
            >
              <div class="spread-primary">
                <WordCard :word="dailyEdition.word" />
              </div>
              <aside class="spread-companion">
                <QuoteBox :quote="dailyEdition.quote" />
              </aside>
            </div>
            <WordCardSkeleton
              v-else-if="!dailyErrorText"
              key="daily-skeleton"
              :label="t('today.loadingAria')"
            />
          </Transition>

          <EditionCalendar
            ref="calendarRef"
            :server-date="maxSelectableDate"
            :selected-date="activeEditionDate"
            @select="onCalendarSelect"
          />
        </section>

        <!-- View 2: Explore -->
        <section
          v-else-if="activeView === 'explore'"
          key="explore"
          class="reading-stage"
          :aria-label="t('explore.stageAria')"
        >
          <div class="explorer-toolbar">
            <form class="search-form" @submit.prevent="lookupExactWord">
              <div ref="searchBoxRef" class="search-field">
                <AppIcon name="search" :size="16" class="search-leading-icon" />
                <input
                  ref="lookupInputRef"
                  v-model.trim="lookupQuery"
                  class="search-input"
                  type="search"
                  autocomplete="off"
                  role="combobox"
                  :aria-expanded="suggestionsListVisible"
                  aria-controls="explore-search-suggestions"
                  aria-autocomplete="list"
                  :aria-activedescendant="activeSuggestionId"
                  :placeholder="t('explore.searchPlaceholder')"
                  :aria-label="t('explore.searchAria')"
                  @input="onLookupInput"
                  @focus="onLookupFocus"
                  @keydown="onLookupKeydown"
                >
                <kbd v-if="!lookupQuery" class="search-kbd" aria-hidden="true">/</kbd>
                <button
                  v-if="lookupQuery"
                  type="button"
                  class="search-clear-btn"
                  :aria-label="t('explore.clearSearchAria')"
                  @click="clearLookup"
                >
                  <AppIcon name="x" :size="14" />
                </button>

                <Transition name="popover-fade">
                  <div
                    v-if="suggestionsOpen && (searchSuggestions.length > 0 || isSearchingSuggestions)"
                    class="search-suggestions"
                  >
                    <div
                      v-if="isSearchingSuggestions && searchSuggestions.length === 0"
                      class="search-suggestion-status"
                      role="status"
                    >
                      {{ t('explore.searchingBtn') }}
                    </div>
                    <div
                      v-else
                      id="explore-search-suggestions"
                      role="listbox"
                      :aria-label="t('explore.suggestionsAria')"
                    >
                      <button
                        v-for="(item, idx) in searchSuggestions"
                        :id="suggestionOptionId(idx)"
                        :key="item.id"
                        type="button"
                        role="option"
                        tabindex="-1"
                        class="search-suggestion-row"
                        :class="{'is-active': idx === activeSuggestionIndex}"
                        :aria-selected="idx === activeSuggestionIndex"
                        @mousedown.prevent
                        @click="selectSearchSuggestion(item)"
                      >
                        <span class="suggestion-word-wrap">
                          <span class="suggestion-word">
                            <template v-for="(seg, sIdx) in highlightMatchSegments(item.word, lookupQuery)" :key="sIdx">
                              <mark v-if="seg.match" class="suggestion-mark">{{ seg.text }}</mark>
                              <template v-else>{{ seg.text }}</template>
                            </template>
                          </span>
                          <span v-if="item.cefr" class="suggestion-cefr">{{ item.cefr }}</span>
                        </span>
                        <span v-if="firstSenseSummary(item)" class="suggestion-sense">
                          {{ firstSenseSummary(item) }}
                        </span>
                      </button>
                    </div>
                  </div>
                </Transition>
              </div>
              <!-- Stays enabled while a lookup runs: a new submit supersedes it. -->
              <button
                type="submit"
                class="btn btn-secondary"
                :aria-busy="isLookingUp"
              >
                {{ isLookingUp ? t('explore.searchingBtn') : t('explore.searchBtn') }}
              </button>
            </form>

            <button
              type="button"
              class="btn btn-secondary filter-toggle-btn"
              :class="{'is-active': filterDrawerOpen || activeFilterCount > 0}"
              :aria-expanded="filterDrawerOpen"
              aria-controls="explore-filter-drawer"
              @click="filterDrawerOpen = !filterDrawerOpen"
            >
              <AppIcon name="sliders" :size="15" />
              <span>{{ t('explore.filterBtn') }}</span>
              <span v-if="activeFilterCount > 0" class="filter-count-dot tabular-nums">
                {{ activeFilterCount }}
              </span>
            </button>
          </div>

          <div class="cefr-rail" role="group" :aria-label="t('explore.cefrAria')">
            <button
              type="button"
              class="cefr-pill"
              :class="{'is-active': filters.cefr === ''}"
              :aria-pressed="filters.cefr === ''"
              @click="selectQuickCefr('')"
            >
              {{ t('explore.cefrAll') }}
            </button>
            <button
              v-for="lvl in CEFR_LEVELS"
              :key="lvl"
              type="button"
              class="cefr-pill"
              :class="{'is-active': filters.cefr === lvl}"
              :data-cefr="lvl"
              :aria-pressed="filters.cefr === lvl"
              @click="selectQuickCefr(filters.cefr === lvl ? '' : lvl)"
            >
              <span class="cefr-dot" aria-hidden="true" />
              <span>{{ lvl }}</span>
            </button>
          </div>

          <Transition name="drawer-slide">
            <div
              v-if="filterDrawerOpen"
              id="explore-filter-drawer"
              class="filter-drawer"
              role="region"
              :aria-label="t('explore.filterDrawerAria')"
            >
              <div class="filter-grid">
                <label class="filter-field">
                  <span class="filter-field-label">{{ t('explore.cefrLabel') }}</span>
                  <select
                    id="filter-cefr"
                    v-model="filters.cefr"
                    class="control-select"
                    @change="applyRandomFilters"
                  >
                    <option value="">{{ t('explore.cefrAll') }}</option>
                    <option value="A1">{{ t('explore.cefrA1') }}</option>
                    <option value="A2">{{ t('explore.cefrA2') }}</option>
                    <option value="B1">{{ t('explore.cefrB1') }}</option>
                    <option value="B2">{{ t('explore.cefrB2') }}</option>
                    <option value="C1">{{ t('explore.cefrC1') }}</option>
                    <option value="C2">{{ t('explore.cefrC2') }}</option>
                  </select>
                </label>

                <label class="filter-field">
                  <span class="filter-field-label">{{ t('explore.posLabel') }}</span>
                  <select
                    id="filter-pos"
                    v-model="filters.pos"
                    class="control-select"
                    @change="applyRandomFilters"
                  >
                    <option value="">{{ t('explore.posAll') }}</option>
                    <option value="n">{{ t('explore.posN') }}</option>
                    <option value="v">{{ t('explore.posV') }}</option>
                    <option value="adj">{{ t('explore.posAdj') }}</option>
                    <option value="adv">{{ t('explore.posAdv') }}</option>
                  </select>
                </label>

                <label class="filter-field">
                  <span class="filter-field-label">{{ t('explore.tagLabel') }}</span>
                  <select
                    id="filter-tag"
                    v-model="filters.tag"
                    class="control-select"
                    @change="applyRandomFilters"
                  >
                    <option value="">{{ t('explore.tagAll') }}</option>
                    <option
                      v-for="tagItem in availableTags"
                      :key="tagItem.name"
                      :value="tagItem.name"
                    >
                      {{ tagItem.name }} ({{ tagItem.count }})
                    </option>
                  </select>
                </label>

                <label class="filter-field">
                  <span class="filter-field-label">{{ t('explore.ipaLabel') }}</span>
                  <select
                    id="filter-ipa"
                    v-model="filters.ipaVariant"
                    class="control-select"
                    @change="applyRandomFilters"
                  >
                    <option value="both">{{ t('explore.ipaBoth') }}</option>
                    <option value="us">{{ t('explore.ipaUs') }}</option>
                    <option value="uk">{{ t('explore.ipaUk') }}</option>
                  </select>
                </label>
              </div>

              <div v-if="activeFilterCount > 0" class="filter-drawer-footer">
                <button type="button" class="btn-link" @click="resetAllFilters">
                  {{ t('explore.resetFilters') }}
                </button>
              </div>
            </div>
          </Transition>

          <div v-if="activeFilterChips.length > 0" class="active-filters-bar">
            <button
              v-for="chip in activeFilterChips"
              :key="chip.key"
              type="button"
              class="filter-chip"
              :aria-label="t('explore.removeFilterAria', {label: chip.label})"
              @click="removeFilter(chip.key)"
            >
              <span>{{ chip.label }}</span>
              <AppIcon name="x" :size="12" />
            </button>
          </div>

          <div
            v-if="lookupNotFoundText"
            class="notice-banner notice-banner-inline"
            role="status"
          >
            <span>{{ lookupNotFoundText }}</span>
            <button type="button" class="btn-link" @click="clearLookup">
              {{ t('explore.clearLookupBtn') }}
            </button>
          </div>

          <div
            v-else-if="exploreAlertText"
            class="alert-banner"
            role="alert"
          >
            <AppIcon name="alert" :size="15" />
            <span>{{ exploreAlertText }}</span>
          </div>

          <div class="editorial-spread">
            <div class="spread-primary">
              <Transition :name="randomTransitionName" mode="out-in">
                <div
                  v-if="displayedRandomWord"
                  :key="`${displayedRandomWord.id}-${displayedRandomWord.word}`"
                >
                  <WordCard :word="displayedRandomWord" />
                </div>
                <WordCardSkeleton
                  v-else-if="prefetch.isLoading.value"
                  key="random-skeleton"
                  :label="t('explore.loadingAria')"
                />
                <div
                  v-else-if="prefetch.errorMessage.value"
                  key="random-error"
                  class="empty-state-card"
                  role="alert"
                >
                  <span class="empty-state-medallion" aria-hidden="true">
                    <AppIcon name="alert" :size="20" class="empty-state-icon" />
                  </span>
                  <p class="empty-state-text">{{ prefetch.errorMessage.value }}</p>
                  <button
                    type="button"
                    class="btn btn-primary"
                    @click="applyRandomFilters"
                  >
                    {{ t('today.retry') }}
                  </button>
                </div>
                <div
                  v-else
                  key="random-empty"
                  class="empty-state-card"
                  role="status"
                >
                  <span class="empty-state-medallion" aria-hidden="true">
                    <AppIcon name="search" :size="20" class="empty-state-icon" />
                  </span>
                  <p class="empty-state-text">{{ t('explore.emptyFilter') }}</p>
                  <button
                    v-if="activeFilterCount > 0"
                    type="button"
                    class="btn btn-primary"
                    @click="resetAllFilters"
                  >
                    {{ t('explore.resetFilters') }}
                  </button>
                </div>
              </Transition>

              <div class="explore-action-bar deck-bar">
                <button
                  type="button"
                  class="btn btn-secondary deck-btn"
                  :disabled="!canGoBackRandom"
                  :title="t('explore.prevWordTitle')"
                  @click="showPreviousRandomWord"
                >
                  <AppIcon name="arrow-left" :size="15" />
                  <span>{{ t('explore.prevWord') }}</span>
                  <kbd class="deck-kbd" aria-hidden="true">←</kbd>
                </button>
                <button
                  type="button"
                  class="btn btn-primary deck-btn"
                  :disabled="!canGoNextRandom"
                  :title="t('explore.nextWordTitle')"
                  @click="showNextRandomWord"
                >
                  <span>{{ t('explore.nextWord') }}</span>
                  <kbd class="deck-kbd deck-kbd-inverse" aria-hidden="true">→</kbd>
                  <AppIcon name="arrow-right" :size="15" />
                </button>
              </div>
            </div>

            <aside class="spread-companion">
              <Transition name="quote-fade" mode="out-in">
                <QuoteBox
                  v-if="randomQuote"
                  :key="randomQuote.en"
                  :quote="randomQuote"
                >
                  <template #actions>
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm quote-refresh-btn"
                      :disabled="isLoadingQuote"
                      @click="loadRandomQuote"
                    >
                      <AppIcon
                        name="refresh"
                        :size="14"
                        :class="{'icon-spin': isLoadingQuote}"
                      />
                      <span>{{ t('explore.refreshQuote') }}</span>
                    </button>
                  </template>
                </QuoteBox>
              </Transition>
            </aside>
          </div>
        </section>

        <!-- View 3: Public Statistics -->
        <StatsView
          v-else-if="activeView === 'stats'"
          :key="asyncViews.viewKey('stats')"
          :initial-range="statsRange"
          @range-change="onStatsRangeChange"
          @lookup-word="onStatsLookupWord"
          @open-edition="onStatsOpenEdition"
          @explore-filter="onStatsExploreFilter"
        />

        <!-- View 4: API Documentation -->
        <DocsView v-else :key="asyncViews.viewKey('docs')" />
      </Transition>
    </main>

    <footer class="site-footer">
      <div class="footer-inner">
        <template v-if="serviceVersion">
          <span class="footer-version tabular-nums">{{ serviceVersion }}</span>
          <span class="footer-sep" aria-hidden="true">·</span>
        </template>
        <a
          class="footer-link"
          href="https://github.com/MR-MonkeyRay/open-daily-english"
          target="_blank"
          rel="noopener noreferrer"
          :aria-label="t('footer.githubAria')"
        >
          <AppIcon name="github" :size="14" />
          <span>open-daily-english</span>
        </a>
        <span class="footer-sep" aria-hidden="true">·</span>
        <a
          class="footer-link footer-license"
          href="https://github.com/MR-MonkeyRay/open-daily-english/blob/main/LICENSE"
          target="_blank"
          rel="noopener noreferrer"
          :aria-label="t('footer.licenseAria')"
        >
          <AppIcon name="scale" :size="13" />
          <span>GPL-3.0</span>
        </a>
      </div>
    </footer>
  </div>
</template>

<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  h,
  nextTick,
  onErrorCaptured,
  onMounted,
  onUnmounted,
  reactive,
  ref,
  watch,
  type Component,
  type FunctionalComponent,
} from 'vue';
import AppIcon, {type IconName} from './components/AppIcon.vue';
import AsyncViewError from './components/AsyncViewError.vue';
import DocsSkeleton from './components/DocsSkeleton.vue';
import EditionCalendar from './components/EditionCalendar.vue';
import QuoteBox from './components/QuoteBox.vue';
import StatsSkeleton from './components/stats/StatsSkeleton.vue';
import WordCard from './components/WordCard.vue';
import WordCardSkeleton from './components/WordCardSkeleton.vue';
import {
  ASYNC_VIEW_LOADING_DELAY_MS,
  asyncViewRuntime,
  useAsyncViewRecovery,
  type AsyncViewId,
} from './composables/async_view';
import {translateThemeLabel, useI18n, type MessageKey} from './composables/i18n';
import {useWordPrefetchQueue} from './composables/prefetch_queue';
import {useTheme} from './composables/theme';
import {
  keyedMessage,
  rawMessage,
  renderUiMessage,
  type UiMessage,
} from './composables/ui_message';
import {
  DEFAULT_STATS_RANGE,
  STATS_RANGES,
  type ApiEnvelope,
  type BilingualQuote,
  type DailyEdition,
  type LexicalWord,
  type RandomFilterOptions,
  type ResponseMeta,
  type ServiceMeta,
  type StatsRange,
  type TagStat,
} from './types';

type ActiveView = 'today' | 'explore' | 'stats' | 'docs';
type FilterKey = 'cefr' | 'pos' | 'tag' | 'ipaVariant';

interface HistoryEditionItem {
  date: string;
  word: string;
}

interface DailyLoadOptions {
  /** The date came from the page URL; invalid or future dates fall back to today. */
  fromInitialUrl?: boolean;
  /** Keep the shown card on failure (the date label is not moving). */
  keepEditionOnFailure?: boolean;
}

const CEFR_LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] as const;

const NAV_TABS: readonly {id: ActiveView; labelKey: MessageKey; icon: IconName}[] = [
  {id: 'today', labelKey: 'nav.today', icon: 'book-open'},
  {id: 'explore', labelKey: 'nav.explore', icon: 'compass'},
  {id: 'stats', labelKey: 'nav.stats', icon: 'chart-column'},
  {id: 'docs', labelKey: 'nav.docs', icon: 'file-code'},
];

const VALID_STATS_RANGES: ReadonlySet<string> = new Set<string>(STATS_RANGES);

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const JSON_HEADERS = {Accept: 'application/json'} as const;
const SUGGESTION_DEBOUNCE_MS = 180;
const MIN_SUGGESTION_LETTERS = 3;

function isValidIsoDate(raw: string): boolean {
  if (!ISO_DATE_RE.test(raw)) {
    return false;
  }
  const [yearStr, monthStr, dayStr] = raw.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function isValidStatsRange(raw: string): raw is StatsRange {
  return VALID_STATS_RANGES.has(raw);
}

function isStatsPathname(pathname: string): boolean {
  return pathname === '/stats' || pathname === '/stats/';
}

interface InitialRouteState {
  view: ActiveView;
  statsRange: StatsRange;
  hadInvalidRange: boolean;
  fromStatsPathname: boolean;
}

function readInitialRouteFromUrl(): InitialRouteState {
  if (typeof window === 'undefined') {
    return {
      view: 'today',
      statsRange: DEFAULT_STATS_RANGE,
      hadInvalidRange: false,
      fromStatsPathname: false,
    };
  }
  const params = new URLSearchParams(window.location.search);
  const fromStatsPathname = isStatsPathname(window.location.pathname);
  const rawView = params.get('view');
  let view: ActiveView = 'today';
  if (fromStatsPathname) {
    view = 'stats';
  } else if (
    rawView === 'explore' ||
    rawView === 'stats' ||
    rawView === 'docs' ||
    rawView === 'today'
  ) {
    view = rawView;
  }

  const rawRange = params.get('range');
  if (rawRange === null) {
    return {
      view,
      statsRange: DEFAULT_STATS_RANGE,
      hadInvalidRange: false,
      fromStatsPathname,
    };
  }
  const trimmed = rawRange.trim();
  if (isValidStatsRange(trimmed)) {
    return {
      view,
      statsRange: trimmed,
      hadInvalidRange: false,
      fromStatsPathname,
    };
  }
  return {
    view,
    statsRange: DEFAULT_STATS_RANGE,
    hadInvalidRange: true,
    fromStatsPathname,
  };
}

interface InitialDateState {
  date: string;
  hadInvalid: boolean;
  hasDateParam: boolean;
}

function readInitialDateFromUrl(): InitialDateState {
  if (typeof window === 'undefined') {
    return {date: '', hadInvalid: false, hasDateParam: false};
  }
  const raw = new URLSearchParams(window.location.search).get('date');
  if (raw === null) {
    return {date: '', hadInvalid: false, hasDateParam: false};
  }
  const trimmed = raw.trim();
  if (!isValidIsoDate(trimmed)) {
    return {date: '', hadInvalid: true, hasDateParam: true};
  }
  return {date: trimmed, hadInvalid: false, hasDateParam: true};
}

const i18n = useI18n();
const {t} = i18n;
const theme = useTheme();

// Read deep-link state before the first render so a `?view=` or `/stats` link
// never renders (and then animates away) the Today view first.
const initialDate = readInitialDateFromUrl();
const initialRoute = readInitialRouteFromUrl();
const activeView = ref<ActiveView>(initialRoute.view);
const statsRange = ref<StatsRange>(initialRoute.statsRange);

const asyncViews = useAsyncViewRecovery();

function reloadPage(): void {
  asyncViewRuntime.reloadPage();
}

function createAsyncView(
  view: AsyncViewId,
  rawLoader: () => Promise<unknown>,
  loadingComponent: Component,
): Component {
  const loadingFallback: FunctionalComponent = () => h(loadingComponent);
  loadingFallback.inheritAttrs = false;

  const errorFallback: FunctionalComponent = () =>
    h(AsyncViewError, {
      view,
      isPreloadError: asyncViews.isPreloadError(view),
      onRetry: () => asyncViews.retryView(view),
      onReload: reloadPage,
    });
  errorFallback.inheritAttrs = false;

  return defineAsyncComponent({
    loader: asyncViews.wrapLoader(view, rawLoader),
    loadingComponent: loadingFallback,
    errorComponent: errorFallback,
    delay: ASYNC_VIEW_LOADING_DELAY_MS,
  });
}

// Heavy tabs are lazily loaded so highlight.js and chart.js stay out of the main bundle.
const StatsView = createAsyncView(
  'stats',
  () => asyncViewRuntime.loadStatsView(),
  StatsSkeleton,
);
const DocsView = createAsyncView(
  'docs',
  () => asyncViewRuntime.loadDocsView(),
  DocsSkeleton,
);

const showPreloadErrorBanner = asyncViews.standalonePreloadError;

watch(activeView, (next, prev) => {
  if (prev !== next && (prev === 'stats' || prev === 'docs')) {
    asyncViews.clearViewError(prev);
  }
});

onErrorCaptured((err) => {
  if (asyncViews.isManagedError(err)) {
    return false;
  }
  return undefined;
});

const serviceMeta = ref<ServiceMeta | null>(null);
const dailyEdition = ref<DailyEdition | null>(null);
const dailyFallbackFrom = ref<string>('');
const dailyError = ref<UiMessage | null>(null);
const dailyServerDate = ref<string>('');
const dailyServerTimezone = ref<string>('');
/**
 * The edition date the reader asked for. It stays on the requested day even
 * when the server answers a gap with an earlier edition, so stepping forward
 * from a gap moves past it instead of looping back.
 */
const selectedDate = ref<string>(initialRoute.view === 'today' ? initialDate.date : '');
const historyEditions = ref<HistoryEditionItem[]>([]);
const rolloverRemainingSec = ref<number>(0);
const dateMenuOpen = ref<boolean>(false);
const dateMenuRef = ref<HTMLElement | null>(null);
const dateTriggerRef = ref<HTMLButtonElement | null>(null);
const datePopoverRef = ref<HTMLElement | null>(null);
const editionBarRef = ref<HTMLElement | null>(null);
const calendarRef = ref<InstanceType<typeof EditionCalendar> | null>(null);
const dailyTransitionName = ref<'card-fade' | 'word-next' | 'word-prev'>('card-fade');

const filters = reactive<RandomFilterOptions>({
  cefr: '',
  pos: '',
  tag: '',
  ipaVariant: 'both',
});

const filterDrawerOpen = ref<boolean>(false);
const lookupInputRef = ref<HTMLInputElement | null>(null);
const searchBoxRef = ref<HTMLElement | null>(null);
const searchSuggestions = ref<LexicalWord[]>([]);
const suggestionsOpen = ref<boolean>(false);
const isSearchingSuggestions = ref<boolean>(false);
const activeSuggestionIndex = ref<number>(-1);
const randomTransitionName = ref<'card-fade' | 'word-next' | 'word-prev'>('card-fade');

const prefetch = useWordPrefetchQueue(filters);
const lookedUpWord = ref<LexicalWord | null>(null);
const lookupQuery = ref<string>('');
const lookupError = ref<UiMessage | null>(null);
const lookupNotFoundQuery = ref<string>('');
const isLookingUp = ref<boolean>(false);
const randomQuote = ref<BilingualQuote | null>(null);
const isLoadingQuote = ref<boolean>(false);

let countdownTimer: number | null = null;
let rolloverDeadlineMs: number | null = null;
let rolloverRefreshInFlight = false;
let rolloverRefreshPending = false;
let clockRefreshInFlight = false;
let serverClockVerified = false;
let dailySeq = 0;
let dailyAbort: AbortController | null = null;
let pendingDailyDate: string | null = null;
let dailyHistorySeq = 0;
/** Arguments of the latest daily load, so "retry" repeats exactly that request. */
let lastDailyRequest: {dateParam: string; options: DailyLoadOptions} = {dateParam: '', options: {}};
let lookupSeq = 0;
let lookupAbort: AbortController | null = null;
let searchSuggestSeq = 0;
let searchSuggestAbort: AbortController | null = null;
let searchDebounceTimer: number | null = null;
let pendingSearchFocus = false;
let todayInitialized = false;
let exploreInitialized = false;

const nextThemeLabel = computed<string>(() =>
  translateThemeLabel(theme.effectiveTheme.value === 'dark' ? 'light' : 'dark'),
);

const themeIconName = computed<IconName>(() =>
  theme.effectiveTheme.value === 'dark' ? 'sun' : 'moon',
);

const pageHeading = computed<string>(() => {
  const tab = NAV_TABS.find((item) => item.id === activeView.value);
  return tab ? `Open Daily English · ${t(tab.labelKey)}` : 'Open Daily English';
});

const serviceVersion = computed<string>(
  () => serviceMeta.value?.version?.trim() ?? '',
);

const serverTimezoneLabel = computed<string>(
  () =>
    dailyServerTimezone.value ||
    serviceMeta.value?.server_timezone ||
    'Local',
);

/** The newest server-local date seen from any endpoint (ISO dates sort lexically). */
const maxSelectableDate = computed<string>(() => {
  const candidates = [dailyServerDate.value, serviceMeta.value?.server_date ?? ''];
  return candidates.filter(Boolean).sort().pop() ?? '';
});

const activeEditionDate = computed<string>(
  () => selectedDate.value || maxSelectableDate.value,
);

const isViewingHistoryDate = computed<boolean>(
  () =>
    Boolean(selectedDate.value) &&
    Boolean(maxSelectableDate.value) &&
    selectedDate.value !== maxSelectableDate.value,
);

const dailyErrorText = computed<string>(() => renderUiMessage(dailyError.value));
const lookupErrorText = computed<string>(() => renderUiMessage(lookupError.value));
const lookupNotFoundText = computed<string>(() =>
  lookupNotFoundQuery.value ? t('explore.notFound', {query: lookupNotFoundQuery.value}) : '',
);

const formattedEditionDate = computed<string>(() => {
  const iso = activeEditionDate.value;
  if (!iso || !isValidIsoDate(iso)) {
    return iso || '—';
  }
  const [y, m, d] = iso.split('-').map(Number);
  if (i18n.locale.value === 'zh-CN') {
    return `${y}年${m}月${d}日`;
  }
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(new Date(Date.UTC(y, m - 1, d)));
  } catch {
    return iso;
  }
});

const formattedEditionWeekday = computed<string>(() => {
  const iso = activeEditionDate.value;
  if (!iso || !isValidIsoDate(iso)) {
    return '';
  }
  const [y, m, d] = iso.split('-').map(Number);
  try {
    return new Intl.DateTimeFormat(
      i18n.locale.value === 'zh-CN' ? 'zh-CN' : 'en-US',
      {timeZone: 'UTC', weekday: 'short'},
    ).format(new Date(Date.UTC(y, m - 1, d)));
  } catch {
    return '';
  }
});

const availableTags = computed<TagStat[]>(
  () => serviceMeta.value?.tags ?? [],
);

/** Removable chips for the non-CEFR filters (CEFR stays visible on the level rail). */
const activeFilterChips = computed<Array<{key: FilterKey; label: string}>>(() => {
  const chips: Array<{key: FilterKey; label: string}> = [];
  if (filters.pos) {
    chips.push({key: 'pos', label: t('explore.posChip', {pos: filters.pos})});
  }
  if (filters.tag) {
    chips.push({key: 'tag', label: filters.tag});
  }
  if (filters.ipaVariant !== 'both') {
    chips.push({
      key: 'ipaVariant',
      label: filters.ipaVariant === 'us' ? t('explore.ipaUsChip') : t('explore.ipaUkChip'),
    });
  }
  return chips;
});

const activeFilterCount = computed<number>(
  () => activeFilterChips.value.length + (filters.cefr ? 1 : 0),
);

const displayedRandomWord = computed<LexicalWord | null>(
  () => lookedUpWord.value ?? prefetch.currentWord.value,
);

const canGoBackRandom = computed<boolean>(
  () =>
    prefetch.canGoBack.value ||
    (lookedUpWord.value !== null && prefetch.currentWord.value !== null),
);

/** "Next" is pointless while loading, or when the active filters matched nothing. */
const canGoNextRandom = computed<boolean>(
  () => !prefetch.isLoading.value && !prefetch.isEmpty.value,
);

/** Alert-level problems; a random-word failure with no card is shown in the card slot instead. */
const exploreAlertText = computed<string>(
  () =>
    lookupErrorText.value ||
    (displayedRandomWord.value !== null ? prefetch.errorMessage.value : ''),
);

const suggestionsListVisible = computed<boolean>(
  () => suggestionsOpen.value && searchSuggestions.value.length > 0,
);

const activeSuggestionId = computed<string | undefined>(() =>
  suggestionsListVisible.value && activeSuggestionIndex.value >= 0
    ? suggestionOptionId(activeSuggestionIndex.value)
    : undefined,
);

const formattedRollover = computed<string>(() => {
  const total = Math.max(0, rolloverRemainingSec.value);
  const hrs = String(Math.floor(total / 3600)).padStart(2, '0');
  const mins = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const secs = String(total % 60).padStart(2, '0');
  return `${hrs}:${mins}:${secs}`;
});

function suggestionOptionId(idx: number): string {
  return `explore-suggestion-${idx}`;
}

function formatShortDate(isoDate: string): string {
  return isoDate.length >= 10 ? isoDate.slice(5) : isoDate;
}

function addDaysIso(isoDate: string, delta: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  const yy = String(dt.getUTCFullYear()).padStart(4, '0');
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function updateHistoryParams(
  updates: Record<string, string | null>,
  mode: 'push' | 'replace',
): void {
  if (typeof window === 'undefined' || !window.history) {
    return;
  }
  const url = new URL(window.location.href);
  for (const [name, value] of Object.entries(updates)) {
    if (value) {
      url.searchParams.set(name, value);
    } else {
      url.searchParams.delete(name);
    }
  }
  const nextUrl = `${url.pathname}${url.search}${url.hash}`;
  const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (nextUrl === currentUrl) {
    return;
  }
  if (mode === 'push' && typeof window.history.pushState === 'function') {
    window.history.pushState(null, '', nextUrl);
  } else if (typeof window.history.replaceState === 'function') {
    window.history.replaceState(window.history.state, '', nextUrl);
  }
}

function syncDateQueryParam(dateStr: string | null): void {
  if (activeView.value !== 'today') {
    return;
  }
  updateHistoryParams({date: dateStr}, 'replace');
}

function getTodayUrlDateParam(): string | null {
  if (pendingDailyDate !== null) {
    return pendingDailyDate && pendingDailyDate !== maxSelectableDate.value
      ? pendingDailyDate
      : null;
  }
  if (!selectedDate.value) {
    return null;
  }
  if (maxSelectableDate.value && selectedDate.value === maxSelectableDate.value) {
    return null;
  }
  return selectedDate.value;
}

function syncStatsRangeQueryParam(range: StatsRange | null): void {
  updateHistoryParams(
    {range: range && range !== DEFAULT_STATS_RANGE ? range : null},
    'replace',
  );
}

function normalizeRouteUrl(route: InitialRouteState, dateInfo: InitialDateState): void {
  const stripDate = dateInfo.hadInvalid || (route.view !== 'today' && dateInfo.hasDateParam);
  if (route.fromStatsPathname) {
    if (typeof window === 'undefined' || !window.history?.replaceState) {
      return;
    }
    const url = new URL(window.location.href);
    url.pathname = '/';
    const normalized = new URLSearchParams();
    normalized.set('view', 'stats');
    for (const [key, value] of url.searchParams.entries()) {
      if (
        key === 'view' ||
        (key === 'date' && stripDate) ||
        (key === 'range' && route.hadInvalidRange)
      ) {
        continue;
      }
      normalized.append(key, value);
    }
    url.search = normalized.toString();
    const nextUrl = `${url.pathname}${url.search}${url.hash}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextUrl !== currentUrl) {
      window.history.replaceState(window.history.state, '', nextUrl);
    }
    return;
  }
  const updates: Record<string, string | null> = {};
  if (stripDate) {
    updates.date = null;
  }
  if (route.hadInvalidRange) {
    updates.range = null;
  }
  if (Object.keys(updates).length > 0) {
    updateHistoryParams(updates, 'replace');
  }
}

function ensureTodayLoaded(
  options: {skipEdition?: boolean; dateParam?: string; fromInitialUrl?: boolean} = {},
): void {
  if (todayInitialized) {
    return;
  }
  todayInitialized = true;
  const tasks: Array<Promise<void>> = [loadDailyHistory()];
  if (!options.skipEdition) {
    const date = options.dateParam ?? selectedDate.value;
    tasks.unshift(
      loadDailyEdition(date, {
        fromInitialUrl: options.fromInitialUrl ?? date.length > 0,
      }),
    );
  }
  void Promise.all(tasks);
}

function ensureExploreLoaded(options: {skipWords?: boolean} = {}): void {
  if (exploreInitialized) {
    return;
  }
  exploreInitialized = true;
  const tasks: Array<Promise<void>> = [loadRandomQuote()];
  if (!options.skipWords) {
    tasks.unshift(prefetch.resetWithFilters(filters));
  }
  void Promise.all(tasks);
}

function onViewAfterLeave(): void {
  if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
    // `instant`, not `auto`: `auto` would inherit the page's smooth scroll-behavior.
    window.scrollTo({top: 0, behavior: 'instant'});
  }
}

interface SetViewOptions {
  historyMode?: 'push' | 'replace' | 'none';
  dateParam?: string | null;
  skipTodayEdition?: boolean;
  skipExploreWords?: boolean;
}

function setView(view: ActiveView, options: SetViewOptions = {}): void {
  closeDateMenu();
  if (view !== 'explore') {
    pendingSearchFocus = false;
    cancelPendingSuggestionSearch();
    closeSuggestions();
  }
  activeView.value = view;

  const historyMode = options.historyMode ?? 'push';
  if (historyMode !== 'none') {
    const updates: Record<string, string | null> = {
      view: view === 'today' ? null : view,
      range:
        view === 'stats' && statsRange.value !== DEFAULT_STATS_RANGE
          ? statsRange.value
          : null,
      date:
        view === 'today'
          ? ('dateParam' in options
            ? (options.dateParam ?? null)
            : getTodayUrlDateParam())
          : null,
    };
    updateHistoryParams(updates, historyMode);
  }

  if (view === 'today') {
    ensureTodayLoaded({skipEdition: options.skipTodayEdition});
  } else if (view === 'explore') {
    ensureExploreLoaded({skipWords: options.skipExploreWords});
  }
}

function handlePopState(): void {
  const route = readInitialRouteFromUrl();
  const dateInfo = readInitialDateFromUrl();

  normalizeRouteUrl(route, dateInfo);

  statsRange.value = route.statsRange;

  if (route.view === 'today') {
    const targetDate = dateInfo.date;
    if (!todayInitialized) {
      selectedDate.value = targetDate;
      setView('today', {historyMode: 'none', skipTodayEdition: true});
      void loadDailyEdition(targetDate, {fromInitialUrl: targetDate.length > 0});
    } else {
      setView('today', {historyMode: 'none'});
      const targetIsToday =
        !targetDate ||
        (Boolean(maxSelectableDate.value) && targetDate === maxSelectableDate.value);
      const currentIsToday =
        !isViewingHistoryDate.value &&
        (!selectedDate.value || selectedDate.value === maxSelectableDate.value) &&
        dailyEdition.value !== null &&
        !dailyError.value &&
        pendingDailyDate === null;
      if (targetIsToday) {
        if (targetDate) {
          syncDateQueryParam(null);
        }
        if (pendingDailyDate === '') {
          selectedDate.value = maxSelectableDate.value;
        } else if (!currentIsToday) {
          dailyTransitionName.value = 'card-fade';
          selectedDate.value = maxSelectableDate.value;
          void loadDailyEdition('');
        }
      } else if (pendingDailyDate === targetDate) {
        selectedDate.value = targetDate;
      } else if (
        selectedDate.value !== targetDate ||
        dailyError.value !== null ||
        dailyEdition.value === null ||
        pendingDailyDate !== null
      ) {
        dailyTransitionName.value = 'card-fade';
        selectedDate.value = targetDate;
        void loadDailyEdition(targetDate, {fromInitialUrl: true});
      }
    }
    return;
  }

  setView(route.view, {historyMode: 'none'});
}

function onStatsRangeChange(nextRange: StatsRange): void {
  statsRange.value = nextRange;
  if (activeView.value === 'stats') {
    syncStatsRangeQueryParam(nextRange);
  }
}

function onStatsLookupWord(word: string): void {
  const trimmed = word.trim();
  if (!trimmed) {
    return;
  }
  setView('explore');
  lookupQuery.value = trimmed;
  void lookupExactWord();
}

function onStatsOpenEdition(dateStr: string): void {
  if (!isValidIsoDate(dateStr)) {
    return;
  }
  const isToday = Boolean(maxSelectableDate.value && dateStr === maxSelectableDate.value);
  setView('today', {
    historyMode: 'push',
    dateParam: isToday ? null : dateStr,
    skipTodayEdition: true,
  });
  if (isToday) {
    resetToToday();
  } else {
    selectHistoryDate(dateStr);
  }
}

function onStatsExploreFilter(filter: {cefr?: string; tag?: string}): void {
  filters.cefr = filter.cefr ?? '';
  filters.pos = '';
  filters.tag = filter.tag ?? '';
  filters.ipaVariant = 'both';
  clearLookup();
  setView('explore', {skipExploreWords: true});
  void applyRandomFilters();
}

function focusSearchInput(): void {
  lookupInputRef.value?.focus();
  lookupInputRef.value?.select();
}

function focusQuickSearch(): void {
  if (activeView.value === 'explore' && lookupInputRef.value) {
    focusSearchInput();
    return;
  }
  // The explore view mounts only after the out-in leave transition, so focus
  // the input once its template ref appears instead of on the next tick.
  pendingSearchFocus = true;
  setView('explore');
}

watch(
  lookupInputRef,
  (el) => {
    if (el && pendingSearchFocus) {
      pendingSearchFocus = false;
      focusSearchInput();
    }
  },
  {flush: 'post'},
);

async function loadServiceMeta(): Promise<void> {
  try {
    const resp = await fetch('/api/v1/meta', {headers: JSON_HEADERS});
    if (!resp.ok) {
      return;
    }
    const env = (await resp.json()) as ApiEnvelope<ServiceMeta>;
    serviceMeta.value = env.data;
  } catch {
    // Non-blocking metadata enrichment.
  }
}

async function loadDailyHistory(options: {revalidate?: boolean} = {}): Promise<void> {
  const reqSeq = ++dailyHistorySeq;
  try {
    const resp = await fetch('/api/v1/daily/history?days=5', {
      headers: JSON_HEADERS,
      ...(options.revalidate ? {cache: 'no-cache' as RequestCache} : {}),
    });
    if (reqSeq !== dailyHistorySeq || !resp.ok) {
      return;
    }
    const env = (await resp.json()) as ApiEnvelope<DailyEdition[]>;
    if (reqSeq !== dailyHistorySeq) {
      return;
    }
    if (Array.isArray(env.data)) {
      historyEditions.value = env.data.map((item) => ({
        date: item.date,
        word: item.word?.word ?? '',
      }));
    }
  } catch {
    // Ignore history load errors.
  }
}

/**
 * Records the server-local date and timezone from a daily response, and the
 * next midnight when `countdown` is set. Only a revalidated `/api/v1/daily`
 * response may set the countdown: past editions are cached for a day
 * (`immutable`), so the seconds-to-midnight they carry can be hours stale.
 */
function applyServerClock(meta: ResponseMeta, options: {countdown?: boolean} = {}): void {
  if (meta.server_date && (!dailyServerDate.value || meta.server_date >= dailyServerDate.value)) {
    dailyServerDate.value = meta.server_date;
  }
  if (meta.server_timezone) {
    dailyServerTimezone.value = meta.server_timezone;
  }
  if (
    options.countdown &&
    typeof meta.next_rollover_in_sec === 'number' &&
    Number.isFinite(meta.next_rollover_in_sec)
  ) {
    serverClockVerified = true;
    const remaining = Math.max(1, Math.floor(meta.next_rollover_in_sec));
    rolloverDeadlineMs = Date.now() + remaining * 1000;
    rolloverRemainingSec.value = remaining;
    rolloverRefreshPending = false;
  }
}

/**
 * Shows a load failure. By default the card is cleared so another date's card is
 * never left under the requested date; `keepEdition` keeps it when the date
 * label is not moving (a failed midnight refresh of today's edition).
 */
function showDailyFailure(message: UiMessage, keepEdition = false): void {
  dailyError.value = message;
  if (!keepEdition) {
    dailyEdition.value = null;
    dailyFallbackFrom.value = '';
  }
}

function abortDailyRequest(): void {
  dailySeq += 1;
  dailyAbort?.abort();
  dailyAbort = null;
  pendingDailyDate = null;
}

async function reloadTodayFromInitialUrl(): Promise<void> {
  syncDateQueryParam(null);
  selectedDate.value = '';
  await loadDailyEdition('');
}

async function loadDailyEdition(
  dateParam = '',
  options: DailyLoadOptions = {},
): Promise<void> {
  const reqSeq = ++dailySeq;
  dailyAbort?.abort();
  const controller = new AbortController();
  dailyAbort = controller;
  pendingDailyDate = dateParam;
  lastDailyRequest = {dateParam, options};
  dailyError.value = null;
  if (
    options.fromInitialUrl &&
    dateParam &&
    maxSelectableDate.value &&
    dateParam > maxSelectableDate.value
  ) {
    await reloadTodayFromInitialUrl();
    return;
  }
  // Point the URL at the requested date now, so a failed load still links to it.
  syncDateQueryParam(dateParam && dateParam !== maxSelectableDate.value ? dateParam : null);
  const query = dateParam ? `?date=${encodeURIComponent(dateParam)}` : '';
  try {
    const resp = await fetch(`/api/v1/daily${query}`, {
      headers: JSON_HEADERS,
      signal: controller.signal,
      // Today's response carries the live countdown; revalidate rather than reuse a cached copy.
      ...(dateParam ? {} : {cache: 'no-cache' as RequestCache}),
    });
    if (reqSeq !== dailySeq) {
      return;
    }
    if (!resp.ok) {
      if (options.fromInitialUrl && dateParam && resp.status === 400) {
        await reloadTodayFromInitialUrl();
        return;
      }
      const errBody = (await resp.json().catch(() => null)) as {detail?: string} | null;
      if (reqSeq !== dailySeq) {
        return;
      }
      showDailyFailure(
        errBody?.detail
          ? rawMessage(errBody.detail)
          : keyedMessage('today.loadFailed', {status: resp.status}),
        options.keepEditionOnFailure,
      );
      return;
    }
    const env = (await resp.json()) as ApiEnvelope<DailyEdition>;
    if (reqSeq !== dailySeq) {
      return;
    }
    applyServerClock(env.meta, {countdown: !dateParam});
    if (
      options.fromInitialUrl &&
      dateParam &&
      maxSelectableDate.value &&
      dateParam > maxSelectableDate.value
    ) {
      await reloadTodayFromInitialUrl();
      return;
    }
    dailyEdition.value = env.data;
    dailyFallbackFrom.value = env.meta.fallback_from_date ?? '';
    selectedDate.value = dateParam || env.data.date;
    syncDateQueryParam(
      !dateParam || (maxSelectableDate.value && dateParam === maxSelectableDate.value)
        ? null
        : dateParam,
    );
    if (dateParam) {
      ensureServerClock();
    }
  } catch {
    if (reqSeq === dailySeq) {
      showDailyFailure(keyedMessage('today.networkError'), options.keepEditionOnFailure);
    }
  } finally {
    if (reqSeq === dailySeq) {
      dailyAbort = null;
      pendingDailyDate = null;
    }
  }
}

function retryDailyEdition(): void {
  void loadDailyEdition(lastDailyRequest.dateParam, lastDailyRequest.options);
}

function stepEditionDate(delta: number): void {
  const current = activeEditionDate.value;
  if (!current || !isValidIsoDate(current)) {
    return;
  }
  const target = addDaysIso(current, delta);
  if (maxSelectableDate.value && target > maxSelectableDate.value) {
    return;
  }
  closeDateMenu();
  dailyTransitionName.value = delta < 0 ? 'word-prev' : 'word-next';
  selectedDate.value = target;
  if (maxSelectableDate.value && target === maxSelectableDate.value) {
    syncDateQueryParam(null);
    void loadDailyEdition('');
  } else {
    void loadDailyEdition(target);
  }
}

function selectHistoryDate(dateStr: string): void {
  closeDateMenu({restoreFocus: true});
  if (selectedDate.value && dateStr !== selectedDate.value) {
    dailyTransitionName.value = dateStr < selectedDate.value ? 'word-prev' : 'word-next';
  } else {
    dailyTransitionName.value = 'card-fade';
  }
  selectedDate.value = dateStr;
  if (maxSelectableDate.value && dateStr === maxSelectableDate.value) {
    syncDateQueryParam(null);
    void loadDailyEdition('');
  } else {
    void loadDailyEdition(dateStr);
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** Opens a calendar day's edition and brings its card into view. */
function onCalendarSelect(dateStr: string): void {
  const alreadyShown =
    dateStr === activeEditionDate.value && dailyEdition.value?.date === dateStr && !dailyError.value;
  if (!alreadyShown) {
    selectHistoryDate(dateStr);
  }
  const bar = editionBarRef.value;
  if (bar && typeof bar.scrollIntoView === 'function') {
    bar.scrollIntoView({behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'nearest'});
  }
}

function openCalendarFromMenu(): void {
  closeDateMenu();
  void nextTick(() => calendarRef.value?.reveal());
}

function resetToToday(): void {
  closeDateMenu();
  dailyTransitionName.value = 'word-next';
  selectedDate.value = maxSelectableDate.value;
  syncDateQueryParam(null);
  void loadDailyEdition('');
}

function openDateMenu(): void {
  dateMenuOpen.value = true;
  void nextTick(() => {
    const root = datePopoverRef.value;
    const target =
      root?.querySelector<HTMLElement>('.edition-history-row.is-active') ??
      root?.querySelector<HTMLElement>('button, input');
    target?.focus();
  });
}

function closeDateMenu(options: {restoreFocus?: boolean} = {}): void {
  if (!dateMenuOpen.value) {
    return;
  }
  dateMenuOpen.value = false;
  if (options.restoreFocus) {
    void nextTick(() => dateTriggerRef.value?.focus());
  }
}

function toggleDateMenu(): void {
  if (dateMenuOpen.value) {
    closeDateMenu();
  } else {
    openDateMenu();
  }
}

function onDateMenuFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget as Node | null;
  // A null target means a click on something unfocusable; the outside-pointer
  // handler covers real outside clicks, so only close when focus moved elsewhere.
  if (next && dateMenuRef.value && !dateMenuRef.value.contains(next)) {
    closeDateMenu();
  }
}

function isLexicalWord(value: unknown): value is LexicalWord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return typeof candidate.word === 'string' && candidate.word.trim().length > 0;
}

/** Abandons any in-flight exact lookup and releases the lookup button. */
function cancelLookupRequest(): void {
  lookupSeq += 1;
  lookupAbort?.abort();
  lookupAbort = null;
  isLookingUp.value = false;
}

function clearLookupFeedback(): void {
  lookupError.value = null;
  lookupNotFoundQuery.value = '';
}

async function applyRandomFilters(): Promise<void> {
  randomTransitionName.value = 'card-fade';
  cancelLookupRequest();
  lookedUpWord.value = null;
  clearLookupFeedback();
  await prefetch.resetWithFilters(filters);
}

function selectQuickCefr(level: string): void {
  if (filters.cefr === level) {
    return;
  }
  filters.cefr = level;
  void applyRandomFilters();
}

function removeFilter(key: FilterKey): void {
  if (key === 'ipaVariant') {
    filters.ipaVariant = 'both';
  } else {
    filters[key] = '';
  }
  void applyRandomFilters();
}

function resetAllFilters(): void {
  filters.cefr = '';
  filters.pos = '';
  filters.tag = '';
  filters.ipaVariant = 'both';
  void applyRandomFilters();
}

function showPreviousRandomWord(): void {
  randomTransitionName.value = 'word-prev';
  cancelLookupRequest();
  clearLookupFeedback();
  if (lookedUpWord.value !== null && prefetch.currentWord.value !== null) {
    lookedUpWord.value = null;
    return;
  }
  lookedUpWord.value = null;
  prefetch.previousWord();
}

async function showNextRandomWord(): Promise<void> {
  if (!canGoNextRandom.value) {
    return;
  }
  randomTransitionName.value = 'word-next';
  cancelLookupRequest();
  lookedUpWord.value = null;
  clearLookupFeedback();
  await prefetch.nextWord();
}

function countAsciiLetters(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
      count += 1;
    }
  }
  return count;
}

function highlightMatchSegments(
  word: string,
  query: string,
): Array<{text: string; match: boolean}> {
  const q = query.trim().toLowerCase();
  if (!q) {
    return [{text: word, match: false}];
  }
  const idx = word.toLowerCase().indexOf(q);
  if (idx < 0) {
    return [{text: word, match: false}];
  }
  const segments: Array<{text: string; match: boolean}> = [];
  if (idx > 0) {
    segments.push({text: word.slice(0, idx), match: false});
  }
  segments.push({text: word.slice(idx, idx + q.length), match: true});
  if (idx + q.length < word.length) {
    segments.push({text: word.slice(idx + q.length), match: false});
  }
  return segments;
}

function firstSenseSummary(word: LexicalWord): string {
  const sense = word.senses?.[0];
  if (!sense) {
    return '';
  }
  const text = (i18n.locale.value === 'en' ? (sense.en || sense.zh) : (sense.zh || sense.en)) ?? '';
  return sense.pos ? `${sense.pos}. ${text}` : text;
}

function closeSuggestions(): void {
  suggestionsOpen.value = false;
  activeSuggestionIndex.value = -1;
}

/** Cancels the debounce timer and aborts any in-flight suggestion request. */
function cancelPendingSuggestionSearch(): void {
  if (searchDebounceTimer !== null) {
    window.clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
  }
  searchSuggestSeq += 1;
  searchSuggestAbort?.abort();
  searchSuggestAbort = null;
  isSearchingSuggestions.value = false;
}

function ipaVariantQuery(): string {
  return filters.ipaVariant !== 'both' ? filters.ipaVariant : '';
}

async function fetchFuzzySuggestions(query: string): Promise<void> {
  const reqSeq = ++searchSuggestSeq;
  const controller = new AbortController();
  searchSuggestAbort = controller;
  isSearchingSuggestions.value = true;
  // Open now so a slow request shows the "searching" row.
  suggestionsOpen.value = true;
  try {
    const params = new URLSearchParams({q: query, limit: '8'});
    const variant = ipaVariantQuery();
    if (variant) {
      params.set('ipa_variant', variant);
    }
    const resp = await fetch(`/api/v1/dictionary?${params.toString()}`, {
      headers: JSON_HEADERS,
      signal: controller.signal,
    });
    if (reqSeq !== searchSuggestSeq) {
      return;
    }
    if (!resp.ok) {
      searchSuggestions.value = [];
      closeSuggestions();
      return;
    }
    const parsed = (await resp.json().catch(() => null)) as {data?: unknown} | null;
    if (reqSeq !== searchSuggestSeq) {
      return;
    }
    const items = Array.isArray(parsed?.data) ? parsed.data.filter(isLexicalWord) : [];
    searchSuggestions.value = items;
    suggestionsOpen.value = items.length > 0;
    activeSuggestionIndex.value = -1;
  } catch {
    if (reqSeq === searchSuggestSeq) {
      searchSuggestions.value = [];
      closeSuggestions();
    }
  } finally {
    if (reqSeq === searchSuggestSeq) {
      isSearchingSuggestions.value = false;
      searchSuggestAbort = null;
    }
  }
}

function onLookupInput(): void {
  clearLookupFeedback();
  if (!lookupQuery.value) {
    clearLookup();
    return;
  }
  // The in-flight result would answer a query the reader has already changed.
  cancelLookupRequest();
  cancelPendingSuggestionSearch();
  if (countAsciiLetters(lookupQuery.value) < MIN_SUGGESTION_LETTERS) {
    searchSuggestions.value = [];
    closeSuggestions();
    return;
  }
  const snapshotQuery = lookupQuery.value;
  searchDebounceTimer = window.setTimeout(() => {
    searchDebounceTimer = null;
    void fetchFuzzySuggestions(snapshotQuery);
  }, SUGGESTION_DEBOUNCE_MS);
}

function onLookupFocus(): void {
  if (
    countAsciiLetters(lookupQuery.value) >= MIN_SUGGESTION_LETTERS &&
    searchSuggestions.value.length > 0
  ) {
    suggestionsOpen.value = true;
  }
}

function moveActiveSuggestion(nextIndex: number): void {
  activeSuggestionIndex.value = nextIndex;
  void nextTick(() => {
    const el = document.getElementById(suggestionOptionId(nextIndex));
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({block: 'nearest'});
    }
  });
}

function onLookupKeydown(event: KeyboardEvent): void {
  if (!suggestionsListVisible.value) {
    return;
  }
  const total = searchSuggestions.value.length;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    moveActiveSuggestion((activeSuggestionIndex.value + 1) % total);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    moveActiveSuggestion((activeSuggestionIndex.value - 1 + total) % total);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    closeSuggestions();
  } else if (event.key === 'Enter' && activeSuggestionIndex.value >= 0) {
    const picked = searchSuggestions.value[activeSuggestionIndex.value];
    if (picked) {
      event.preventDefault();
      selectSearchSuggestion(picked);
    }
  }
}

function selectSearchSuggestion(item: LexicalWord): void {
  cancelPendingSuggestionSearch();
  lookupQuery.value = item.word;
  searchSuggestions.value = [];
  closeSuggestions();
  // Show the suggestion immediately; the exact lookup then adds examples.
  lookedUpWord.value = item;
  void lookupExactWord();
}

function clearLookup(): void {
  cancelPendingSuggestionSearch();
  cancelLookupRequest();
  searchSuggestions.value = [];
  closeSuggestions();
  lookupQuery.value = '';
  clearLookupFeedback();
  lookedUpWord.value = null;
}

async function lookupExactWord(): Promise<void> {
  cancelPendingSuggestionSearch();
  closeSuggestions();
  cancelLookupRequest();
  const reqSeq = lookupSeq;
  const query = lookupQuery.value;
  clearLookupFeedback();
  if (!query) {
    lookedUpWord.value = null;
    return;
  }
  randomTransitionName.value = 'card-fade';
  isLookingUp.value = true;
  const controller = new AbortController();
  lookupAbort = controller;
  try {
    const variant = ipaVariantQuery();
    const suffix = variant ? `?ipa_variant=${variant}` : '';
    const resp = await fetch(`/api/v1/dictionary/${encodeURIComponent(query)}${suffix}`, {
      headers: JSON_HEADERS,
      signal: controller.signal,
    });
    if (reqSeq !== lookupSeq) {
      return;
    }
    if (!resp.ok) {
      if (resp.status === 404) {
        lookupNotFoundQuery.value = query;
        return;
      }
      const errBody = (await resp.json().catch(() => null)) as {detail?: string} | null;
      if (reqSeq !== lookupSeq) {
        return;
      }
      lookupError.value = errBody?.detail
        ? rawMessage(errBody.detail)
        : keyedMessage('explore.lookupFailedStatus', {status: resp.status});
      return;
    }
    const parsed = (await resp.json().catch(() => null)) as {data?: unknown} | null;
    if (reqSeq !== lookupSeq) {
      return;
    }
    if (parsed === null || !isLexicalWord(parsed.data)) {
      lookupError.value = keyedMessage('explore.lookupFailedFormat', {query});
      return;
    }
    lookedUpWord.value = parsed.data;
  } catch {
    if (reqSeq === lookupSeq) {
      lookupError.value = keyedMessage('explore.lookupError');
    }
  } finally {
    if (reqSeq === lookupSeq) {
      isLookingUp.value = false;
      lookupAbort = null;
    }
  }
}

async function loadRandomQuote(): Promise<void> {
  if (isLoadingQuote.value) {
    return;
  }
  isLoadingQuote.value = true;
  try {
    const resp = await fetch('/api/v1/quotes/random?count=1', {headers: JSON_HEADERS});
    if (!resp.ok) {
      return;
    }
    const env = (await resp.json()) as ApiEnvelope<BilingualQuote[]>;
    randomQuote.value = env.data[0] ?? null;
  } catch {
    // Keep existing quote if transient network error occurs.
  } finally {
    isLoadingQuote.value = false;
  }
}

/** Refreshes only the server clock (date, timezone, next midnight), not the shown edition. */
async function refreshServerClock(): Promise<void> {
  try {
    const resp = await fetch('/api/v1/daily', {headers: JSON_HEADERS, cache: 'no-cache'});
    if (!resp.ok) {
      return;
    }
    const env = (await resp.json()) as ApiEnvelope<DailyEdition>;
    applyServerClock(env.meta, {countdown: true});
  } catch {
    // Retried on the next visibilitychange via rolloverRefreshPending.
  }
}

/** Starts the countdown when only past editions have been loaded (e.g. a `?date=` link). */
function ensureServerClock(): void {
  if (rolloverDeadlineMs !== null || rolloverRefreshInFlight || clockRefreshInFlight) {
    return;
  }
  clockRefreshInFlight = true;
  void refreshServerClock().finally(() => {
    clockRefreshInFlight = false;
    if (rolloverDeadlineMs === null) {
      rolloverRefreshPending = true;
    }
  });
}

function triggerRolloverRefresh(): void {
  if (rolloverRefreshInFlight) {
    return;
  }
  // Readers on today's edition move to the new day; readers browsing an older
  // date keep their page and only get a fresh server clock and history list.
  const followToday =
    !selectedDate.value ||
    (serverClockVerified &&
      Boolean(maxSelectableDate.value) &&
      selectedDate.value === maxSelectableDate.value);
  rolloverDeadlineMs = null;
  rolloverRemainingSec.value = 0;
  rolloverRefreshInFlight = true;
  rolloverRefreshPending = false;
  const editionTask = followToday
    ? loadDailyEdition('', {keepEditionOnFailure: true})
    : refreshServerClock();
  void Promise.all([editionTask, loadDailyHistory({revalidate: true})]).finally(() => {
    rolloverRefreshInFlight = false;
    if (rolloverDeadlineMs === null) {
      rolloverRefreshPending = true;
    }
  });
}

function syncRolloverCountdown(): void {
  if (rolloverDeadlineMs === null) {
    return;
  }
  const remaining = Math.ceil((rolloverDeadlineMs - Date.now()) / 1000);
  if (remaining > 0) {
    rolloverRemainingSec.value = remaining;
  } else {
    triggerRolloverRefresh();
  }
}

function handleVisibilityChange(): void {
  if (typeof document === 'undefined' || document.visibilityState !== 'visible') {
    return;
  }
  if (rolloverDeadlineMs !== null) {
    syncRolloverCountdown();
  } else if (rolloverRefreshPending) {
    triggerRolloverRefresh();
  }
}

function handleOutsidePointerDown(event: PointerEvent): void {
  const target = event.target as Node | null;
  if (dateMenuOpen.value && dateMenuRef.value && target && !dateMenuRef.value.contains(target)) {
    closeDateMenu();
  }
  if (suggestionsOpen.value && searchBoxRef.value && target && !searchBoxRef.value.contains(target)) {
    closeSuggestions();
  }
}

function handleGlobalKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && dateMenuOpen.value) {
    closeDateMenu({restoreFocus: true});
    return;
  }
  const target = event.target as HTMLElement | null;
  const tagName = target?.tagName;
  const isTyping =
    tagName === 'INPUT' ||
    tagName === 'TEXTAREA' ||
    tagName === 'SELECT' ||
    target?.isContentEditable;
  if (isTyping || event.metaKey || event.ctrlKey || event.altKey) {
    return;
  }
  if (event.key === '/') {
    event.preventDefault();
    focusQuickSearch();
    return;
  }
  if (activeView.value === 'explore') {
    if (event.key === 'ArrowRight' && canGoNextRandom.value) {
      event.preventDefault();
      void showNextRandomWord();
    } else if (event.key === 'ArrowLeft' && canGoBackRandom.value) {
      event.preventDefault();
      showPreviousRandomWord();
    }
  }
}

onMounted(() => {
  normalizeRouteUrl(initialRoute, initialDate);
  void loadServiceMeta();
  if (activeView.value === 'today') {
    ensureTodayLoaded({
      dateParam: initialDate.date,
      fromInitialUrl: initialDate.date.length > 0,
    });
  } else if (activeView.value === 'explore') {
    ensureExploreLoaded();
  }

  countdownTimer = window.setInterval(syncRolloverCountdown, 1000);
  window.addEventListener('popstate', handlePopState);
  document.addEventListener('visibilitychange', handleVisibilityChange);
  document.addEventListener('pointerdown', handleOutsidePointerDown);
  window.addEventListener('keydown', handleGlobalKeydown);
});

onUnmounted(() => {
  abortDailyRequest();
  cancelPendingSuggestionSearch();
  cancelLookupRequest();
  if (countdownTimer !== null) {
    window.clearInterval(countdownTimer);
    countdownTimer = null;
  }
  window.removeEventListener('popstate', handlePopState);
  document.removeEventListener('visibilitychange', handleVisibilityChange);
  document.removeEventListener('pointerdown', handleOutsidePointerDown);
  window.removeEventListener('keydown', handleGlobalKeydown);
});
</script>
