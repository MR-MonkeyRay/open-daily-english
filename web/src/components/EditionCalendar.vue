<template>
  <section ref="rootRef" class="edition-calendar" :aria-labelledby="HEADING_ID">
    <header class="cal-head">
      <div class="cal-heading">
        <span class="cal-eyebrow">
          <AppIcon name="calendar" :size="13" />
          <span>{{ t('calendar.eyebrow') }}</span>
        </span>
        <h2 :id="HEADING_ID" ref="headingRef" class="cal-title" tabindex="-1">
          <Transition :name="`cal-title-${direction}`" mode="out-in">
            <span :key="displayMonth || 'pending'" class="cal-title-text">{{ monthTitle }}</span>
          </Transition>
        </h2>
        <p class="cal-summary">
          <span class="cal-summary-count">{{ summaryText }}</span>
          <template v-if="sinceText">
            <span class="cal-summary-sep" aria-hidden="true">·</span>
            <span>{{ sinceText }}</span>
          </template>
        </p>
      </div>

      <div class="cal-nav" role="group" :aria-label="t('calendar.navAria')">
        <button
          type="button"
          class="cal-nav-btn"
          :disabled="!canPrev"
          :aria-label="t('calendar.prevMonth')"
          :title="t('calendar.prevMonth')"
          @click="shiftMonth(-1)"
        >
          <AppIcon name="chevron-left" :size="15" />
        </button>
        <button
          type="button"
          class="cal-nav-current"
          :disabled="!canGoCurrent"
          @click="goToMonth(currentMonth)"
        >
          {{ t('calendar.thisMonth') }}
        </button>
        <button
          type="button"
          class="cal-nav-btn"
          :disabled="!canNext"
          :aria-label="t('calendar.nextMonth')"
          :title="t('calendar.nextMonth')"
          @click="shiftMonth(1)"
        >
          <AppIcon name="chevron-right" :size="15" />
        </button>
      </div>
    </header>

    <div class="cal-body">
      <div class="cal-weekdays" aria-hidden="true">
        <span
          v-for="wd in weekdays"
          :key="wd.weekday"
          class="cal-weekday"
          :class="{'is-weekend': wd.weekend}"
        >
          {{ wd.label }}
        </span>
      </div>

      <div v-if="errorText && monthData" class="alert-banner cal-inline-alert" role="alert">
        <AppIcon name="alert" :size="15" />
        <span>{{ errorText }}</span>
        <button type="button" class="btn-link alert-retry" @click="retry">
          {{ t('today.retry') }}
        </button>
      </div>

      <div class="cal-viewport" :class="{'is-loading': isLoading && monthData}" :aria-busy="isLoading">
        <span class="cal-progress" aria-hidden="true" />
        <Transition :name="`cal-slide-${direction}`" mode="out-in">
          <ol
            v-if="monthData"
            :key="monthData.month"
            class="cal-grid"
            :aria-label="monthTitle"
          >
            <li
              v-for="cell in cells"
              :key="cell.key"
              class="cal-cell"
              :class="{
                'has-edition': cell.day !== null,
                'is-padding': !cell.inMonth,
                'is-today': cell.isToday,
                'is-selected': cell.isSelected,
                'is-future': cell.isFuture,
                'is-weekend': cell.isWeekend,
              }"
              :style="{'--i': cell.order}"
              :aria-hidden="cell.day === null ? 'true' : undefined"
            >
              <button
                v-if="cell.day"
                type="button"
                class="cal-day"
                :data-cefr="cefrBand(cell.day.cefr)"
                :aria-label="dayAriaLabel(cell)"
                :aria-current="cell.isToday ? 'date' : undefined"
                :title="cell.day.zh ? `${cell.day.word} · ${cell.day.zh}` : cell.day.word"
                @click="emit('select', cell.iso)"
              >
                <span class="cal-day-top">
                  <span class="cal-day-num tabular-nums">{{ cell.dayNum }}</span>
                  <span v-if="cell.day.cefr" class="cal-cefr">{{ cell.day.cefr }}</span>
                </span>
                <span class="cal-word">{{ cell.day.word }}</span>
                <span v-if="cell.day.zh" class="cal-gloss" lang="zh-CN">{{ cell.day.zh }}</span>
                <span class="cal-dot" aria-hidden="true" />
              </button>
              <span v-else-if="cell.inMonth" class="cal-day cal-day-blank">
                <span class="cal-day-top">
                  <span class="cal-day-num tabular-nums">{{ cell.dayNum }}</span>
                </span>
              </span>
            </li>
          </ol>
          <div v-else-if="errorText" key="error" class="cal-state" role="alert">
            <span class="empty-state-medallion" aria-hidden="true">
              <AppIcon name="alert" :size="20" class="empty-state-icon" />
            </span>
            <p class="cal-state-text">{{ errorText }}</p>
            <button type="button" class="btn btn-secondary btn-sm" @click="retry">
              {{ t('today.retry') }}
            </button>
          </div>
          <div
            v-else
            key="skeleton"
            class="cal-grid cal-grid-skeleton"
            role="status"
            :aria-label="t('calendar.loadingAria')"
          >
            <span v-for="n in 35" :key="n" class="skeleton-line cal-cell-skeleton" />
          </div>
        </Transition>

        <Transition name="popover-fade">
          <div v-if="emptyNoteText" class="cal-empty-note" role="status">
            <span>{{ emptyNoteText }}</span>
          </div>
        </Transition>
      </div>
    </div>

    <footer class="cal-legend">
      <ul class="cal-legend-items">
        <li v-for="band in LEGEND_BANDS" :key="band.band">
          <span class="cal-swatch" :data-cefr="band.band" aria-hidden="true" />
          <span>{{ band.label }}</span>
        </li>
        <li>
          <span class="cal-swatch cal-swatch-today" aria-hidden="true" />
          <span>{{ t('calendar.legendToday') }}</span>
        </li>
        <li>
          <span class="cal-swatch cal-swatch-blank" aria-hidden="true" />
          <span>{{ t('calendar.legendEmpty') }}</span>
        </li>
      </ul>
      <p class="cal-legend-note">{{ t('calendar.legendNote') }}</p>
    </footer>
  </section>
</template>

<script setup lang="ts">
import {computed, onMounted, onUnmounted, ref, watch} from 'vue';
import AppIcon from './AppIcon.vue';
import {useI18n} from '../composables/i18n';
import {
  keyedMessage,
  rawMessage,
  renderUiMessage,
  type UiMessage,
} from '../composables/ui_message';
import type {CalendarDay, DailyCalendar} from '../types';

interface CalendarCell {
  key: string;
  /** `YYYY-MM-DD`; empty for padding cells outside the month. */
  iso: string;
  dayNum: number;
  inMonth: boolean;
  day: CalendarDay | null;
  /** Position in the grid, used to stagger the entrance animation. */
  order: number;
  isToday: boolean;
  isSelected: boolean;
  isFuture: boolean;
  isWeekend: boolean;
}

const props = defineProps<{
  /** The server's local date (`YYYY-MM-DD`), or empty while unknown. */
  serverDate: string;
  /** The edition date being viewed; the calendar follows it across months. */
  selectedDate: string;
}>();

const emit = defineEmits<{
  select: [date: string];
}>();

const HEADING_ID = 'edition-calendar-heading';
const MONTH_RE = /^\d{4}-\d{2}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const JSON_HEADERS = {Accept: 'application/json'} as const;
const LEGEND_BANDS = [
  {band: 'a', label: 'A1–A2'},
  {band: 'b', label: 'B1–B2'},
  {band: 'c', label: 'C1–C2'},
] as const;

const i18n = useI18n();
const {t} = i18n;

const rootRef = ref<HTMLElement | null>(null);
const headingRef = ref<HTMLElement | null>(null);
/** Fetched months by `YYYY-MM`. */
const months = ref<Record<string, DailyCalendar>>({});
/** The month whose grid is shown; it changes only once that month's data is in. */
const displayMonth = ref<string>('');
/** The month being fetched (`''` asks the server for its current month). */
const pendingMonth = ref<string>('');
const isLoading = ref<boolean>(false);
const loadError = ref<UiMessage | null>(null);
/** The first stored edition date, from the newest response. */
const firstDate = ref<string>('');
/** The server date reported by calendar responses, used until `serverDate` is known. */
const responseServerDate = ref<string>('');
const direction = ref<'next' | 'prev'>('next');

let requestSeq = 0;
let requestAbort: AbortController | null = null;
let lastRequest: {month: string; revalidate: boolean} = {month: '', revalidate: false};

function monthOf(isoDate: string): string {
  return ISO_DATE_RE.test(isoDate) ? isoDate.slice(0, 7) : '';
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function addMonths(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${String(dt.getUTCFullYear()).padStart(4, '0')}-${pad2(dt.getUTCMonth() + 1)}`;
}

function cefrBand(cefr: string | undefined): string | undefined {
  const band = cefr?.trim().charAt(0).toLowerCase();
  return band === 'a' || band === 'b' || band === 'c' ? band : undefined;
}

function parseCalendar(raw: unknown): DailyCalendar | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const candidate = raw as Record<string, unknown>;
  if (typeof candidate.month !== 'string' || !MONTH_RE.test(candidate.month) || !Array.isArray(candidate.days)) {
    return null;
  }
  const days: CalendarDay[] = [];
  for (const item of candidate.days as unknown[]) {
    if (typeof item !== 'object' || item === null) {
      continue;
    }
    const day = item as Record<string, unknown>;
    if (typeof day.date !== 'string' || !day.date.startsWith(candidate.month) || !ISO_DATE_RE.test(day.date) ||
        typeof day.word !== 'string' || day.word.trim() === '') {
      continue;
    }
    days.push({
      date: day.date,
      word: day.word,
      cefr: typeof day.cefr === 'string' && day.cefr ? day.cefr : undefined,
      zh: typeof day.zh === 'string' && day.zh ? day.zh : undefined,
    });
  }
  const firstDateRaw = typeof candidate.first_date === 'string' ? candidate.first_date : '';
  return {
    month: candidate.month,
    first_date: ISO_DATE_RE.test(firstDateRaw) ? firstDateRaw : undefined,
    days,
  };
}

const today = computed<string>(
  () => [props.serverDate, responseServerDate.value].filter((d) => ISO_DATE_RE.test(d)).sort().pop() ?? '',
);
const currentMonth = computed<string>(() => monthOf(today.value));
const minMonth = computed<string>(() => monthOf(firstDate.value));
/** Where navigation continues from: the month being fetched (treating `''` as `currentMonth`), else the one shown. */
const targetMonth = computed<string>(() =>
  isLoading.value ? (pendingMonth.value || currentMonth.value || displayMonth.value) : displayMonth.value,
);
const monthData = computed<DailyCalendar | null>(() => months.value[displayMonth.value] ?? null);

const canPrev = computed<boolean>(
  () => Boolean(targetMonth.value && minMonth.value) && targetMonth.value > minMonth.value,
);
const canNext = computed<boolean>(
  () => Boolean(targetMonth.value && currentMonth.value) && targetMonth.value < currentMonth.value,
);
const canGoCurrent = computed<boolean>(
  () => Boolean(currentMonth.value) && targetMonth.value !== currentMonth.value,
);

const localeTag = computed<string>(() => (i18n.locale.value === 'zh-CN' ? 'zh-CN' : 'en-US'));
/** Weeks start on Monday in Chinese and on Sunday in English. */
const weekStart = computed<number>(() => (i18n.locale.value === 'zh-CN' ? 1 : 0));

const weekdays = computed<Array<{weekday: number; label: string; weekend: boolean}>>(() => {
  const fmt = new Intl.DateTimeFormat(localeTag.value, {
    timeZone: 'UTC',
    weekday: i18n.locale.value === 'zh-CN' ? 'narrow' : 'short',
  });
  return Array.from({length: 7}, (_, i) => {
    const weekday = (weekStart.value + i) % 7;
    // 2023-01-01 was a Sunday.
    return {
      weekday,
      label: fmt.format(new Date(Date.UTC(2023, 0, 1 + weekday))),
      weekend: weekday === 0 || weekday === 6,
    };
  });
});

function formatDate(isoDate: string, options: Intl.DateTimeFormatOptions): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Intl.DateTimeFormat(localeTag.value, {timeZone: 'UTC', ...options}).format(
    new Date(Date.UTC(y, m - 1, d)),
  );
}

const monthTitle = computed<string>(() => {
  const month = displayMonth.value;
  if (!month) {
    return t('calendar.eyebrow');
  }
  const [y, m] = month.split('-').map(Number);
  if (i18n.locale.value === 'zh-CN') {
    return `${y}年${m}月`;
  }
  return formatDate(`${month}-01`, {month: 'long', year: 'numeric'});
});

const summaryText = computed<string>(() => {
  const data = monthData.value;
  if (!data) {
    return t('calendar.loadingAria');
  }
  const count = data.days.length;
  if (count === 0) {
    return t('calendar.monthEmpty');
  }
  return count === 1 ? t('calendar.monthCountOne') : t('calendar.monthCount', {n: count});
});

const sinceText = computed<string>(() =>
  firstDate.value
    ? t('calendar.since', {date: formatDate(firstDate.value, {year: 'numeric', month: 'short', day: 'numeric'})})
    : '',
);

const errorText = computed<string>(() => renderUiMessage(loadError.value));

const emptyNoteText = computed<string>(() => {
  const data = monthData.value;
  if (!data || data.days.length > 0 || isLoading.value) {
    return '';
  }
  return firstDate.value ? t('calendar.monthEmpty') : t('calendar.noEditions');
});

const cells = computed<CalendarCell[]>(() => {
  const data = monthData.value;
  if (!data) {
    return [];
  }
  const [y, m] = data.month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() - weekStart.value + 7) % 7;
  const total = Math.ceil((lead + daysInMonth) / 7) * 7;
  const byDate = new Map(data.days.map((day) => [day.date, day]));
  const result: CalendarCell[] = [];
  for (let i = 0; i < total; i += 1) {
    const dayNum = i - lead + 1;
    const inMonth = dayNum >= 1 && dayNum <= daysInMonth;
    const iso = inMonth ? `${data.month}-${pad2(dayNum)}` : '';
    const weekday = (weekStart.value + i) % 7;
    result.push({
      key: inMonth ? iso : `pad-${i}`,
      iso,
      dayNum,
      inMonth,
      day: inMonth ? byDate.get(iso) ?? null : null,
      order: i,
      isToday: inMonth && iso === today.value,
      isSelected: inMonth && iso === props.selectedDate,
      isFuture: inMonth && Boolean(today.value) && iso > today.value,
      isWeekend: weekday === 0 || weekday === 6,
    });
  }
  return result;
});

function dayAriaLabel(cell: CalendarCell): string {
  const day = cell.day;
  if (!day) {
    return '';
  }
  const date = formatDate(cell.iso, {year: 'numeric', month: 'long', day: 'numeric', weekday: 'long'});
  const word = day.cefr ? `${day.word} (${day.cefr})` : day.word;
  let label = t('calendar.dayAria', {date, word});
  if (cell.isToday) {
    label += t('calendar.todaySuffix');
  }
  if (cell.isSelected) {
    label += t('calendar.viewingSuffix');
  }
  return label;
}

function cancelRequest(): void {
  requestSeq += 1;
  requestAbort?.abort();
  requestAbort = null;
  isLoading.value = false;
  pendingMonth.value = '';
}

async function loadMonth(month: string, revalidate = false): Promise<void> {
  const reqSeq = ++requestSeq;
  requestAbort?.abort();
  const controller = new AbortController();
  requestAbort = controller;
  lastRequest = {month, revalidate};
  pendingMonth.value = month;
  isLoading.value = true;
  loadError.value = null;
  try {
    const query = month ? `?month=${month}` : '';
    const resp = await fetch(`/api/v1/daily/calendar${query}`, {
      headers: JSON_HEADERS,
      signal: controller.signal,
      // A new server day adds an edition; skip a cached copy of the month it belongs to.
      ...(revalidate ? {cache: 'no-cache' as RequestCache} : {}),
    });
    if (reqSeq !== requestSeq) {
      return;
    }
    if (!resp.ok) {
      if (resp.status === 400 && month) {
        // A month the server rejects (e.g. from a future `?date=` link): show its current month.
        await loadMonth('', revalidate);
        return;
      }
      const body = (await resp.json().catch(() => null)) as {detail?: string} | null;
      if (reqSeq !== requestSeq) {
        return;
      }
      loadError.value = body?.detail
        ? rawMessage(body.detail)
        : keyedMessage('calendar.loadFailed', {status: resp.status});
      return;
    }
    const env = (await resp.json().catch(() => null)) as {data?: unknown; meta?: {server_date?: unknown}} | null;
    if (reqSeq !== requestSeq) {
      return;
    }
    const data = parseCalendar(env?.data);
    if (!data) {
      loadError.value = keyedMessage('calendar.badResponse');
      return;
    }
    const serverDate = env?.meta?.server_date;
    if (typeof serverDate === 'string' && ISO_DATE_RE.test(serverDate) && serverDate > responseServerDate.value) {
      responseServerDate.value = serverDate;
    }
    months.value = {...months.value, [data.month]: data};
    firstDate.value = data.first_date ?? '';
    displayMonth.value = data.month;
  } catch {
    if (reqSeq === requestSeq) {
      loadError.value = keyedMessage('calendar.networkError');
    }
  } finally {
    if (reqSeq === requestSeq) {
      isLoading.value = false;
      pendingMonth.value = '';
      requestAbort = null;
    }
  }
}

/** Shows `month`, from the cache when possible. */
function goToMonth(month: string): void {
  if (!MONTH_RE.test(month) || month === targetMonth.value) {
    return;
  }
  const from = targetMonth.value;
  direction.value = from && month < from ? 'prev' : 'next';
  const cached = months.value[month];
  if (cached) {
    cancelRequest();
    loadError.value = null;
    displayMonth.value = month;
    return;
  }
  void loadMonth(month);
}

function shiftMonth(delta: number): void {
  const base = targetMonth.value;
  if (!base) {
    return;
  }
  const next = addMonths(base, delta);
  if ((delta < 0 && !canPrev.value) || (delta > 0 && !canNext.value)) {
    return;
  }
  goToMonth(next);
}

function retry(): void {
  void loadMonth(lastRequest.month, lastRequest.revalidate);
}

/** Scrolls the calendar into view and moves focus to its heading. */
function reveal(): void {
  const reduceMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const root = rootRef.value;
  if (root && typeof root.scrollIntoView === 'function') {
    root.scrollIntoView({behavior: reduceMotion ? 'auto' : 'smooth', block: 'start'});
  }
  headingRef.value?.focus({preventScroll: true});
}

defineExpose({reveal});

watch(
  () => monthOf(props.selectedDate),
  (month) => {
    if (!month || (currentMonth.value && month > currentMonth.value)) {
      return;
    }
    goToMonth(month);
  },
);

watch(
  () => props.serverDate,
  (next, prev) => {
    if (!prev || !next || next === prev) {
      return;
    }
    // The new day's edition belongs to these months; keep the shown grid until its refresh lands.
    const stale = new Set([monthOf(prev), monthOf(next)]);
    const target = targetMonth.value;
    months.value = Object.fromEntries(
      Object.entries(months.value).filter(([m]) => !stale.has(m) || m === displayMonth.value),
    );
    if (stale.has(target)) {
      void loadMonth(target, true);
    }
  },
);

onMounted(() => {
  void loadMonth(monthOf(props.selectedDate));
});

onUnmounted(() => {
  cancelRequest();
});
</script>
