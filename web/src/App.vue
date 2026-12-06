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
          <span class="brand-wordmark">Open Daily English</span>
        </a>

        <nav class="primary-nav" :aria-label="t('nav.aria')">
          <button
            v-for="tab in NAV_TABS"
            :key="tab.id"
            type="button"
            class="nav-link"
            :class="{'nav-link-active': activeView === tab.id}"
            :data-label="t(tab.labelKey)"
            :aria-current="activeView === tab.id ? 'page' : undefined"
            @click="setView(tab.id)"
          >
            {{ t(tab.labelKey) }}
          </button>
        </nav>

        <div class="topbar-actions">
          <button
            type="button"
            class="icon-btn"
            :aria-label="t('topbar.searchAria')"
            :title="t('topbar.searchTitle')"
            @click="focusQuickSearch"
          >
            <AppIcon name="search" :size="17" />
          </button>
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
            :aria-label="t('topbar.themeAria', {label: localizedThemeLabel})"
            :title="t('topbar.themeTitle', {label: localizedThemeLabel})"
            @click="theme.cycleTheme"
          >
            <Transition name="icon-swap" mode="out-in">
              <AppIcon
                :key="theme.preference.value"
                :name="themeIconName"
                :size="17"
              />
            </Transition>
          </button>
        </div>
      </div>
    </header>

    <main
      class="page-container"
      :class="{'page-container-wide': activeView === 'docs'}"
    >
      <Transition name="view-fade" mode="out-in">
        <!-- View 1: Today -->
        <section
          v-if="activeView === 'today'"
          key="today"
          class="reading-stage"
          :aria-label="t('today.stageAria')"
        >
          <div class="edition-bar">
            <div class="edition-nav" role="group" :aria-label="t('today.dateAria')">
              <button
                type="button"
                class="edition-step-btn"
                :disabled="!selectedDate"
                :aria-label="t('today.prevDayAria')"
                :title="t('today.prevDayTitle')"
                @click="stepEditionDate(-1)"
              >
                <AppIcon name="chevron-left" :size="15" />
              </button>

              <div ref="dateMenuRef" class="edition-date-popover-wrap">
                <button
                  type="button"
                  class="edition-date-trigger"
                  :class="{'is-open': dateMenuOpen}"
                  :aria-expanded="dateMenuOpen"
                  aria-haspopup="dialog"
                  :title="t('today.dateTitle', {tz: serverTimezoneLabel})"
                  @click="dateMenuOpen = !dateMenuOpen"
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
                      <label class="edition-native-picker">
                        <AppIcon name="calendar" :size="13" />
                        <span>{{ t('today.pickAnyDate') }}</span>
                        <input
                          id="daily-date-input"
                          v-model="selectedDate"
                          class="edition-hidden-date-input"
                          type="date"
                          :max="maxSelectableDate"
                          :aria-label="t('today.dateAria')"
                          @change="onDateInputChange"
                        >
                      </label>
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
              <AppIcon name="clock" :size="13" class="rollover-icon" />
              <span class="rollover-prefix">{{ t('today.rolloverPrefix') }}</span>
              <span class="rollover-time">{{ formattedRollover }}</span>
            </span>
          </div>

          <div v-if="dailyError" class="alert-banner" role="alert">
            <AppIcon name="alert" :size="15" />
            <span>{{ dailyError }}</span>
            <button type="button" class="btn-link alert-retry" @click="loadDailyEdition(selectedDate)">
              {{ t('today.retry') }}
            </button>
          </div>

          <div
            v-if="dailyMeta?.fallback_from_date"
            class="notice-banner"
            role="status"
          >
            <template
              v-if="dailyEdition && dailyEdition.date !== dailyMeta.fallback_from_date"
            >
              {{ t('today.fallbackWithDate', {from: dailyMeta.fallback_from_date, to: dailyEdition.date}) }}
            </template>
            <template v-else>
              {{ t('today.fallbackLatest', {from: dailyMeta.fallback_from_date}) }}
            </template>
          </div>

          <Transition :name="dailyTransitionName" mode="out-in">
            <div v-if="dailyEdition" :key="`${dailyEdition.date}-${dailyEdition.word.id}`">
              <WordCard :word="dailyEdition.word">
                <QuoteBox :quote="dailyEdition.quote" />
              </WordCard>
            </div>
            <div v-else-if="!dailyError" key="daily-skeleton" class="word-card skeleton-word" aria-busy="true" :aria-label="t('today.loadingAria')">
              <div class="skeleton-line skeleton-title" />
              <div class="skeleton-pill-row">
                <div class="skeleton-line skeleton-pill" />
                <div class="skeleton-line skeleton-pill" />
              </div>
              <div class="skeleton-divider" />
              <div class="skeleton-line skeleton-w-85" />
              <div class="skeleton-line skeleton-w-70" />
              <div class="skeleton-line skeleton-w-45" />
            </div>
          </Transition>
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
              <div class="search-field">
                <AppIcon name="search" :size="16" class="search-leading-icon" />
                <input
                  ref="lookupInputRef"
                  v-model.trim="lookupQuery"
                  class="search-input"
                  type="search"
                  :placeholder="t('explore.searchPlaceholder')"
                  :aria-label="t('explore.searchAria')"
                  @input="onLookupInput"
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
              </div>
              <button
                type="submit"
                class="btn btn-secondary"
                :disabled="isLookingUp"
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

          <Transition name="drawer-slide">
            <div
              v-if="filterDrawerOpen"
              id="explore-filter-drawer"
              class="filter-drawer"
              :aria-label="t('explore.filterDrawerAria')"
            >
              <div class="filter-grid">
                <label class="filter-field">
                  <span class="filter-field-label">{{ t('explore.cefrLabel') }}</span>
                  <select
                    id="filter-cefr"
                    v-model="filters.cefr"
                    class="control-select"
                    :aria-label="t('explore.cefrAria')"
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
                    :aria-label="t('explore.posAria')"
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
                    :aria-label="t('explore.tagAria')"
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
                    :aria-label="t('explore.ipaAria')"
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
            v-if="lookupNotFoundMessage"
            class="notice-banner notice-banner-inline"
            role="status"
          >
            <span>{{ lookupNotFoundMessage }}</span>
            <button type="button" class="btn-link" @click="clearLookup">
              {{ t('explore.clearLookupBtn') }}
            </button>
          </div>

          <div
            v-else-if="prefetch.errorMessage.value || lookupError"
            class="alert-banner"
            role="alert"
          >
            <AppIcon name="alert" :size="15" />
            <span>{{ lookupError || prefetch.errorMessage.value }}</span>
          </div>

          <Transition :name="randomTransitionName" mode="out-in">
            <div
              v-if="displayedRandomWord"
              :key="`${displayedRandomWord.id}-${displayedRandomWord.word}`"
            >
              <WordCard :word="displayedRandomWord" />
            </div>
            <div
              v-else-if="prefetch.isLoading.value"
              key="random-skeleton"
              class="word-card skeleton-word"
              aria-busy="true"
              :aria-label="t('explore.loadingAria')"
            >
              <div class="skeleton-line skeleton-title" />
              <div class="skeleton-pill-row">
                <div class="skeleton-line skeleton-pill" />
                <div class="skeleton-line skeleton-pill" />
              </div>
              <div class="skeleton-divider" />
              <div class="skeleton-line skeleton-w-85" />
              <div class="skeleton-line skeleton-w-70" />
            </div>
            <div
              v-else
              key="random-empty"
              class="empty-state-card"
            >
              <AppIcon name="search" :size="22" class="empty-state-icon" />
              <p class="empty-state-text">{{ t('explore.emptyFilter') }}</p>
              <button
                v-if="activeFilterCount > 0"
                type="button"
                class="btn btn-secondary"
                @click="resetAllFilters"
              >
                {{ t('explore.resetFilters') }}
              </button>
            </div>
          </Transition>

          <div class="explore-action-bar">
            <div class="btn-group">
              <button
                type="button"
                class="btn btn-secondary"
                :disabled="!canGoBackRandom"
                :title="t('explore.prevWordTitle')"
                @click="showPreviousRandomWord"
              >
                <AppIcon name="arrow-left" :size="15" />
                <span>{{ t('explore.prevWord') }}</span>
              </button>
              <button
                type="button"
                class="btn btn-primary"
                :disabled="prefetch.isLoading.value"
                :title="t('explore.nextWordTitle')"
                @click="showNextRandomWord"
              >
                <span>{{ t('explore.nextWord') }}</span>
                <AppIcon name="arrow-right" :size="15" />
              </button>
            </div>

            <button
              type="button"
              class="btn btn-ghost"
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
          </div>

          <Transition name="quote-fade" mode="out-in">
            <QuoteBox
              v-if="randomQuote"
              :key="randomQuote.en"
              :quote="randomQuote"
            />
          </Transition>
        </section>

        <!-- View 3: API Documentation -->
        <DocsView v-else key="docs" />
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
          <span>GitHub</span>
        </a>
      </div>
    </footer>
  </div>
</template>

<script setup lang="ts">
import {computed, nextTick, onMounted, onUnmounted, reactive, ref} from 'vue';
import AppIcon, {type IconName} from './components/AppIcon.vue';
import DocsView from './components/DocsView.vue';
import QuoteBox from './components/QuoteBox.vue';
import WordCard from './components/WordCard.vue';
import {
  initLocalePreference,
  translateThemeLabel,
  useI18n,
  type MessageKey,
} from './composables/i18n';
import {useWordPrefetchQueue} from './composables/prefetch_queue';
import {useTheme} from './composables/theme';
import type {
  ApiEnvelope,
  BilingualQuote,
  DailyEdition,
  LexicalWord,
  RandomFilterOptions,
  ResponseMeta,
  ServiceMeta,
  TagStat,
} from './types';

type ActiveView = 'today' | 'explore' | 'docs';
type FilterKey = 'cefr' | 'pos' | 'tag' | 'ipaVariant';

interface HistoryEditionItem {
  date: string;
  word: string;
}

const NAV_TABS: readonly {id: ActiveView; labelKey: MessageKey}[] = [
  {id: 'today', labelKey: 'nav.today'},
  {id: 'explore', labelKey: 'nav.explore'},
  {id: 'docs', labelKey: 'nav.docs'},
];

const i18n = useI18n();
const {t} = i18n;
const theme = useTheme();
const activeView = ref<ActiveView>('today');
const serviceMeta = ref<ServiceMeta | null>(null);
const dailyEdition = ref<DailyEdition | null>(null);
const dailyMeta = ref<ResponseMeta | null>(null);
const dailyError = ref<string>('');
const selectedDate = ref<string>('');
const historyEditions = ref<HistoryEditionItem[]>([]);
const rolloverRemainingSec = ref<number>(0);
const dateMenuOpen = ref<boolean>(false);
const dateMenuRef = ref<HTMLElement | null>(null);
const dailyTransitionName = ref<'card-fade' | 'word-next' | 'word-prev'>('card-fade');

const filters = reactive<RandomFilterOptions>({
  cefr: '',
  pos: '',
  tag: '',
  ipaVariant: 'both',
});

const filterDrawerOpen = ref<boolean>(false);
const lookupInputRef = ref<HTMLInputElement | null>(null);
const randomTransitionName = ref<'card-fade' | 'word-next' | 'word-prev'>('card-fade');

const prefetch = useWordPrefetchQueue(filters);
const lookedUpWord = ref<LexicalWord | null>(null);
const lookupQuery = ref<string>('');
const lookupError = ref<string>('');
const lookupNotFoundMessage = ref<string>('');
const isLookingUp = ref<boolean>(false);
const randomQuote = ref<BilingualQuote | null>(null);
const isLoadingQuote = ref<boolean>(false);

let countdownTimer: number | null = null;
let rolloverDeadlineMs: number | null = null;
let rolloverRefreshInFlight = false;
let rolloverRefreshPending = false;
let dailySeq = 0;
let lookupSeq = 0;

const localizedThemeLabel = computed<string>(() =>
  translateThemeLabel(theme.preference.value),
);

const themeIconName = computed<IconName>(() => {
  if (theme.preference.value === 'light') {
    return 'sun';
  }
  if (theme.preference.value === 'dark') {
    return 'moon';
  }
  return 'monitor';
});

const serviceVersion = computed<string>(
  () => serviceMeta.value?.version?.trim() ?? '',
);

const serverTimezoneLabel = computed<string>(
  () =>
    dailyMeta.value?.server_timezone ??
    serviceMeta.value?.server_timezone ??
    'Local',
);

const maxSelectableDate = computed<string>(
  () => dailyMeta.value?.server_date ?? serviceMeta.value?.server_date ?? '',
);

const isViewingHistoryDate = computed<boolean>(
  () =>
    Boolean(selectedDate.value) &&
    Boolean(maxSelectableDate.value) &&
    selectedDate.value !== maxSelectableDate.value,
);

const formattedEditionDate = computed<string>(() => {
  const iso = selectedDate.value || maxSelectableDate.value;
  if (!iso || !isValidIsoDate(iso)) {
    return iso || '—';
  }
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (i18n.locale.value === 'zh-CN') {
    return `${y}年${m}月${d}日`;
  }
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(dt);
  } catch {
    return iso;
  }
});

const formattedEditionWeekday = computed<string>(() => {
  const iso = selectedDate.value || maxSelectableDate.value;
  if (!iso || !isValidIsoDate(iso)) {
    return '';
  }
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  try {
    return new Intl.DateTimeFormat(
      i18n.locale.value === 'zh-CN' ? 'zh-CN' : 'en-US',
      {timeZone: 'UTC', weekday: 'short'},
    ).format(dt);
  } catch {
    return '';
  }
});

const availableTags = computed<TagStat[]>(
  () => serviceMeta.value?.tags ?? [],
);

const activeFilterChips = computed<Array<{key: FilterKey; label: string}>>(() => {
  const chips: Array<{key: FilterKey; label: string}> = [];
  if (filters.cefr) {
    chips.push({key: 'cefr', label: `CEFR ${filters.cefr}`});
  }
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

const activeFilterCount = computed<number>(() => activeFilterChips.value.length);

const displayedRandomWord = computed<LexicalWord | null>(
  () => lookedUpWord.value ?? prefetch.currentWord.value,
);

const canGoBackRandom = computed<boolean>(
  () =>
    prefetch.canGoBack.value ||
    (lookedUpWord.value !== null && prefetch.currentWord.value !== null),
);

const formattedRollover = computed<string>(() => {
  const total = Math.max(0, rolloverRemainingSec.value);
  const hrs = String(Math.floor(total / 3600)).padStart(2, '0');
  const mins = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const secs = String(total % 60).padStart(2, '0');
  return `${hrs}:${mins}:${secs}`;
});

function formatShortDate(isoDate: string): string {
  return isoDate.length >= 10 ? isoDate.slice(5) : isoDate;
}

function addDaysIso(isoDate: string, delta: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function readInitialViewFromUrl(): ActiveView {
  if (typeof window === 'undefined') {
    return 'today';
  }
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('view');
  if (raw === 'explore' || raw === 'docs' || raw === 'today') {
    return raw;
  }
  return 'today';
}

function syncViewQueryParam(view: ActiveView): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) {
    return;
  }
  const url = new URL(window.location.href);
  if (view === 'today') {
    url.searchParams.delete('view');
  } else {
    url.searchParams.set('view', view);
  }
  const nextUrl = `${url.pathname}${url.search}${url.hash}`;
  const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (nextUrl !== currentUrl) {
    window.history.replaceState(window.history.state, '', nextUrl);
  }
}

function setView(view: ActiveView): void {
  dateMenuOpen.value = false;
  activeView.value = view;
  syncViewQueryParam(view);
}

function focusQuickSearch(): void {
  setView('explore');
  void nextTick(() => {
    lookupInputRef.value?.focus();
    lookupInputRef.value?.select();
  });
}

async function loadServiceMeta(): Promise<void> {
  try {
    const resp = await fetch('/api/v1/meta', {
      headers: {Accept: 'application/json'},
    });
    if (!resp.ok) {
      return;
    }
    const env = (await resp.json()) as ApiEnvelope<ServiceMeta>;
    serviceMeta.value = env.data;
  } catch {
    // Non-blocking metadata enrichment.
  }
}

async function loadDailyHistory(): Promise<void> {
  try {
    const resp = await fetch('/api/v1/daily/history?days=5', {
      headers: {Accept: 'application/json'},
    });
    if (!resp.ok) {
      return;
    }
    const env = (await resp.json()) as ApiEnvelope<DailyEdition[]>;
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

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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

function readInitialDateFromUrl(): {date: string; hadInvalid: boolean} {
  if (typeof window === 'undefined') {
    return {date: '', hadInvalid: false};
  }
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('date');
  if (raw === null) {
    return {date: '', hadInvalid: false};
  }
  const trimmed = raw.trim();
  if (!isValidIsoDate(trimmed)) {
    return {date: '', hadInvalid: true};
  }
  return {date: trimmed, hadInvalid: false};
}

function syncDateQueryParam(dateStr: string | null): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) {
    return;
  }
  const url = new URL(window.location.href);
  if (dateStr) {
    url.searchParams.set('date', dateStr);
  } else {
    url.searchParams.delete('date');
  }
  const nextUrl = `${url.pathname}${url.search}${url.hash}`;
  const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (nextUrl !== currentUrl) {
    window.history.replaceState(window.history.state, '', nextUrl);
  }
}

async function loadDailyEdition(
  dateParam = '',
  options: {fromInitialUrl?: boolean} = {},
): Promise<void> {
  const reqSeq = ++dailySeq;
  dailyError.value = '';
  if (
    options.fromInitialUrl &&
    dateParam &&
    maxSelectableDate.value &&
    dateParam > maxSelectableDate.value
  ) {
    syncDateQueryParam(null);
    await loadDailyEdition('');
    return;
  }
  const query = dateParam ? `?date=${encodeURIComponent(dateParam)}` : '';
  try {
    const resp = await fetch(`/api/v1/daily${query}`, {
      headers: {Accept: 'application/json'},
    });
    if (reqSeq !== dailySeq) {
      return;
    }
    if (!resp.ok) {
      if (options.fromInitialUrl && dateParam && resp.status === 400) {
        syncDateQueryParam(null);
        await loadDailyEdition('');
        return;
      }
      const errBody = (await resp.json().catch(() => null)) as {detail?: string} | null;
      if (reqSeq !== dailySeq) {
        return;
      }
      dailyError.value = errBody?.detail ?? t('today.loadFailed', {status: resp.status});
      return;
    }
    const env = (await resp.json()) as ApiEnvelope<DailyEdition>;
    if (reqSeq !== dailySeq) {
      return;
    }
    if (
      options.fromInitialUrl &&
      dateParam &&
      env.meta.server_date &&
      dateParam > env.meta.server_date
    ) {
      syncDateQueryParam(null);
      await loadDailyEdition('');
      return;
    }
    dailyEdition.value = env.data;
    dailyMeta.value = env.meta;
    selectedDate.value = env.data.date;
    if (!dateParam || env.data.date === env.meta.server_date) {
      syncDateQueryParam(null);
    } else {
      syncDateQueryParam(env.data.date);
    }
    if (
      typeof env.meta.next_rollover_in_sec === 'number' &&
      Number.isFinite(env.meta.next_rollover_in_sec)
    ) {
      const remaining = Math.max(1, Math.floor(env.meta.next_rollover_in_sec));
      rolloverDeadlineMs = Date.now() + remaining * 1000;
      rolloverRemainingSec.value = remaining;
      rolloverRefreshPending = false;
    }
  } catch (err: unknown) {
    if (reqSeq === dailySeq) {
      dailyError.value =
        err instanceof Error ? err.message : t('today.networkError');
    }
  }
}

function stepEditionDate(delta: number): void {
  const current = selectedDate.value || maxSelectableDate.value;
  if (!current || !isValidIsoDate(current)) {
    return;
  }
  const target = addDaysIso(current, delta);
  if (maxSelectableDate.value && target > maxSelectableDate.value) {
    return;
  }
  dateMenuOpen.value = false;
  dailyTransitionName.value = delta < 0 ? 'word-prev' : 'word-next';
  selectedDate.value = target;
  if (maxSelectableDate.value && target === maxSelectableDate.value) {
    syncDateQueryParam(null);
    void loadDailyEdition('');
  } else {
    void loadDailyEdition(target);
  }
}

function onDateInputChange(): void {
  dateMenuOpen.value = false;
  dailyTransitionName.value = 'card-fade';
  if (!selectedDate.value) {
    resetToToday();
    return;
  }
  void loadDailyEdition(selectedDate.value);
}

function selectHistoryDate(dateStr: string): void {
  dateMenuOpen.value = false;
  if (selectedDate.value && dateStr !== selectedDate.value) {
    dailyTransitionName.value = dateStr < selectedDate.value ? 'word-prev' : 'word-next';
  } else {
    dailyTransitionName.value = 'card-fade';
  }
  selectedDate.value = dateStr;
  void loadDailyEdition(dateStr);
}

function resetToToday(): void {
  dateMenuOpen.value = false;
  dailyTransitionName.value = 'word-next';
  selectedDate.value = maxSelectableDate.value;
  syncDateQueryParam(null);
  void loadDailyEdition('');
}

function isLexicalWord(value: unknown): value is LexicalWord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return typeof candidate.word === 'string' && candidate.word.trim().length > 0;
}

async function applyRandomFilters(): Promise<void> {
  randomTransitionName.value = 'card-fade';
  lookupSeq += 1;
  lookedUpWord.value = null;
  lookupError.value = '';
  lookupNotFoundMessage.value = '';
  await prefetch.resetWithFilters(filters);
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
  lookupSeq += 1;
  lookupError.value = '';
  lookupNotFoundMessage.value = '';
  if (lookedUpWord.value !== null && prefetch.currentWord.value !== null) {
    lookedUpWord.value = null;
    return;
  }
  lookedUpWord.value = null;
  prefetch.previousWord();
}

async function showNextRandomWord(): Promise<void> {
  randomTransitionName.value = 'word-next';
  lookupSeq += 1;
  lookedUpWord.value = null;
  lookupError.value = '';
  lookupNotFoundMessage.value = '';
  await prefetch.nextWord();
}

function onLookupInput(): void {
  if (!lookupQuery.value) {
    clearLookup();
  }
}

function clearLookup(): void {
  lookupQuery.value = '';
  lookupError.value = '';
  lookupNotFoundMessage.value = '';
  lookedUpWord.value = null;
}

async function lookupExactWord(): Promise<void> {
  const reqSeq = ++lookupSeq;
  const query = lookupQuery.value;
  lookupError.value = '';
  lookupNotFoundMessage.value = '';
  if (!query) {
    lookedUpWord.value = null;
    return;
  }
  randomTransitionName.value = 'card-fade';
  isLookingUp.value = true;
  try {
    const encoded = encodeURIComponent(query);
    const resp = await fetch(`/api/v1/dictionary/${encoded}`, {
      headers: {Accept: 'application/json'},
    });
    if (reqSeq !== lookupSeq) {
      return;
    }
    if (!resp.ok) {
      if (resp.status === 404) {
        lookupNotFoundMessage.value = t('explore.notFound', {query});
        return;
      }
      const errBody = (await resp.json().catch(() => null)) as {
        detail?: string;
      } | null;
      if (reqSeq !== lookupSeq) {
        return;
      }
      lookupError.value =
        errBody?.detail ?? t('explore.lookupFailedStatus', {status: resp.status});
      return;
    }
    const parsed = (await resp.json().catch(() => null)) as {
      data?: unknown;
    } | null;
    if (reqSeq !== lookupSeq) {
      return;
    }
    if (parsed === null || !isLexicalWord(parsed.data)) {
      lookupError.value = t('explore.lookupFailedFormat', {query});
      return;
    }
    lookedUpWord.value = parsed.data;
  } catch (err: unknown) {
    if (reqSeq === lookupSeq) {
      lookupError.value = err instanceof Error ? err.message : t('explore.lookupError');
    }
  } finally {
    if (reqSeq === lookupSeq) {
      isLookingUp.value = false;
    }
  }
}

async function loadRandomQuote(): Promise<void> {
  if (isLoadingQuote.value) {
    return;
  }
  isLoadingQuote.value = true;
  try {
    const resp = await fetch('/api/v1/quotes/random?count=1', {
      headers: {Accept: 'application/json'},
    });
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

function triggerRolloverRefresh(): void {
  if (rolloverRefreshInFlight) {
    return;
  }
  rolloverDeadlineMs = null;
  rolloverRemainingSec.value = 0;
  rolloverRefreshInFlight = true;
  rolloverRefreshPending = false;
  void Promise.all([loadDailyEdition(''), loadDailyHistory()]).finally(() => {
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
  if (!dateMenuOpen.value) {
    return;
  }
  const target = event.target as Node | null;
  if (dateMenuRef.value && target && !dateMenuRef.value.contains(target)) {
    dateMenuOpen.value = false;
  }
}

function handleGlobalKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && dateMenuOpen.value) {
    dateMenuOpen.value = false;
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
    if (event.key === 'ArrowRight' && !prefetch.isLoading.value) {
      event.preventDefault();
      void showNextRandomWord();
    } else if (event.key === 'ArrowLeft' && canGoBackRandom.value) {
      event.preventDefault();
      showPreviousRandomWord();
    }
  }
}

onMounted(() => {
  initLocalePreference();
  activeView.value = readInitialViewFromUrl();
  const initialDate = readInitialDateFromUrl();
  if (initialDate.hadInvalid) {
    syncDateQueryParam(null);
  }
  void Promise.all([
    loadServiceMeta(),
    loadDailyEdition(initialDate.date, {
      fromInitialUrl: initialDate.date.length > 0,
    }),
    loadDailyHistory(),
    prefetch.resetWithFilters(filters),
    loadRandomQuote(),
  ]);

  countdownTimer = window.setInterval(syncRolloverCountdown, 1000);
  document.addEventListener('visibilitychange', handleVisibilityChange);
  document.addEventListener('pointerdown', handleOutsidePointerDown);
  window.addEventListener('keydown', handleGlobalKeydown);
});

onUnmounted(() => {
  if (countdownTimer !== null) {
    window.clearInterval(countdownTimer);
    countdownTimer = null;
  }
  document.removeEventListener('visibilitychange', handleVisibilityChange);
  document.removeEventListener('pointerdown', handleOutsidePointerDown);
  window.removeEventListener('keydown', handleGlobalKeydown);
});
</script>
