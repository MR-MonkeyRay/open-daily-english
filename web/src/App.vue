<template>
  <div class="app-root">
    <header class="topbar">
      <div class="topbar-inner">
        <a
          href="/"
          class="brand-mark"
          aria-label="Open Daily English 首页"
          @click.prevent="setView('today')"
        >
          <span class="brand-wordmark">Open Daily English</span>
        </a>

        <nav class="primary-nav" aria-label="主导航">
          <button
            v-for="tab in NAV_TABS"
            :key="tab.id"
            type="button"
            class="nav-link"
            :class="{'nav-link-active': activeView === tab.id}"
            :aria-current="activeView === tab.id ? 'page' : undefined"
            @click="setView(tab.id)"
          >
            {{ tab.label }}
          </button>
        </nav>

        <div class="topbar-actions">
          <button
            type="button"
            class="icon-btn"
            aria-label="快速查词（快捷键 /）"
            title="快速查词 (/)"
            @click="focusQuickSearch"
          >
            <AppIcon name="search" :size="17" />
          </button>
          <button
            type="button"
            class="icon-btn theme-toggle-btn"
            :aria-label="`切换主题，当前：${theme.themeLabel.value}`"
            :title="`主题：${theme.themeLabel.value}`"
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
          aria-label="今日一词"
        >
          <div class="edition-strip">
            <div class="edition-date-group">
              <label class="date-picker-wrap" :title="`选择日期（${serverTimezoneLabel}）`">
                <AppIcon name="calendar" :size="14" class="date-picker-icon" />
                <input
                  id="daily-date-input"
                  v-model="selectedDate"
                  class="date-input"
                  type="date"
                  :max="maxSelectableDate"
                  aria-label="选择刊期日期"
                  @change="onDateInputChange"
                >
              </label>

              <div v-if="historyDates.length > 0" class="history-pills" aria-label="近期刊期">
                <button
                  v-for="d in historyDates"
                  :key="d"
                  type="button"
                  class="date-chip tabular-nums"
                  :class="{'date-chip-active': selectedDate === d}"
                  :title="d"
                  :aria-label="`查看 ${d} 刊期`"
                  @click="selectHistoryDate(d)"
                >
                  {{ formatShortDate(d) }}
                </button>
              </div>

              <button
                v-if="isViewingHistoryDate"
                type="button"
                class="btn-link"
                @click="resetToToday"
              >
                回今日
              </button>
            </div>

            <span
              class="rollover-label tabular-nums"
              :title="`服务端时区：${serverTimezoneLabel}`"
            >
              {{ formattedRollover }} 后更新
            </span>
          </div>

          <div v-if="dailyError" class="alert-banner" role="alert">
            <AppIcon name="alert" :size="15" />
            <span>{{ dailyError }}</span>
            <button type="button" class="btn-link alert-retry" @click="loadDailyEdition(selectedDate)">
              重试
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
              {{ dailyMeta.fallback_from_date }} 暂无刊期，当前显示 {{ dailyEdition.date }}。
            </template>
            <template v-else>
              {{ dailyMeta.fallback_from_date }} 暂无刊期，当前显示最近一期。
            </template>
          </div>

          <Transition name="card-fade" mode="out-in">
            <div v-if="dailyEdition" :key="`${dailyEdition.date}-${dailyEdition.word.id}`">
              <WordCard :word="dailyEdition.word">
                <QuoteBox :quote="dailyEdition.quote" />
              </WordCard>
            </div>
            <div v-else-if="!dailyError" key="daily-skeleton" class="word-card skeleton-word" aria-busy="true" aria-label="加载今日一词">
              <div class="skeleton-line skeleton-title" />
              <div class="skeleton-line skeleton-w-45" />
              <div class="skeleton-line skeleton-w-85" />
              <div class="skeleton-line skeleton-w-70" />
            </div>
          </Transition>
        </section>

        <!-- View 2: Explore -->
        <section
          v-else-if="activeView === 'explore'"
          key="explore"
          class="reading-stage"
          aria-label="词库探索"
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
                  placeholder="查词，如 serendipity…"
                  aria-label="精准查词输入"
                  @input="onLookupInput"
                >
                <button
                  v-if="lookupQuery"
                  type="button"
                  class="search-clear-btn"
                  aria-label="清除搜索"
                  @click="clearLookup"
                >
                  <AppIcon name="x" :size="14" />
                </button>
              </div>
              <button type="submit" class="btn btn-secondary">查询</button>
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
              <span>筛选</span>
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
              aria-label="筛选条件"
            >
              <div class="filter-grid">
                <select
                  id="filter-cefr"
                  v-model="filters.cefr"
                  class="control-select"
                  aria-label="CEFR 等级"
                  @change="applyRandomFilters"
                >
                  <option value="">全部等级</option>
                  <option value="A1">A1 入门</option>
                  <option value="A2">A2 基础</option>
                  <option value="B1">B1 进阶</option>
                  <option value="B2">B2 高阶</option>
                  <option value="C1">C1 流利</option>
                  <option value="C2">C2 精通</option>
                </select>

                <select
                  id="filter-pos"
                  v-model="filters.pos"
                  class="control-select"
                  aria-label="词性"
                  @change="applyRandomFilters"
                >
                  <option value="">全部词性</option>
                  <option value="n">名词 (n.)</option>
                  <option value="v">动词 (v.)</option>
                  <option value="adj">形容词 (adj.)</option>
                  <option value="adv">副词 (adv.)</option>
                </select>

                <select
                  id="filter-tag"
                  v-model="filters.tag"
                  class="control-select"
                  aria-label="词表"
                  @change="applyRandomFilters"
                >
                  <option value="">全部词表</option>
                  <option
                    v-for="tagItem in availableTags"
                    :key="tagItem.name"
                    :value="tagItem.name"
                  >
                    {{ tagItem.name }} ({{ tagItem.count }})
                  </option>
                </select>

                <select
                  id="filter-ipa"
                  v-model="filters.ipaVariant"
                  class="control-select"
                  aria-label="音标偏好"
                  @change="applyRandomFilters"
                >
                  <option value="both">英美双音标</option>
                  <option value="us">仅美式</option>
                  <option value="uk">仅英式</option>
                </select>
              </div>

              <div v-if="activeFilterCount > 0" class="filter-drawer-footer">
                <button type="button" class="btn-link" @click="resetAllFilters">
                  重置全部筛选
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
              :aria-label="`移除筛选：${chip.label}`"
              @click="removeFilter(chip.key)"
            >
              <span>{{ chip.label }}</span>
              <AppIcon name="x" :size="12" />
            </button>
          </div>

          <div
            v-if="prefetch.errorMessage.value || lookupError"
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
              aria-label="加载随机词卡"
            >
              <div class="skeleton-line skeleton-title" />
              <div class="skeleton-line skeleton-w-45" />
              <div class="skeleton-line skeleton-w-85" />
            </div>
          </Transition>

          <div class="explore-action-bar">
            <div class="btn-group">
              <button
                type="button"
                class="btn btn-secondary"
                :disabled="!canGoBackRandom"
                title="上一词 (快捷键 ←)"
                @click="showPreviousRandomWord"
              >
                <AppIcon name="arrow-left" :size="15" />
                <span>上一词</span>
              </button>
              <button
                type="button"
                class="btn btn-primary"
                :disabled="prefetch.isLoading.value"
                title="换一词 (快捷键 →)"
                @click="showNextRandomWord"
              >
                <span>换一词</span>
                <AppIcon name="arrow-right" :size="15" />
              </button>
            </div>

            <button
              type="button"
              class="btn btn-ghost"
              @click="loadRandomQuote"
            >
              <AppIcon name="refresh" :size="14" />
              <span>换句名言</span>
            </button>
          </div>

          <Transition name="quote-fade" mode="out-in">
            <QuoteBox
              v-if="randomQuote"
              :key="`${randomQuote.id}-${randomQuote.en}`"
              :quote="randomQuote"
            />
          </Transition>
        </section>

        <!-- View 3: Docs & Live API Playground -->
        <DocsView
          v-else
          key="docs"
          :effective-theme="theme.effectiveTheme.value"
        />
      </Transition>
    </main>

    <footer class="site-footer">
      <div class="footer-inner">
        <p class="footer-attribution">
          <template v-if="footerAttributions.length > 0">
            {{ footerAttributions.join(' · ') }}
          </template>
          <template v-else>
            语料署名请参阅项目 README 的<a
              class="footer-link"
              href="https://github.com/MR-MonkeyRay/open-daily-english#引用数据与合规说明"
              target="_blank"
              rel="noopener noreferrer"
            >引用数据与合规说明</a>。
          </template>
        </p>
        <div class="footer-links">
          <span
            v-if="versionBadgeLabel"
            class="footer-meta tabular-nums"
            :title="corpusInventoryTooltip"
          >
            {{ versionBadgeLabel }}
          </span>
          <a class="footer-link" href="/api/v1/meta" target="_blank" rel="noopener noreferrer">
            Meta API
          </a>
          <a class="footer-link" href="/api/v1/daily.svg" target="_blank" rel="noopener noreferrer">
            SVG 徽章
          </a>
          <a
            class="footer-link"
            href="https://github.com/MR-MonkeyRay/open-daily-english"
            target="_blank"
            rel="noopener noreferrer"
          >
            GitHub (GPL-3.0)
          </a>
        </div>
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

const NAV_TABS: readonly {id: ActiveView; label: string}[] = [
  {id: 'today', label: '今日'},
  {id: 'explore', label: '词库'},
  {id: 'docs', label: '文档'},
];

const IPA_VARIANT_LABELS: Record<'us' | 'uk', string> = {
  us: '仅美式音标',
  uk: '仅英式音标',
};

const theme = useTheme();
const activeView = ref<ActiveView>('today');
const serviceMeta = ref<ServiceMeta | null>(null);
const dailyEdition = ref<DailyEdition | null>(null);
const dailyMeta = ref<ResponseMeta | null>(null);
const dailyError = ref<string>('');
const selectedDate = ref<string>('');
const historyDates = ref<string[]>([]);
const rolloverRemainingSec = ref<number>(0);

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
const randomQuote = ref<BilingualQuote | null>(null);

let countdownTimer: number | null = null;
let rolloverDeadlineMs: number | null = null;
let rolloverRefreshInFlight = false;
let rolloverRefreshPending = false;
let dailySeq = 0;
let lookupSeq = 0;

const themeIconName = computed<IconName>(() => {
  if (theme.preference.value === 'light') {
    return 'sun';
  }
  if (theme.preference.value === 'dark') {
    return 'moon';
  }
  return 'monitor';
});

const versionBadgeLabel = computed<string>(() => {
  const parts: string[] = [];
  const version = serviceMeta.value?.version?.trim();
  if (version) {
    parts.push(version);
  }
  const datasetVersion =
    serviceMeta.value?.dataset_version ?? dailyMeta.value?.dataset_version;
  if (typeof datasetVersion === 'number' && Number.isFinite(datasetVersion)) {
    parts.push(`Dataset v${datasetVersion}`);
  }
  return parts.join(' · ');
});

const corpusInventoryTooltip = computed<string | undefined>(() => {
  if (!serviceMeta.value) {
    return undefined;
  }
  return `词条 ${serviceMeta.value.word_count} · 例句 ${serviceMeta.value.example_count} · 名言 ${serviceMeta.value.quote_count}`;
});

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

const availableTags = computed<TagStat[]>(
  () => serviceMeta.value?.tags ?? [],
);

const activeFilterChips = computed<Array<{key: FilterKey; label: string}>>(() => {
  const chips: Array<{key: FilterKey; label: string}> = [];
  if (filters.cefr) {
    chips.push({key: 'cefr', label: `CEFR ${filters.cefr}`});
  }
  if (filters.pos) {
    chips.push({key: 'pos', label: `词性 ${filters.pos}`});
  }
  if (filters.tag) {
    chips.push({key: 'tag', label: filters.tag});
  }
  if (filters.ipaVariant !== 'both') {
    chips.push({key: 'ipaVariant', label: IPA_VARIANT_LABELS[filters.ipaVariant]});
  }
  return chips;
});

const activeFilterCount = computed<number>(() => activeFilterChips.value.length);

const footerAttributions = computed<string[]>(() => {
  const items = serviceMeta.value?.attributions;
  if (!Array.isArray(items)) {
    return [];
  }
  return items.map((item) => item.trim()).filter((item) => item.length > 0);
});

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
      historyDates.value = env.data.map((item) => item.date);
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
      dailyError.value = errBody?.detail ?? `加载失败 (HTTP ${resp.status})`;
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
        err instanceof Error ? err.message : '无法连接至后端 API 服务';
    }
  }
}

function onDateInputChange(): void {
  if (!selectedDate.value) {
    resetToToday();
    return;
  }
  void loadDailyEdition(selectedDate.value);
}

function selectHistoryDate(dateStr: string): void {
  selectedDate.value = dateStr;
  void loadDailyEdition(dateStr);
}

function resetToToday(): void {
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
  lookedUpWord.value = null;
}

async function lookupExactWord(): Promise<void> {
  const reqSeq = ++lookupSeq;
  const query = lookupQuery.value;
  lookupError.value = '';
  if (!query) {
    lookedUpWord.value = null;
    return;
  }
  randomTransitionName.value = 'card-fade';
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
        lookupError.value = `未找到 “${query}”`;
        return;
      }
      const errBody = (await resp.json().catch(() => null)) as {
        detail?: string;
      } | null;
      if (reqSeq !== lookupSeq) {
        return;
      }
      lookupError.value =
        errBody?.detail ?? `查询失败 (HTTP ${resp.status})`;
      return;
    }
    const parsed = (await resp.json().catch(() => null)) as {
      data?: unknown;
    } | null;
    if (reqSeq !== lookupSeq) {
      return;
    }
    if (parsed === null || !isLexicalWord(parsed.data)) {
      lookupError.value = `查询 “${query}” 失败，请重试`;
      return;
    }
    lookedUpWord.value = parsed.data;
  } catch (err: unknown) {
    if (reqSeq === lookupSeq) {
      lookupError.value = err instanceof Error ? err.message : '查词请求异常';
    }
  }
}

async function loadRandomQuote(): Promise<void> {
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

function handleGlobalKeydown(event: KeyboardEvent): void {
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
  window.addEventListener('keydown', handleGlobalKeydown);
});

onUnmounted(() => {
  if (countdownTimer !== null) {
    window.clearInterval(countdownTimer);
    countdownTimer = null;
  }
  document.removeEventListener('visibilitychange', handleVisibilityChange);
  window.removeEventListener('keydown', handleGlobalKeydown);
});
</script>
