<template>
  <section
    class="reading-stage"
    :aria-label="t('today.stageAria')"
  >
    <div ref="editionBarRef" class="edition-bar">
      <div class="edition-nav" role="group" :aria-label="t('today.dateAria')">
        <div class="edition-capsule">
          <button
            type="button"
            class="edition-step-btn"
            :disabled="!today.activeEditionDate.value"
            :aria-label="t('today.prevDayAria')"
            :title="t('today.prevDayTitle')"
            @click="onStepEditionDate(-1)"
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
              :title="t('today.dateTitle', {tz: today.serverTimezoneLabel.value})"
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
                <div v-if="today.historyEditions.value.length > 0" class="edition-popover-section">
                  <span class="edition-popover-heading">{{ t('today.recentEditions') }}</span>
                  <div class="edition-popover-list">
                    <button
                      v-for="item in today.historyEditions.value"
                      :key="item.date"
                      type="button"
                      class="edition-history-row"
                      :class="{'is-active': today.selectedDate.value === item.date}"
                      :aria-label="t('today.viewDateAria', {date: item.date})"
                      @click="onSelectHistoryDate(item.date)"
                    >
                      <span class="history-row-date tabular-nums">{{ formatShortDate(item.date) }}</span>
                      <span class="history-row-word">{{ item.word || '—' }}</span>
                      <span v-if="item.date === today.maxSelectableDate.value" class="history-row-tag">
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
            :disabled="!today.isViewingHistoryDate.value"
            :aria-label="t('today.nextDayAria')"
            :title="t('today.nextDayTitle')"
            @click="onStepEditionDate(1)"
          >
            <AppIcon name="chevron-right" :size="15" />
          </button>
        </div>

        <button
          v-if="today.isViewingHistoryDate.value"
          type="button"
          class="edition-today-pill"
          @click="onResetToToday"
        >
          {{ t('today.backToToday') }}
        </button>
      </div>

      <span
        class="edition-rollover tabular-nums"
        :title="t('today.rolloverTooltip', {tz: today.serverTimezoneLabel.value})"
      >
        <span class="rollover-pulse" aria-hidden="true" />
        <AppIcon name="clock" :size="13" class="rollover-icon" />
        <span class="rollover-prefix">{{ t('today.rolloverPrefix') }}</span>
        <span class="rollover-time">{{ formattedRollover }}</span>
      </span>
    </div>

    <div v-if="today.dailyErrorText.value" class="alert-banner" role="alert">
      <AppIcon name="alert" :size="15" />
      <span>{{ today.dailyErrorText.value }}</span>
      <button type="button" class="btn-link alert-retry" @click="today.retryDailyEdition">
        {{ t('today.retry') }}
      </button>
    </div>

    <div
      v-if="today.dailyFallbackFrom.value"
      class="notice-banner"
      role="status"
    >
      <template
        v-if="today.dailyEdition.value && today.dailyEdition.value.date !== today.dailyFallbackFrom.value"
      >
        {{ t('today.fallbackWithDate', {from: today.dailyFallbackFrom.value, to: today.dailyEdition.value.date}) }}
      </template>
      <template v-else>
        {{ t('today.fallbackLatest', {from: today.dailyFallbackFrom.value}) }}
      </template>
    </div>

    <Transition :name="today.dailyTransitionName.value" mode="out-in">
      <div
        v-if="today.dailyEdition.value"
        :key="`${today.dailyEdition.value.date}-${today.dailyEdition.value.word.id}`"
        class="editorial-spread"
      >
        <div class="spread-primary">
          <WordCard :word="today.dailyEdition.value.word" />
        </div>
        <aside class="spread-companion">
          <QuoteBox :quote="today.dailyEdition.value.quote" />
        </aside>
      </div>
      <WordCardSkeleton
        v-else-if="!today.dailyErrorText.value"
        key="daily-skeleton"
        :label="t('today.loadingAria')"
      />
    </Transition>

    <EditionCalendar
      ref="calendarRef"
      :server-date="today.maxSelectableDate.value"
      :selected-date="today.activeEditionDate.value"
      @select="onCalendarSelect"
    />
  </section>
</template>

<script setup lang="ts">
import {computed, nextTick, onMounted, onUnmounted, ref} from 'vue';
import {useI18n} from '../composables/i18n';
import {scrollElementIntoView} from '../composables/motion';
import {isValidIsoDate, type TodayEditionController} from '../composables/today_edition';
import AppIcon from './AppIcon.vue';
import EditionCalendar from './EditionCalendar.vue';
import QuoteBox from './QuoteBox.vue';
import WordCard from './WordCard.vue';
import WordCardSkeleton from './WordCardSkeleton.vue';

const props = defineProps<{
  today: TodayEditionController;
}>();

const i18n = useI18n();
const {t} = i18n;

const dateMenuOpen = ref<boolean>(false);
const dateMenuRef = ref<HTMLElement | null>(null);
const dateTriggerRef = ref<HTMLButtonElement | null>(null);
const datePopoverRef = ref<HTMLElement | null>(null);
const editionBarRef = ref<HTMLElement | null>(null);
const calendarRef = ref<InstanceType<typeof EditionCalendar> | null>(null);

const formattedEditionDate = computed<string>(() => {
  const iso = props.today.activeEditionDate.value;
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
  const iso = props.today.activeEditionDate.value;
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

const formattedRollover = computed<string>(() => {
  const total = Math.max(0, props.today.rolloverRemainingSec.value);
  const hrs = String(Math.floor(total / 3600)).padStart(2, '0');
  const mins = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const secs = String(total % 60).padStart(2, '0');
  return `${hrs}:${mins}:${secs}`;
});

function formatShortDate(isoDate: string): string {
  return isoDate.length >= 10 ? isoDate.slice(5) : isoDate;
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

function onStepEditionDate(delta: number): void {
  props.today.stepEditionDate(delta, () => closeDateMenu());
}

function onSelectHistoryDate(dateStr: string): void {
  closeDateMenu({restoreFocus: true});
  props.today.selectHistoryDate(dateStr);
}

function onResetToToday(): void {
  closeDateMenu();
  props.today.resetToToday();
}

/** Opens a calendar day's edition and brings its card into view. */
function onCalendarSelect(dateStr: string): void {
  const alreadyShown =
    dateStr === props.today.activeEditionDate.value &&
    props.today.dailyEdition.value?.date === dateStr &&
    !props.today.dailyError.value;
  if (!alreadyShown) {
    onSelectHistoryDate(dateStr);
  }
  scrollElementIntoView(editionBarRef.value, {block: 'nearest'});
}

function openCalendarFromMenu(): void {
  closeDateMenu();
  void nextTick(() => calendarRef.value?.reveal());
}

function handleOutsidePointerDown(event: PointerEvent): void {
  const target = event.target as Node | null;
  if (dateMenuOpen.value && dateMenuRef.value && target && !dateMenuRef.value.contains(target)) {
    closeDateMenu();
  }
}

function handleWindowKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && dateMenuOpen.value) {
    closeDateMenu({restoreFocus: true});
  }
}

onMounted(() => {
  document.addEventListener('pointerdown', handleOutsidePointerDown);
  window.addEventListener('keydown', handleWindowKeydown);
});

onUnmounted(() => {
  document.removeEventListener('pointerdown', handleOutsidePointerDown);
  window.removeEventListener('keydown', handleWindowKeydown);
});

defineExpose({closeDateMenu});
</script>
