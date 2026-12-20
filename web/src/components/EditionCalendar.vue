<template>
  <section ref="rootRef" class="edition-calendar" :aria-label="t('calendar.eyebrow')">
    <header class="cal-head">
      <div class="cal-head-left">
        <h2 :id="HEADING_ID" ref="headingRef" class="cal-title" tabindex="-1">
          <Transition :name="`cal-title-${direction}`" mode="out-in">
            <span :key="displayMonth || 'pending'" class="cal-title-text">{{ monthTitle }}</span>
          </Transition>
        </h2>
      </div>

      <div class="cal-head-right">
        <div
          ref="modeTrackRef"
          class="seg-track cal-mode-seg"
          role="tablist"
          :aria-label="t('calendar.eyebrow')"
        >
          <span ref="modeGliderRef" class="fx-glider" aria-hidden="true" />
          <button
            ref="gridModeBtnRef"
            type="button"
            role="tab"
            class="seg-btn"
            :class="{'is-active': viewMode === 'grid'}"
            :aria-selected="viewMode === 'grid'"
            :tabindex="viewMode === 'grid' ? 0 : -1"
            @click="setViewMode('grid')"
            @keydown="onModeTabKeydown"
          >
            {{ t('calendar.modeGrid') }}
          </button>
          <button
            ref="listModeBtnRef"
            type="button"
            role="tab"
            class="seg-btn"
            :class="{'is-active': viewMode === 'list'}"
            :aria-selected="viewMode === 'list'"
            :tabindex="viewMode === 'list' ? 0 : -1"
            @click="setViewMode('list')"
            @keydown="onModeTabKeydown"
          >
            {{ t('calendar.modeList') }}
          </button>
        </div>

        <div class="cal-nav" role="group" :aria-label="t('calendar.navAria')">
          <button
            ref="prevMonthBtnRef"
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
            ref="thisMonthBtnRef"
            type="button"
            class="cal-nav-current"
            :disabled="!canGoCurrent"
            @click="goToMonth(currentMonth)"
          >
            {{ t('calendar.thisMonth') }}
          </button>
          <button
            ref="nextMonthBtnRef"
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

        <button
          v-if="closable"
          ref="closeBtnRef"
          type="button"
          class="cal-close-btn"
          :aria-label="t('calendar.closeAria')"
          @click="emit('close')"
        >
          <AppIcon name="x" :size="15" />
        </button>
      </div>
    </header>

    <div class="cal-body">
      <div v-if="errorText && monthData" class="alert-banner cal-inline-alert" role="alert">
        <AppIcon name="alert" :size="15" />
        <span>{{ errorText }}</span>
        <button
          ref="inlineRetryBtnRef"
          type="button"
          class="btn-link alert-retry"
          @keydown="guardBusyKeydown($event)"
          @click="retry($event)"
        >
          {{ t('today.retry') }}
        </button>
      </div>

      <div class="cal-viewport" :class="{'is-loading': isLoading && monthData}" :aria-busy="isLoading">
        <span class="cal-progress" aria-hidden="true" />

        <div v-if="monthData" class="cal-dual-stage">
          <!-- Left Pane: Zero-Jump Dual-Layer Jewel Stamp Matrix & Scrollable Word List -->
          <div class="cal-matrix-pane">
            <div
              class="cal-grid-layer"
              :class="{'is-hidden-mode': viewMode !== 'grid'}"
              :inert="viewMode !== 'grid' || undefined"
              :aria-hidden="viewMode !== 'grid' ? 'true' : undefined"
            >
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

              <Transition :name="`cal-slide-${direction}`" mode="out-in">
                <ol
                  :key="monthData.month"
                  class="cal-grid cal-stamp-grid"
                  :aria-label="monthTitle"
                >
                  <li
                    v-for="cell in cells"
                    :key="cell.key"
                    class="cal-cell cal-stamp-cell"
                    :class="{
                      'has-edition': cell.day !== null,
                      'is-padding': !cell.inMonth,
                      'is-today': cell.isToday,
                      'is-selected': cell.isSelected,
                      'is-previewed': cell.day !== null && cell.iso === activePreviewDate,
                      'is-future': cell.isFuture,
                      'is-weekend': cell.isWeekend,
                    }"
                    :aria-hidden="cell.day === null ? 'true' : undefined"
                  >
                    <button
                      v-if="cell.day"
                      type="button"
                      class="cal-day cal-day-stamp"
                      :data-cefr="cefrBand(cell.day.cefr)"
                      :data-cefr-level="cell.day.cefr || undefined"
                      :aria-label="dayAriaLabel(cell)"
                      :aria-current="cell.isToday ? 'date' : undefined"
                      :title="cell.day.zh ? `${cell.day.word} · ${cell.day.zh}` : cell.day.word"
                      @click="onStampClick(cell.iso)"
                    >
                      <span class="cal-stamp-num tabular-nums">{{ pad2(cell.dayNum) }}</span>
                      <span class="cal-stamp-jewel" aria-hidden="true" />
                      <span class="sr-only cal-word">{{ cell.day.word }}</span>
                      <span v-if="cell.day.zh" class="sr-only cal-gloss" lang="zh-CN">{{ cell.day.zh }}</span>
                    </button>
                    <span v-else-if="cell.inMonth" class="cal-day cal-day-blank cal-day-stamp cal-day-stamp-blank">
                      <span class="cal-stamp-num tabular-nums">{{ cell.dayNum }}</span>
                    </span>
                  </li>
                </ol>
              </Transition>
            </div>

            <div
              ref="wordListLayerRef"
              class="cal-wordlist-layer"
              :class="{'is-active-mode': viewMode === 'list'}"
              :inert="viewMode !== 'list' || undefined"
              :aria-hidden="viewMode !== 'list' ? 'true' : undefined"
            >
              <Transition :name="`cal-slide-${direction}`" mode="out-in">
                <div :key="monthData.month" class="cal-wordlist-pane">
                  <button
                    v-for="item in sortedStoredDays"
                    :key="item.date"
                    type="button"
                    class="cal-wordlist-row"
                    :class="{'is-previewed': item.date === activePreviewDate}"
                    :data-list-date="item.date"
                    @click="onStampClick(item.date)"
                  >
                    <span class="cal-wordlist-date tabular-nums">{{ item.date.slice(5) }}</span>
                    <span class="cal-wordlist-main">
                      <span class="cal-wordlist-word">{{ item.word }}</span>
                      <span v-if="item.zh" class="cal-wordlist-gloss" lang="zh-CN">{{ item.zh }}</span>
                    </span>
                    <span
                      v-if="item.cefr"
                      class="meta-badge meta-badge-cefr"
                      :data-cefr="item.cefr"
                    >
                      {{ item.cefr }}
                    </span>
                  </button>
                </div>
              </Transition>
            </div>
          </div>

          <!-- Right Pane: Locked-Height Zero-Jump Tear-Off Almanac Sheet -->
          <aside class="tearoff-almanac-sheet">
            <div class="tearoff-perforation">
              <span class="tearoff-date-code tabular-nums">
                {{ activePreviewDay ? activePreviewDay.date : (displayMonth || '—') }}
              </span>
              <span
                v-if="activePreviewDay?.cefr"
                class="meta-badge meta-badge-cefr"
                :data-cefr="activePreviewDay.cefr"
              >
                {{ activePreviewDay.cefr }}
              </span>
            </div>

            <div class="tearoff-leaf-stage">
              <Transition :name="almanacSlideName" mode="out-in">
                <div
                  v-if="activePreviewDay"
                  :key="activePreviewDay.date"
                  class="tearoff-leaf-content"
                >
                  <div class="tearoff-word-row">
                    <h3 class="tearoff-word">{{ activePreviewDay.word }}</h3>
                    <span class="tearoff-watermark tabular-nums" aria-hidden="true">
                      {{ activePreviewDay.date.slice(8, 10) }}
                    </span>
                  </div>

                  <div
                    v-if="activeWordDetail?.ipa?.uk || activeWordDetail?.ipa?.us"
                    class="tearoff-ipa-row"
                  >
                    <button
                      v-if="activeWordDetail?.ipa?.uk"
                      type="button"
                      class="ipa-btn tearoff-ipa-btn"
                      :class="{'is-speaking': speakingAccent === 'en-GB'}"
                      :aria-label="t('word.pronounceUkAria', {word: activePreviewDay.word})"
                      @click="speakWord(activePreviewDay.word, 'en-GB')"
                    >
                      <span class="ipa-region">UK</span>
                      <span class="ipa-phonetic">{{ activeWordDetail.ipa.uk }}</span>
                    </button>
                    <button
                      v-if="activeWordDetail?.ipa?.us"
                      type="button"
                      class="ipa-btn tearoff-ipa-btn"
                      :class="{'is-speaking': speakingAccent === 'en-US'}"
                      :aria-label="t('word.pronounceUsAria', {word: activePreviewDay.word})"
                      @click="speakWord(activePreviewDay.word, 'en-US')"
                    >
                      <span class="ipa-region">US</span>
                      <span class="ipa-phonetic">{{ activeWordDetail.ipa.us }}</span>
                    </button>
                  </div>

                  <ul
                    v-if="activeWordDetail?.senses && activeWordDetail.senses.length > 0"
                    class="tearoff-sense-list"
                  >
                    <li
                      v-for="(sense, sIdx) in activeWordDetail.senses.slice(0, 4)"
                      :key="sIdx"
                      class="tearoff-sense-item"
                    >
                      <span v-if="sense.pos" class="sense-pos tearoff-pos">{{ formatPos(sense.pos) }}</span>
                      <div class="tearoff-sense-body">
                        <p v-if="sense.zh" class="tearoff-sense-zh" lang="zh-CN">{{ sense.zh }}</p>
                        <p v-if="sense.en && (!sense.zh || activeWordDetail.senses.length <= 2)" class="tearoff-sense-en">
                          {{ sense.en }}
                        </p>
                      </div>
                    </li>
                  </ul>
                  <p v-else-if="activePreviewDay.zh" class="tearoff-gloss" lang="zh-CN">
                    {{ activePreviewDay.zh }}
                  </p>
                </div>
                <div v-else key="empty-almanac" class="tearoff-leaf-empty">
                  <p class="tearoff-gloss">{{ emptyNoteText || t('calendar.noEditions') }}</p>
                </div>
              </Transition>

              <div v-if="activePreviewDay" class="tearoff-actions">
                <button
                  type="button"
                  class="btn btn-primary btn-sm tearoff-open-btn"
                  @click="onLookupWord(activePreviewDay.word)"
                >
                  <span>{{ t('calendar.viewDetails') }}</span>
                  <span class="cta-icon-arrow" aria-hidden="true">
                    <AppIcon name="arrow-right" :size="14" />
                  </span>
                </button>
              </div>
            </div>
          </aside>
        </div>

        <div v-else-if="errorText" class="cal-state" role="alert">
          <span class="empty-state-medallion" aria-hidden="true">
            <AppIcon name="alert" :size="20" class="empty-state-icon" />
          </span>
          <p class="cal-state-text">{{ errorText }}</p>
          <button
            ref="stateRetryBtnRef"
            type="button"
            class="btn btn-secondary btn-sm"
            @keydown="guardBusyKeydown($event)"
            @click="retry($event)"
          >
            {{ t('today.retry') }}
          </button>
        </div>

        <div
          v-else
          class="cal-grid cal-grid-skeleton"
          role="status"
          :aria-label="t('calendar.loadingAria')"
        >
          <span v-for="n in 35" :key="n" class="skeleton-line cal-cell-skeleton" />
        </div>

        <Transition name="popover-fade">
          <div v-if="emptyNoteText" class="cal-empty-note" role="status">
            <span>{{ emptyNoteText }}</span>
          </div>
        </Transition>
      </div>
    </div>

    <footer class="cal-legend cal-legend-centered">
      <ul class="cal-legend-items">
        <li v-for="lvl in JEWEL_LEGEND_LEVELS" :key="lvl">
          <span class="cal-jewel-dot" :data-cefr-level="lvl" aria-hidden="true" />
          <span>{{ lvl }}</span>
        </li>
      </ul>
    </footer>
  </section>
</template>

<script setup lang="ts">
import {computed, nextTick, onMounted, onUnmounted, ref, watch} from 'vue';
import {guardBusyKeydown, usePendingFocusRestore} from '../composables/focus_restore';
import {useI18n} from '../composables/i18n';
import {scrollElementIntoView, syncGliderTrack} from '../composables/motion';
import {useSpeech} from '../composables/speech';
import {
  keyedMessage,
  rawMessage,
  renderUiMessage,
  type UiMessage,
} from '../composables/ui_message';
import type {CalendarDay, DailyCalendar, IpaTranscription, LexicalWord, WordSense} from '../types';
import AppIcon from './AppIcon.vue';

interface CalendarCell {
  key: string;
  /** `YYYY-MM-DD`; empty for padding cells outside the month. */
  iso: string;
  dayNum: number;
  inMonth: boolean;
  day: CalendarDay | null;
  order: number;
  isToday: boolean;
  isSelected: boolean;
  isFuture: boolean;
  isWeekend: boolean;
}

const props = withDefaults(
  defineProps<{
    /** The server's local date (`YYYY-MM-DD`), or empty while unknown. */
    serverDate: string;
    /** Initial edition date highlighted when the calendar mounts. */
    selectedDate: string;
    /** Optional preloaded word so the initial day displays IPA & POS without an extra fetch. */
    seedWord?: LexicalWord | null;
    /** Shows a modal close button in the top-right header when true. */
    closable?: boolean;
  }>(),
  {
    seedWord: null,
    closable: false,
  },
);

const emit = defineEmits<{
  select: [date: string];
  'lookup-word': [word: string];
  close: [];
}>();

const HEADING_ID = 'edition-calendar-heading';
const MONTH_RE = /^\d{4}-\d{2}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const JSON_HEADERS = {Accept: 'application/json'} as const;
const JEWEL_LEGEND_LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] as const;

const i18n = useI18n();
const {t} = i18n;
const {
  speaking: isSpeakingWord,
  speakingAccent,
  speak: speakWord,
  cancel: cancelSpeech,
} = useSpeech();

const rootRef = ref<HTMLElement | null>(null);
const headingRef = ref<HTMLElement | null>(null);
const modeTrackRef = ref<HTMLElement | null>(null);
const modeGliderRef = ref<HTMLElement | null>(null);
const gridModeBtnRef = ref<HTMLButtonElement | null>(null);
const listModeBtnRef = ref<HTMLButtonElement | null>(null);
const prevMonthBtnRef = ref<HTMLButtonElement | null>(null);
const thisMonthBtnRef = ref<HTMLButtonElement | null>(null);
const nextMonthBtnRef = ref<HTMLButtonElement | null>(null);
const closeBtnRef = ref<HTMLButtonElement | null>(null);
const inlineRetryBtnRef = ref<HTMLButtonElement | null>(null);
const stateRetryBtnRef = ref<HTMLButtonElement | null>(null);
const wordListLayerRef = ref<HTMLElement | null>(null);
const retryFocus = usePendingFocusRestore();

const viewMode = ref<'grid' | 'list'>('grid');
const previewDate = ref<string>('');
const selectedIso = ref<string>(props.selectedDate);
const almanacSlideName = ref<'almanac-leaf-next' | 'almanac-leaf-prev'>('almanac-leaf-next');

interface CalendarWordSummary {
  word: string;
  ipa?: IpaTranscription;
  senses: WordSense[];
}

const wordDetails = ref<Record<string, CalendarWordSummary>>({});
let wordDetailSeq = 0;
let wordDetailAbort: AbortController | null = null;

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

function syncModeGlider(animate = true): void {
  const activeBtn = viewMode.value === 'grid' ? gridModeBtnRef.value : listModeBtnRef.value;
  syncGliderTrack(modeTrackRef.value, modeGliderRef.value, activeBtn, 'x', {animate});
}

function setViewMode(nextMode: 'grid' | 'list'): void {
  if (viewMode.value === nextMode) {
    return;
  }
  viewMode.value = nextMode;
  void nextTick(() => {
    syncModeGlider(true);
    if (nextMode === 'list' && wordListLayerRef.value && activePreviewDate.value) {
      const activeRow = wordListLayerRef.value.querySelector<HTMLElement>(
        `[data-list-date="${activePreviewDate.value}"]`,
      );
      if (activeRow && typeof activeRow.scrollIntoView === 'function') {
        activeRow.scrollIntoView({block: 'nearest'});
      }
    }
  });
}

function onModeTabKeydown(event: KeyboardEvent): void {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  ) {
    return;
  }
  if (
    event.key !== 'ArrowLeft' &&
    event.key !== 'ArrowRight' &&
    event.key !== 'Home' &&
    event.key !== 'End'
  ) {
    return;
  }
  event.preventDefault();
  const nextMode: 'grid' | 'list' =
    event.key === 'Home'
      ? 'grid'
      : event.key === 'End'
        ? 'list'
        : viewMode.value === 'grid'
          ? 'list'
          : 'grid';
  setViewMode(nextMode);
  (nextMode === 'grid' ? gridModeBtnRef.value : listModeBtnRef.value)?.focus();
}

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
    if (
      typeof day.date !== 'string' ||
      !day.date.startsWith(candidate.month) ||
      !ISO_DATE_RE.test(day.date) ||
      typeof day.word !== 'string' ||
      day.word.trim() === ''
    ) {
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
const targetMonth = computed<string>(() =>
  isLoading.value ? (pendingMonth.value || currentMonth.value || displayMonth.value) : displayMonth.value,
);
const monthData = computed<DailyCalendar | null>(() => months.value[displayMonth.value] ?? null);

const sortedStoredDays = computed<CalendarDay[]>(() => {
  const data = monthData.value;
  if (!data) {
    return [];
  }
  return [...data.days].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
});

const activePreviewDate = computed<string>(() => {
  const data = monthData.value;
  if (!data || data.days.length === 0) {
    return '';
  }
  if (previewDate.value && data.days.some((d) => d.date === previewDate.value)) {
    return previewDate.value;
  }
  if (selectedIso.value && data.days.some((d) => d.date === selectedIso.value)) {
    return selectedIso.value;
  }
  if (props.selectedDate && data.days.some((d) => d.date === props.selectedDate)) {
    return props.selectedDate;
  }
  return data.days[data.days.length - 1]?.date ?? '';
});

const activePreviewDay = computed<CalendarDay | null>(() => {
  const data = monthData.value;
  const target = activePreviewDate.value;
  if (!data || !target) {
    return null;
  }
  return data.days.find((d) => d.date === target) ?? null;
});

const activeWordDetail = computed<CalendarWordSummary | null>(() => {
  const word = activePreviewDay.value?.word;
  if (!word) {
    return null;
  }
  return wordDetails.value[word.toLowerCase()] ?? null;
});

function formatPos(pos: string): string {
  const clean = pos.trim();
  if (!clean) {
    return '';
  }
  return clean.endsWith('.') ? clean : `${clean}.`;
}

function cacheLexicalWord(item: {word?: unknown; ipa?: unknown; senses?: unknown} | null | undefined): void {
  if (!item || typeof item.word !== 'string' || !item.word.trim()) {
    return;
  }
  const key = item.word.trim().toLowerCase();
  let ipa: IpaTranscription | undefined;
  if (typeof item.ipa === 'object' && item.ipa !== null && !Array.isArray(item.ipa)) {
    const rawIpa = item.ipa as Record<string, unknown>;
    const uk = typeof rawIpa.uk === 'string' && rawIpa.uk.trim() ? rawIpa.uk.trim() : undefined;
    const us = typeof rawIpa.us === 'string' && rawIpa.us.trim() ? rawIpa.us.trim() : undefined;
    if (uk || us) {
      ipa = {uk, us};
    }
  }
  const senses: WordSense[] = [];
  if (Array.isArray(item.senses)) {
    for (const s of item.senses as unknown[]) {
      if (typeof s !== 'object' || s === null) {
        continue;
      }
      const rec = s as Record<string, unknown>;
      const pos = typeof rec.pos === 'string' ? rec.pos.trim() : '';
      const zh = typeof rec.zh === 'string' && rec.zh.trim() ? rec.zh.trim() : undefined;
      const en = typeof rec.en === 'string' && rec.en.trim() ? rec.en.trim() : undefined;
      if (pos || zh || en) {
        senses.push({pos, zh, en});
      }
    }
  }
  if (!ipa && senses.length === 0) {
    return;
  }
  wordDetails.value = {
    ...wordDetails.value,
    [key]: {word: item.word.trim(), ipa, senses},
  };
}

function cancelWordDetailRequest(): void {
  wordDetailSeq += 1;
  wordDetailAbort?.abort();
  wordDetailAbort = null;
}

async function ensureWordDetail(word: string): Promise<void> {
  const trimmed = word.trim();
  if (!trimmed) {
    return;
  }
  const key = trimmed.toLowerCase();
  if (wordDetails.value[key]) {
    return;
  }
  const reqSeq = ++wordDetailSeq;
  wordDetailAbort?.abort();
  const controller = new AbortController();
  wordDetailAbort = controller;
  try {
    const resp = await fetch(`/api/v1/dictionary/${encodeURIComponent(trimmed)}.json?examples=0`, {
      headers: JSON_HEADERS,
      signal: controller.signal,
    });
    if (reqSeq !== wordDetailSeq || !resp.ok) {
      return;
    }
    const env = (await resp.json().catch(() => null)) as {data?: unknown} | null;
    if (reqSeq !== wordDetailSeq || typeof env?.data !== 'object' || env.data === null) {
      return;
    }
    cacheLexicalWord(env.data as {word?: unknown; ipa?: unknown; senses?: unknown});
  } catch {
    // Gracefully fall back to CalendarDay's built-in zh gloss.
  } finally {
    if (reqSeq === wordDetailSeq) {
      wordDetailAbort = null;
    }
  }
}

function onStampClick(iso: string): void {
  const prev = activePreviewDate.value;
  if (iso && iso !== prev) {
    almanacSlideName.value = prev && iso < prev ? 'almanac-leaf-prev' : 'almanac-leaf-next';
  }
  selectedIso.value = iso;
  previewDate.value = iso;
  emit('select', iso);
}

function onLookupWord(word: string): void {
  const trimmed = word.trim();
  if (!trimmed) {
    return;
  }
  emit('lookup-word', trimmed);
}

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
const weekStart = computed<number>(() => (i18n.locale.value === 'zh-CN' ? 1 : 0));

const weekdays = computed<Array<{weekday: number; label: string; weekend: boolean}>>(() => {
  const fmt = new Intl.DateTimeFormat(localeTag.value, {
    timeZone: 'UTC',
    weekday: i18n.locale.value === 'zh-CN' ? 'narrow' : 'short',
  });
  return Array.from({length: 7}, (_, i) => {
    const weekday = (weekStart.value + i) % 7;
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
    return t('calendar.title');
  }
  const [y, m] = month.split('-').map(Number);
  if (i18n.locale.value === 'zh-CN') {
    return `${y}年${m}月`;
  }
  return formatDate(`${month}-01`, {month: 'long', year: 'numeric'});
});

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
      isSelected: inMonth && iso === (selectedIso.value || props.selectedDate),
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
    const resp = await fetch(`/api/v1/daily/calendar.json${query}`, {
      headers: JSON_HEADERS,
      signal: controller.signal,
      ...(revalidate ? {cache: 'no-cache' as RequestCache} : {}),
    });
    if (reqSeq !== requestSeq) {
      return;
    }
    if (!resp.ok) {
      if (resp.status === 400 && month && month !== currentMonth.value) {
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
    if (!month && data.month < currentMonth.value) {
      await loadMonth(currentMonth.value, true);
      return;
    }
    // Revalidate once if the HTTP cache served a previous day's copy for an affected month.
    if (
      !revalidate &&
      typeof serverDate === 'string' &&
      ISO_DATE_RE.test(serverDate) &&
      today.value &&
      serverDate < today.value &&
      (data.month === currentMonth.value || data.month === monthOf(serverDate))
    ) {
      await loadMonth(month, true);
      return;
    }
    months.value = {...months.value, [data.month]: data};
    firstDate.value = data.first_date ?? '';
    displayMonth.value = data.month;
    previewDate.value = '';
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
    previewDate.value = '';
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

async function retry(event?: MouseEvent): Promise<void> {
  if (isLoading.value) {
    return;
  }
  const trigger =
    event?.currentTarget instanceof HTMLElement
      ? event.currentTarget
      : (inlineRetryBtnRef.value ?? stateRetryBtnRef.value);
  const pending = retryFocus.begin(trigger);
  try {
    await loadMonth(lastRequest.month, lastRequest.revalidate);
    await nextTick();
    if (!pending.isActive() || isLoading.value) {
      return;
    }
    if (errorText.value) {
      pending.restore(inlineRetryBtnRef.value ?? stateRetryBtnRef.value);
    } else if (monthData.value) {
      pending.restore(headingRef.value);
    }
  } finally {
    pending.cancel();
  }
}

function reveal(): void {
  scrollElementIntoView(rootRef.value, {block: 'start'});
  headingRef.value?.focus({preventScroll: true});
}

defineExpose({reveal});

watch(
  () => props.seedWord,
  (w) => {
    if (w) {
      cacheLexicalWord(w);
    }
  },
  {immediate: true},
);

watch(
  [() => activePreviewDay.value?.date ?? '', () => activePreviewDay.value?.word ?? ''],
  ([, word], prev) => {
    if (prev !== undefined && isSpeakingWord.value) {
      cancelSpeech();
    }
    if (word) {
      void ensureWordDetail(word);
    }
  },
  {immediate: true},
);

watch([canPrev, canNext, canGoCurrent], ([nextPrev, nextNext, nextCurrent]) => {
  const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
  if (!activeEl) {
    return;
  }
  // Move focus before a nav button disables itself at the first or last month.
  let fallback: HTMLElement | null = null;
  if (activeEl === prevMonthBtnRef.value && !nextPrev) {
    fallback =
      (nextCurrent ? thisMonthBtnRef.value : null) ??
      (nextNext ? nextMonthBtnRef.value : null) ??
      closeBtnRef.value ??
      headingRef.value;
  } else if (activeEl === nextMonthBtnRef.value && !nextNext) {
    fallback =
      (nextPrev ? prevMonthBtnRef.value : null) ??
      closeBtnRef.value ??
      headingRef.value;
  } else if (activeEl === thisMonthBtnRef.value && !nextCurrent) {
    fallback =
      (nextPrev ? prevMonthBtnRef.value : null) ??
      closeBtnRef.value ??
      headingRef.value;
  }
  if (fallback) {
    const target = fallback;
    void nextTick(() => {
      if (target.isConnected && !target.hasAttribute('disabled')) {
        target.focus({preventScroll: true});
      }
    });
  }
});

watch(viewMode, () => {
  if (isSpeakingWord.value) {
    cancelSpeech();
  }
});

watch(
  () => props.selectedDate,
  (iso) => {
    selectedIso.value = iso;
    if (ISO_DATE_RE.test(iso)) {
      previewDate.value = iso;
    }
    const month = monthOf(iso);
    if (!month || (currentMonth.value && month > currentMonth.value)) {
      return;
    }
    goToMonth(month);
  },
);

watch(
  () => i18n.locale.value,
  () => {
    void nextTick(() => syncModeGlider(false));
  },
);

watch(
  () => props.serverDate,
  (next, prev) => {
    const baseline = prev || responseServerDate.value;
    if (!baseline || !next || next <= baseline) {
      return;
    }
    const stale = new Set([monthOf(baseline), monthOf(next)]);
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
  void nextTick(() => syncModeGlider(false));
});

onUnmounted(() => {
  cancelRequest();
  cancelWordDetailRequest();
});
</script>
