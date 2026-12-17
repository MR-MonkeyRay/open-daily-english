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

        <nav
          id="desktop-primary-nav"
          ref="primaryNavRef"
          class="primary-nav"
          :aria-label="t('nav.aria')"
        >
          <span ref="primaryGliderRef" class="fx-glider" aria-hidden="true" />
          <button
            v-for="tab in NAV_TABS"
            :key="tab.id"
            :ref="(el) => setNavBtnRef(tab.id, el)"
            type="button"
            class="nav-link"
            :class="{'nav-link-active': activeView === tab.id}"
            :aria-current="activeView === tab.id ? 'page' : undefined"
            @click="setView(tab.id)"
          >
            <AppIcon :name="tab.icon" :size="15" class="nav-link-icon" />
            <span>{{ t(tab.labelKey) }}</span>
            <span
              v-if="tab.id === 'quiz' && dueWrongCount > 0"
              class="nav-badge-count tabular-nums"
            >
              {{ dueWrongCount }}
            </span>
          </button>
        </nav>

        <div class="topbar-actions">
          <button
            id="top-calendar-btn"
            ref="calendarTriggerRef"
            type="button"
            class="icon-btn cal-dock-btn"
            :class="{'is-history-date': today.isViewingHistoryDate.value}"
            :aria-label="t('topbar.calendarAria')"
            :aria-expanded="calendarModalOpen"
            aria-haspopup="dialog"
            :title="t('topbar.calendarTitle')"
            @click="toggleCalendarModal"
          >
            <AppIcon name="calendar" :size="16" />
            <span
              v-if="today.isViewingHistoryDate.value"
              class="cal-dock-dot"
              aria-hidden="true"
            />
          </button>
          <button
            ref="localeBtnRef"
            type="button"
            class="icon-btn locale-toggle-btn"
            :aria-label="t('topbar.localeSwitchAria')"
            :title="t('topbar.localeSwitchTitle')"
            @click="onToggleLocale"
          >
            <span class="locale-toggle-text">
              {{ t('topbar.localeToggleLabel') }}
            </span>
          </button>
          <button
            type="button"
            class="icon-btn theme-toggle-btn"
            :aria-label="t('topbar.themeAria', {label: nextThemeLabel})"
            :title="t('topbar.themeTitle', {label: nextThemeLabel})"
            @click="theme.toggleTheme($event)"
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
      <div
        v-if="activeView === 'explore' && quizReturn"
        class="notice-banner notice-banner-inline quiz-return-banner"
        role="region"
        :aria-label="t('quiz.returnBannerAria')"
      >
        <button
          type="button"
          class="btn-link quiz-return-btn"
          @click="returnToQuiz"
        >
          {{ quizReturnBannerText }}
        </button>
      </div>
      <Transition name="view-fade" mode="out-in" @after-leave="onViewAfterLeave">
        <!-- View 1: Today -->
        <TodayView
          v-if="activeView === 'today'"
          key="today"
          :today="today"
          :dataset-version="serviceMeta?.dataset_version ?? null"
          @start-quiz="setView('quiz')"
        />

        <!-- View 2: Explore -->
        <ExploreView
          v-else-if="activeView === 'explore'"
          ref="exploreViewRef"
          key="explore"
          :explore="explore"
          :available-tags="availableTags"
          :dataset-version="serviceMeta?.dataset_version ?? null"
          @start-quiz="setView('quiz')"
        />

        <!-- View 3: Vocabulary Quiz -->
        <QuizView
          v-else-if="activeView === 'quiz'"
          :key="asyncViews.viewKey('quiz')"
          :tab="quizTab"
          :dataset-version="serviceMeta?.dataset_version ?? null"
          @tab-change="onQuizTabChange"
          @open-word="onQuizOpenWord"
        />

        <!-- View 4: Public Statistics -->
        <StatsView
          v-else-if="activeView === 'stats'"
          :key="asyncViews.viewKey('stats')"
          :initial-range="statsRange"
          @range-change="onStatsRangeChange"
          @lookup-word="onStatsLookupWord"
          @explore-filter="onStatsExploreFilter"
        />

        <!-- View 5: API Documentation -->
        <DocsView v-else :key="asyncViews.viewKey('docs')" />
      </Transition>
    </main>

    <!-- Floating Jewel Stamp Calendar Modal anchored to Top Capsule Dock -->
    <Transition name="cal-modal-fade">
      <div
        v-if="calendarModalOpen"
        class="cal-modal-backdrop"
        role="dialog"
        aria-modal="true"
        :aria-label="t('calendar.eyebrow')"
        @click.self="closeCalendarModal(true)"
      >
        <div class="cal-modal-sheet">
          <EditionCalendar
            ref="calendarModalRef"
            :server-date="today.maxSelectableDate.value"
            :selected-date="today.activeEditionDate.value"
            :closable="true"
            @select="onCalendarSelect"
            @open-edition="onCalendarOpenEdition"
            @close="closeCalendarModal(true)"
          />
        </div>
      </div>
    </Transition>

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
  ref,
  watch,
  type Component,
  type ComponentPublicInstance,
  type FunctionalComponent,
} from 'vue';
import AppIcon, {type IconName} from './components/AppIcon.vue';
import AsyncViewError from './components/AsyncViewError.vue';
import DocsSkeleton from './components/DocsSkeleton.vue';
import EditionCalendar from './components/EditionCalendar.vue';
import ExploreView from './components/ExploreView.vue';
import QuizSkeleton from './components/QuizSkeleton.vue';
import StatsSkeleton from './components/stats/StatsSkeleton.vue';
import TodayView from './components/TodayView.vue';
import {
  ASYNC_VIEW_LOADING_DELAY_MS,
  asyncViewRuntime,
  useAsyncViewRecovery,
  type AsyncViewId,
} from './composables/async_view';
import {useExploreDeck} from './composables/explore_deck';
import {translateThemeLabel, useI18n, type MessageKey} from './composables/i18n';
import {pulseVerbIcon, syncGliderTrack} from './composables/motion';
import {useQuizStorage} from './composables/quiz_storage';
import {useTheme} from './composables/theme';
import {isValidIsoDate, useTodayEdition} from './composables/today_edition';
import {
  DEFAULT_QUIZ_TAB,
  DEFAULT_STATS_RANGE,
  STATS_RANGES,
  type ApiEnvelope,
  type QuizTab,
  type ServiceMeta,
  type StatsRange,
  type TagStat,
} from './types';

type ActiveView = 'today' | 'explore' | 'quiz' | 'stats' | 'docs';

const NAV_TABS: readonly {id: ActiveView; labelKey: MessageKey; icon: IconName}[] = [
  {id: 'today', labelKey: 'nav.today', icon: 'book-open'},
  {id: 'explore', labelKey: 'nav.explore', icon: 'compass'},
  {id: 'quiz', labelKey: 'nav.quiz', icon: 'graduation-cap'},
  {id: 'stats', labelKey: 'nav.stats', icon: 'chart-column'},
  {id: 'docs', labelKey: 'nav.docs', icon: 'file-code'},
];

const VALID_STATS_RANGES: ReadonlySet<string> = new Set<string>(STATS_RANGES);
const JSON_HEADERS = {Accept: 'application/json'} as const;

function isValidStatsRange(raw: string): raw is StatsRange {
  return VALID_STATS_RANGES.has(raw);
}

function isUrlQuizTab(raw: string): raw is Exclude<QuizTab, 'start'> {
  return raw === 'wrongbook' || raw === 'history';
}

function isStatsPathname(pathname: string): boolean {
  return pathname === '/stats' || pathname === '/stats/';
}

interface InitialRouteState {
  view: ActiveView;
  statsRange: StatsRange;
  hadInvalidRange: boolean;
  fromStatsPathname: boolean;
  exploreWord: string;
  hasWordParam: boolean;
  hadUntrimmedWord: boolean;
  quizTab: QuizTab;
  hasTabParam: boolean;
  hadUntrimmedTab: boolean;
}

function readInitialRouteFromUrl(): InitialRouteState {
  if (typeof window === 'undefined') {
    return {
      view: 'today',
      statsRange: DEFAULT_STATS_RANGE,
      hadInvalidRange: false,
      fromStatsPathname: false,
      exploreWord: '',
      hasWordParam: false,
      hadUntrimmedWord: false,
      quizTab: DEFAULT_QUIZ_TAB,
      hasTabParam: false,
      hadUntrimmedTab: false,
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
    rawView === 'quiz' ||
    rawView === 'stats' ||
    rawView === 'docs' ||
    rawView === 'today'
  ) {
    view = rawView;
  }

  const rawWord = params.get('word');
  const hasWordParam = rawWord !== null;
  const trimmedWord = rawWord?.trim() ?? '';
  const exploreWord = view === 'explore' ? trimmedWord : '';
  const hadUntrimmedWord =
    view === 'explore' && trimmedWord.length > 0 && rawWord !== trimmedWord;

  const rawTab = params.get('tab');
  const hasTabParam = rawTab !== null;
  const trimmedTab = rawTab?.trim() ?? '';
  const quizTab: QuizTab =
    view === 'quiz' && isUrlQuizTab(trimmedTab) ? trimmedTab : DEFAULT_QUIZ_TAB;
  const hadUntrimmedTab =
    view === 'quiz' && isUrlQuizTab(trimmedTab) && rawTab !== trimmedTab;

  let statsRange: StatsRange = DEFAULT_STATS_RANGE;
  let hadInvalidRange = false;
  const rawRange = params.get('range');
  if (rawRange !== null) {
    const trimmed = rawRange.trim();
    if (isValidStatsRange(trimmed)) {
      statsRange = trimmed;
    } else {
      hadInvalidRange = true;
    }
  }

  return {
    view,
    statsRange,
    hadInvalidRange,
    fromStatsPathname,
    exploreWord,
    hasWordParam,
    hadUntrimmedWord,
    quizTab,
    hasTabParam,
    hadUntrimmedTab,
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
const quizStorage = useQuizStorage();

const initialDate = readInitialDateFromUrl();
const initialRoute = readInitialRouteFromUrl();
interface QuizReturnState {
  tab: QuizTab;
  index?: number;
  total?: number;
}

const activeView = ref<ActiveView>(initialRoute.view);
const statsRange = ref<StatsRange>(initialRoute.statsRange);
const quizTab = ref<QuizTab>(initialRoute.quizTab);
const quizReturn = ref<QuizReturnState | null>(null);
const calendarModalOpen = ref<boolean>(false);

const primaryNavRef = ref<HTMLElement | null>(null);
const primaryGliderRef = ref<HTMLElement | null>(null);
const calendarTriggerRef = ref<HTMLButtonElement | null>(null);
const localeBtnRef = ref<HTMLButtonElement | null>(null);
const calendarModalRef = ref<InstanceType<typeof EditionCalendar> | null>(null);
const navBtnMap = new Map<ActiveView, HTMLButtonElement>();
let navResizeObserver: ResizeObserver | null = null;

function setNavBtnRef(id: ActiveView, el: Element | ComponentPublicInstance | null): void {
  if (el instanceof HTMLButtonElement) {
    navBtnMap.set(id, el);
  } else {
    navBtnMap.delete(id);
  }
}

/**
 * Updates the Top Capsule Dock glider position. Strictly gated so sub-tab switches
 * inside Explore/Quiz/Stats/Docs never trigger top-nav glider animation.
 */
function syncPrimaryNavGlider(animate: boolean): void {
  const activeBtn = navBtnMap.get(activeView.value) ?? null;
  syncGliderTrack(primaryNavRef.value, primaryGliderRef.value, activeBtn, 'x', {animate});
}

const dueWrongCount = computed<number>(() => {
  const entries = Object.values(quizStorage.wrongBook.value.entries);
  return entries.filter((entry) => entry.status === 'active').length;
});

const quizReturnBannerText = computed<string>(() => {
  const ret = quizReturn.value;
  if (!ret) {
    return '';
  }
  if (ret.index !== undefined && ret.total !== undefined) {
    return t('quiz.returnBanner', {index: ret.index, total: ret.total});
  }
  if (ret.tab === 'wrongbook') {
    return t('quiz.returnBannerWrongBook');
  }
  return t('quiz.returnBannerQuiz');
});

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

// Heavy tabs are lazily loaded so quiz, highlight.js, and chart.js stay out of the main bundle.
const QuizView = createAsyncView(
  'quiz',
  () => asyncViewRuntime.loadQuizView(),
  QuizSkeleton,
);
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
  if (prev !== next) {
    if (prev === 'quiz' || prev === 'stats' || prev === 'docs') {
      asyncViews.clearViewError(prev);
    }
    void nextTick(() => syncPrimaryNavGlider(true));
  }
});

watch(
  [() => i18n.locale.value, dueWrongCount],
  () => {
    // Reposition silently without gliding when label text or badge count changes width.
    void nextTick(() => syncPrimaryNavGlider(false));
  },
);

onErrorCaptured((err) => {
  if (asyncViews.isManagedError(err)) {
    return false;
  }
  return undefined;
});

const serviceMeta = ref<ServiceMeta | null>(null);
const exploreViewRef = ref<InstanceType<typeof ExploreView> | null>(null);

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

function syncStatsRangeQueryParam(range: StatsRange | null): void {
  updateHistoryParams(
    {range: range && range !== DEFAULT_STATS_RANGE ? range : null},
    'replace',
  );
}

function syncQuizTabQueryParam(tab: QuizTab): void {
  if (activeView.value !== 'quiz') {
    return;
  }
  updateHistoryParams(
    {tab: tab !== DEFAULT_QUIZ_TAB ? tab : null},
    'replace',
  );
}

function syncWordQueryParam(
  word: string | null,
  mode: 'push' | 'replace' = 'replace',
): void {
  if (activeView.value !== 'explore') {
    return;
  }
  updateHistoryParams({word: word || null}, mode);
}

const today = useTodayEdition({
  initialSelectedDate: initialRoute.view === 'today' ? initialDate.date : '',
  serviceMeta,
  syncDateQueryParam,
});

const explore = useExploreDeck({
  initialWord: initialRoute.view === 'explore' ? initialRoute.exploreWord : '',
  syncWordQueryParam,
});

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

const availableTags = computed<TagStat[]>(
  () => serviceMeta.value?.tags ?? [],
);

function onToggleLocale(): void {
  i18n.toggleLocale();
  void nextTick(() => pulseVerbIcon(localeBtnRef.value, 'slot'));
}

function toggleCalendarModal(): void {
  if (calendarModalOpen.value) {
    closeCalendarModal(true);
  } else {
    today.ensureLoaded();
    calendarModalOpen.value = true;
    void nextTick(() => calendarModalRef.value?.reveal());
  }
}

function closeCalendarModal(restoreFocus = false): void {
  if (!calendarModalOpen.value) {
    return;
  }
  calendarModalOpen.value = false;
  if (restoreFocus) {
    void nextTick(() => calendarTriggerRef.value?.focus());
  }
}

function onCalendarSelect(dateStr: string): void {
  const alreadyShown =
    dateStr === today.activeEditionDate.value &&
    today.dailyEdition.value?.date === dateStr &&
    !today.dailyError.value;
  if (!alreadyShown) {
    today.selectHistoryDate(dateStr);
  }
  if (activeView.value !== 'today') {
    setView('today');
  }
}

function onCalendarOpenEdition(dateStr: string): void {
  onCalendarSelect(dateStr);
  closeCalendarModal(false);
}

function normalizeRouteUrl(route: InitialRouteState, dateInfo: InitialDateState): void {
  const stripDate = dateInfo.hadInvalid || (route.view !== 'today' && dateInfo.hasDateParam);
  const stripWord = route.hasWordParam && !route.exploreWord;
  const stripTab = route.hasTabParam && route.quizTab === DEFAULT_QUIZ_TAB;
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
        (key === 'range' && route.hadInvalidRange) ||
        (key === 'word' && stripWord) ||
        (key === 'tab' && stripTab)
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
  if (stripWord) {
    updates.word = null;
  } else if (route.hadUntrimmedWord) {
    updates.word = route.exploreWord;
  }
  if (stripTab) {
    updates.tab = null;
  } else if (route.hadUntrimmedTab) {
    updates.tab = route.quizTab;
  }
  if (Object.keys(updates).length > 0) {
    updateHistoryParams(updates, 'replace');
  }
}

function onViewAfterLeave(): void {
  if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
    window.scrollTo({top: 0, behavior: 'instant'});
  }
}

interface SetViewOptions {
  historyMode?: 'push' | 'replace' | 'none';
  skipTodayEdition?: boolean;
  skipExploreWords?: boolean;
  word?: string | null;
}

function setView(view: ActiveView, options: SetViewOptions = {}): void {
  closeCalendarModal(false);
  if (view !== 'explore') {
    explore.onLeaveView();
    quizReturn.value = null;
  }
  activeView.value = view;

  const historyMode = options.historyMode ?? 'push';
  if (historyMode !== 'none') {
    const wordParam =
      view === 'explore'
        ? (options.word !== undefined ? options.word : explore.getUrlWordParam())
        : null;
    const updates: Record<string, string | null> = {
      view: view === 'today' ? null : view,
      tab:
        view === 'quiz' && quizTab.value !== DEFAULT_QUIZ_TAB
          ? quizTab.value
          : null,
      range:
        view === 'stats' && statsRange.value !== DEFAULT_STATS_RANGE
          ? statsRange.value
          : null,
      date: view === 'today' ? today.getUrlDateParam() : null,
      word: wordParam,
    };
    updateHistoryParams(updates, historyMode);
  }

  if (view === 'today') {
    today.ensureLoaded({skipEdition: options.skipTodayEdition});
  } else if (view === 'explore') {
    explore.ensureLoaded({skipWords: options.skipExploreWords});
  }
}

function handlePopState(): void {
  const route = readInitialRouteFromUrl();
  const dateInfo = readInitialDateFromUrl();

  normalizeRouteUrl(route, dateInfo);

  statsRange.value = route.statsRange;
  if (route.view === 'quiz') {
    quizTab.value = route.quizTab;
  }

  if (route.view === 'today') {
    today.handlePopState(dateInfo.date, (skipTodayEdition) => {
      setView('today', {historyMode: 'none', skipTodayEdition});
    });
    return;
  }

  if (route.view === 'explore') {
    explore.handlePopState(route.exploreWord, (skipExploreWords) => {
      setView('explore', {historyMode: 'none', skipExploreWords});
    });
    return;
  }

  setView(route.view, {historyMode: 'none'});
}

function onQuizTabChange(nextTab: QuizTab): void {
  quizTab.value = nextTab;
  syncQuizTabQueryParam(nextTab);
}

function onQuizOpenWord(payload: {
  word: string;
  tab?: QuizTab;
  index?: number;
  total?: number;
}): void {
  const trimmed = payload.word.trim();
  if (!trimmed) {
    return;
  }
  const targetTab: QuizTab = payload.tab ?? quizTab.value;
  quizReturn.value =
    payload.index !== undefined && payload.total !== undefined
      ? {tab: targetTab, index: payload.index, total: payload.total}
      : {tab: targetTab};
  explore.openFromStatsWord(trimmed, (targetWord) =>
    setView('explore', {skipExploreWords: true, word: targetWord}),
  );
}

function returnToQuiz(): void {
  const targetTab = quizReturn.value?.tab ?? DEFAULT_QUIZ_TAB;
  quizReturn.value = null;
  quizTab.value = targetTab;
  setView('quiz');
}

function onStatsRangeChange(nextRange: StatsRange): void {
  statsRange.value = nextRange;
  if (activeView.value === 'stats') {
    syncStatsRangeQueryParam(nextRange);
  }
}

function onStatsLookupWord(word: string): void {
  explore.openFromStatsWord(word, (targetWord) =>
    setView('explore', {skipExploreWords: true, word: targetWord}),
  );
}

function onStatsExploreFilter(filter: {cefr?: string; tag?: string}): void {
  explore.openFromStatsFilter(filter, () =>
    setView('explore', {skipExploreWords: true, word: null}),
  );
}

function focusQuickSearch(): void {
  if (activeView.value === 'explore' && exploreViewRef.value) {
    exploreViewRef.value.focusSearchInput();
    return;
  }
  explore.requestSearchFocus();
  setView('explore');
}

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

function handleGlobalKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && calendarModalOpen.value) {
    event.preventDefault();
    closeCalendarModal(true);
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
  if (event.key === 'c' || event.key === 'C') {
    if (activeView.value !== 'quiz') {
      event.preventDefault();
      toggleCalendarModal();
      return;
    }
  }
  if (calendarModalOpen.value) {
    return;
  }
  if (activeView.value === 'explore') {
    if (event.key === 'ArrowRight' && explore.canGoNextRandom.value) {
      event.preventDefault();
      void explore.showNextRandomWord();
    } else if (event.key === 'ArrowLeft' && explore.canGoBackRandom.value) {
      event.preventDefault();
      explore.showPreviousRandomWord();
    }
  }
}

onMounted(() => {
  normalizeRouteUrl(initialRoute, initialDate);
  void loadServiceMeta();
  if (activeView.value === 'today') {
    today.ensureLoaded({
      dateParam: initialDate.date,
      fromInitialUrl: initialDate.date.length > 0,
    });
  } else if (activeView.value === 'explore') {
    explore.ensureLoaded({word: initialRoute.exploreWord});
  }

  today.startClock();
  void nextTick(() => syncPrimaryNavGlider(false));
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    void document.fonts.ready.then(() => {
      if (primaryNavRef.value) {
        syncPrimaryNavGlider(false);
      }
    });
  }
  if (typeof ResizeObserver === 'function' && primaryNavRef.value) {
    let lastNavWidth = Math.round(primaryNavRef.value.getBoundingClientRect().width);
    navResizeObserver = new ResizeObserver((entries) => {
      const nextWidth = Math.round(
        entries[0]?.contentRect.width ?? primaryNavRef.value?.getBoundingClientRect().width ?? 0,
      );
      if (nextWidth !== lastNavWidth) {
        lastNavWidth = nextWidth;
        syncPrimaryNavGlider(false);
      }
    });
    navResizeObserver.observe(primaryNavRef.value);
  }
  window.addEventListener('popstate', handlePopState);
  window.addEventListener('keydown', handleGlobalKeydown);
});

onUnmounted(() => {
  navResizeObserver?.disconnect();
  navResizeObserver = null;
  window.removeEventListener('popstate', handlePopState);
  window.removeEventListener('keydown', handleGlobalKeydown);
});
</script>
