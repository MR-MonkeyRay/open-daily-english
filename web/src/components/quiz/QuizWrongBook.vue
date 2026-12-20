<template>
  <section
    ref="sectionRef"
    class="quiz-wrongbook"
    :aria-label="t('quiz.wrongBook.heading')"
  >
    <!-- Global empty state: no entries saved at all -->
    <div
      v-if="allEntries.length === 0"
      ref="emptyAllRef"
      class="empty-state-card quiz-wrongbook-empty"
      tabindex="-1"
    >
      <span class="empty-state-medallion" aria-hidden="true">
        <AppIcon name="book-open" :size="20" class="empty-state-icon" />
      </span>
      <h3 class="quiz-placeholder-title">{{ t('quiz.wrongBook.emptyAllTitle') }}</h3>
      <p class="empty-state-text">{{ t('quiz.wrongBook.emptyAllBody') }}</p>
      <div
        v-if="clearResultBanner"
        ref="clearBannerRef"
        class="notice-banner quiz-clear-banner"
        :class="clearBannerClass"
        :role="clearResult === 'failed' ? 'alert' : 'status'"
        tabindex="-1"
      >
        <AppIcon name="alert" :size="15" />
        <span>{{ clearResultBanner }}</span>
      </div>
      <button
        type="button"
        class="btn btn-primary quiz-wrongbook-empty-cta"
        @click="emit('go-to-start')"
      >
        {{ t('quiz.wrongBook.emptyAllCta') }}
      </button>
    </div>

    <template v-else>
      <div class="quiz-card quiz-wrongbook-toolbar">
        <div class="quiz-wrongbook-toolbar-top">
          <div
            class="quiz-filter-rail"
            role="group"
            :aria-label="t('quiz.wrongBook.filterAria')"
          >
            <button
              type="button"
              class="cefr-pill quiz-filter-btn tabular-nums"
              :class="{'is-active': filter === 'active'}"
              data-filter="active"
              :aria-pressed="filter === 'active'"
              @click="setFilter('active')"
            >
              {{ t('quiz.wrongBook.filterActive', {count: formattedActiveCount}) }}
            </button>
            <button
              type="button"
              class="cefr-pill quiz-filter-btn tabular-nums"
              :class="{'is-active': filter === 'mastered'}"
              data-filter="mastered"
              :aria-pressed="filter === 'mastered'"
              @click="setFilter('mastered')"
            >
              {{ t('quiz.wrongBook.filterMastered', {count: formattedMasteredCount}) }}
            </button>
            <button
              type="button"
              class="cefr-pill quiz-filter-btn tabular-nums"
              :class="{'is-active': filter === 'all'}"
              data-filter="all"
              :aria-pressed="filter === 'all'"
              @click="setFilter('all')"
            >
              {{ t('quiz.wrongBook.filterAll', {count: formattedAllCount}) }}
            </button>
          </div>

          <div class="quiz-wrongbook-sort">
            <label for="quiz-wrongbook-sort-select" class="quiz-setup-label">
              {{ t('quiz.wrongBook.sortLabel') }}
            </label>
            <select
              id="quiz-wrongbook-sort-select"
              v-model="sortMode"
              class="quiz-sort-select"
            >
              <option value="recent">{{ t('quiz.wrongBook.sortRecent') }}</option>
              <option value="frequent">{{ t('quiz.wrongBook.sortFrequent') }}</option>
            </select>
          </div>
        </div>

        <div class="quiz-wrongbook-toolbar-actions">
          <button
            type="button"
            class="btn btn-primary quiz-wrongbook-practice-btn"
            :disabled="activeEntriesCount === 0"
            @click="onStartPractice"
          >
            {{ t('quiz.wrongBook.practiceBtn') }}
          </button>
          <button
            type="button"
            class="btn btn-secondary quiz-wrongbook-clear-mastered-btn"
            :disabled="masteredEntriesCount === 0"
            @click="onClearMasteredClick"
          >
            {{ t('quiz.wrongBook.clearMasteredBtn') }}
          </button>
        </div>

        <div
          v-if="clearResultBanner"
          ref="clearBannerRef"
          class="notice-banner quiz-clear-banner"
          :class="clearBannerClass"
          :role="clearResult === 'failed' ? 'alert' : 'status'"
          tabindex="-1"
        >
          <AppIcon name="alert" :size="15" />
          <span>{{ clearResultBanner }}</span>
        </div>
      </div>

      <!-- Filtered empty state -->
      <div
        v-if="filteredEntries.length === 0"
        ref="emptyFilterRef"
        class="empty-state-card quiz-wrongbook-empty-filter"
        tabindex="-1"
      >
        <h3 class="quiz-placeholder-title">{{ t('quiz.wrongBook.emptyFilterTitle') }}</h3>
        <p class="empty-state-text">{{ emptyFilterBody }}</p>
        <button
          type="button"
          class="btn btn-secondary quiz-wrongbook-show-all-btn"
          @click="onShowAllFromEmpty($event)"
        >
          {{ t('quiz.wrongBook.showAllBtn') }}
        </button>
      </div>

      <!-- Entry list -->
      <ul v-else class="quiz-wrongbook-list">
        <li
          v-for="entry in filteredEntries"
          :key="entry.word"
          class="quiz-card quiz-wrongbook-item"
          :class="{
            'is-mastered': getWrongBookEntryState(entry) === 'mastered',
            'is-paused': getWrongBookEntryState(entry) === 'paused',
          }"
          :data-entry-word="entry.word"
        >
          <div class="quiz-wrongbook-item-head">
            <div class="quiz-wrongbook-word-group">
              <span class="quiz-wrongbook-word">{{ entry.word }}</span>
              <span
                v-if="entry.cefr"
                class="meta-badge meta-badge-cefr"
                :data-cefr="entry.cefr"
              >
                {{ entry.cefr }}
              </span>
              <span
                class="quiz-status-badge"
                :class="entryBadgeClass(entry)"
              >
                {{ entryStatusLabel(entry) }}
              </span>
            </div>
            <a
              :href="buildExploreWordHref(entry.word)"
              class="quiz-option-entry-link quiz-wrongbook-word-link"
              @click="onWordLinkClick($event, entry.word)"
            >
              <span>{{ t('quiz.option.viewFullEntry') }}</span>
              <AppIcon name="arrow-right" :size="13" />
            </a>
          </div>

          <div v-if="entry.ipa?.us || entry.ipa?.uk" class="ipa-row quiz-ipa-row">
            <span v-if="entry.ipa?.us" class="quiz-ipa-pill">
              <span class="ipa-region">US</span>
              <span class="ipa-phonetic">{{ entry.ipa.us }}</span>
            </span>
            <span v-if="entry.ipa?.uk" class="quiz-ipa-pill">
              <span class="ipa-region">UK</span>
              <span class="ipa-phonetic">{{ entry.ipa.uk }}</span>
            </span>
          </div>

          <ol v-if="entry.senses.length > 0" class="sense-list quiz-wrongbook-senses">
            <li
              v-for="(sense, idx) in entry.senses.slice(0, MAX_WRONGBOOK_SENSES)"
              :key="idx"
              class="sense-item"
            >
              <span class="sense-index tabular-nums" aria-hidden="true">
                {{ String(idx + 1).padStart(2, '0') }}
              </span>
              <span class="sense-pos">{{ sense.pos }}</span>
              <div class="sense-body">
                <p v-if="sense.zh" class="sense-zh">{{ sense.zh }}</p>
                <p v-else-if="sense.en" class="sense-en quiz-wrongbook-sense-en">{{ sense.en }}</p>
              </div>
            </li>
          </ol>

          <div class="quiz-wrongbook-meta tabular-nums">
            <span
              v-if="entry.wrongCount > 0"
              class="quiz-meta-chip quiz-wrongbook-wrong-count"
            >
              {{
                t('quiz.wrongBook.wrongCount', {
                  count: formatInteger(entry.wrongCount, locale),
                })
              }}
            </span>
            <span
              v-else
              class="quiz-meta-chip quiz-wrongbook-manual-added"
            >
              {{ t('quiz.wrongBook.manualAdded') }}
            </span>
            <span class="quiz-meta-chip quiz-wrongbook-streak">
              {{
                t('quiz.wrongBook.streakProgress', {
                  streak: formatInteger(
                    Math.min(entry.correctStreak, MASTERED_STREAK_THRESHOLD),
                    locale,
                  ),
                  target: formattedMasteredTarget,
                })
              }}
            </span>
            <span
              v-if="entry.wrongCount > 0 && entry.lastWrongAt"
              class="quiz-wrongbook-last-missed"
            >
              {{
                t('quiz.wrongBook.lastMissed', {
                  date: formatLocalDateTime(entry.lastWrongAt, locale),
                })
              }}
            </span>
          </div>

          <div class="quiz-wrongbook-item-actions">
            <button
              v-if="getWrongBookEntryState(entry) === 'active'"
              type="button"
              class="btn btn-secondary btn-sm quiz-wrongbook-master-btn"
              @click="onToggleStatus(entry.word, 'mastered')"
            >
              {{ t('quiz.wrongBook.markMasteredBtn') }}
            </button>
            <button
              v-else-if="getWrongBookEntryState(entry) === 'mastered'"
              type="button"
              class="btn btn-secondary btn-sm quiz-wrongbook-restore-btn"
              @click="onToggleStatus(entry.word, 'active')"
            >
              {{ t('quiz.wrongBook.restoreActiveBtn') }}
            </button>
            <button
              v-else
              type="button"
              class="btn btn-secondary btn-sm quiz-wrongbook-requeue-btn"
              @click="onToggleStatus(entry.word, 'active')"
            >
              {{ t('quiz.wrongBook.resumePracticeBtn') }}
            </button>

            <div
              v-if="pendingDeleteWord === entry.word"
              class="quiz-inline-confirm"
              role="group"
              :aria-label="t('quiz.wrongBook.confirmDeletePrompt', {word: entry.word})"
              @keydown.esc.stop.prevent="cancelDelete(entry.word)"
            >
              <span class="quiz-inline-confirm-text">
                {{ t('quiz.wrongBook.confirmDeletePrompt', {word: entry.word}) }}
              </span>
              <button
                type="button"
                class="btn btn-danger btn-sm quiz-wrongbook-confirm-delete-btn"
                @keydown="guardConfirmKeydown"
                @click="confirmDelete(entry.word)"
              >
                {{ t('quiz.wrongBook.confirmDeleteBtn') }}
              </button>
              <button
                type="button"
                class="btn btn-ghost btn-sm quiz-wrongbook-cancel-delete-btn"
                @click="cancelDelete(entry.word)"
              >
                {{ t('quiz.wrongBook.cancelBtn') }}
              </button>
            </div>
            <button
              v-else
              type="button"
              class="btn btn-ghost btn-sm quiz-wrongbook-delete-btn"
              @click="requestDelete(entry.word)"
            >
              {{ t('quiz.wrongBook.deleteBtn') }}
            </button>
          </div>
        </li>
      </ul>
    </template>
  </section>
</template>

<script setup lang="ts">
import {computed, nextTick, ref} from 'vue';
import {buildExploreWordHref, isPlainPrimaryClick} from '../../composables/explore_link';
import {usePendingFocusRestore} from '../../composables/focus_restore';
import {formatInteger} from '../../composables/format';
import {useI18n, type MessageKey} from '../../composables/i18n';
import {guardConfirmKeydown} from '../../composables/quiz_confirm';
import {formatLocalDateTime, selectPracticeWords} from '../../composables/quiz_format';
import {
  getWrongBookEntryState,
  isWrongBookEntryActive,
  MASTERED_STREAK_THRESHOLD,
  MAX_WRONGBOOK_SENSES,
} from '../../composables/quiz_storage';
import type {
  QuizClearResult,
  QuizRoundSize,
  QuizWrongBookData,
  WrongBookEntry,
} from '../../quiz_types';
import AppIcon from '../AppIcon.vue';

type WrongBookFilter = 'active' | 'mastered' | 'all';
type WrongBookSort = 'recent' | 'frequent';

const CLEAR_MASTERED_KEYS: Record<QuizClearResult, MessageKey> = {
  ok: 'quiz.clear.mastered.ok',
  partial: 'quiz.clear.mastered.partial',
  failed: 'quiz.clear.mastered.failed',
};

const props = defineProps<{
  wrongBook: QuizWrongBookData;
  roundSize: QuizRoundSize;
  onClearMastered: () => QuizClearResult;
}>();

const emit = defineEmits<{
  'mark-mastered': [word: string];
  'restore-active': [word: string];
  'delete-word': [word: string];
  practice: [words: string[]];
  'open-word': [word: string];
  'go-to-start': [];
}>();

const {locale, t} = useI18n();

const sectionRef = ref<HTMLElement | null>(null);
const emptyAllRef = ref<HTMLElement | null>(null);
const emptyFilterRef = ref<HTMLElement | null>(null);
const clearBannerRef = ref<HTMLElement | null>(null);
const filterEmptyFocus = usePendingFocusRestore();

const filter = ref<WrongBookFilter>('active');
const sortMode = ref<WrongBookSort>('recent');
const pendingDeleteWord = ref<string | null>(null);
const clearResult = ref<QuizClearResult | null>(null);

const allEntries = computed<WrongBookEntry[]>(() => Object.values(props.wrongBook.entries));

const activeEntriesCount = computed<number>(
  () => allEntries.value.filter(isWrongBookEntryActive).length,
);

const masteredEntriesCount = computed<number>(
  () => allEntries.value.filter((entry) => getWrongBookEntryState(entry) === 'mastered').length,
);

const pausedEntriesCount = computed<number>(
  () => allEntries.value.filter((entry) => getWrongBookEntryState(entry) === 'paused').length,
);

function entryBadgeClass(entry: WrongBookEntry): string {
  const state = getWrongBookEntryState(entry);
  if (state === 'mastered') {
    return 'is-mastered';
  }
  if (state === 'paused') {
    return 'is-paused';
  }
  return 'is-active';
}

function entryStatusLabel(entry: WrongBookEntry): string {
  const state = getWrongBookEntryState(entry);
  if (state === 'mastered') {
    return t('quiz.wrongBook.statusMastered');
  }
  if (state === 'paused') {
    return t('quiz.wrongBook.statusPaused');
  }
  return t('quiz.wrongBook.statusActive');
}

const formattedActiveCount = computed<string>(() =>
  formatInteger(activeEntriesCount.value, locale.value),
);
const formattedMasteredCount = computed<string>(() =>
  formatInteger(masteredEntriesCount.value, locale.value),
);
const formattedAllCount = computed<string>(() =>
  formatInteger(allEntries.value.length, locale.value),
);
const formattedMasteredTarget = computed<string>(() =>
  formatInteger(MASTERED_STREAK_THRESHOLD, locale.value),
);

function compareTimestampsDesc(aIso: string, bIso: string): number {
  const diff = Date.parse(bIso) - Date.parse(aIso);
  if (Number.isFinite(diff) && diff !== 0) {
    return diff;
  }
  if (aIso === bIso) {
    return 0;
  }
  return aIso > bIso ? -1 : 1;
}

const filteredEntries = computed<WrongBookEntry[]>(() => {
  const list =
    filter.value === 'all'
      ? [...allEntries.value]
      : allEntries.value.filter((entry) => getWrongBookEntryState(entry) === filter.value);

  return list.sort((a, b) => {
    const aTs = a.lastWrongAt ?? a.updatedAt;
    const bTs = b.lastWrongAt ?? b.updatedAt;
    if (sortMode.value === 'frequent') {
      if (a.wrongCount !== b.wrongCount) {
        return b.wrongCount - a.wrongCount;
      }
      const tsCmp = compareTimestampsDesc(aTs, bTs);
      if (tsCmp !== 0) {
        return tsCmp;
      }
    } else {
      const tsCmp = compareTimestampsDesc(aTs, bTs);
      if (tsCmp !== 0) {
        return tsCmp;
      }
      if (a.wrongCount !== b.wrongCount) {
        return b.wrongCount - a.wrongCount;
      }
    }
    return a.word < b.word ? -1 : a.word > b.word ? 1 : 0;
  });
});

const emptyFilterBody = computed<string>(() => {
  if (filter.value === 'mastered') {
    return t('quiz.wrongBook.emptyFilterMasteredBody', {target: formattedMasteredTarget.value});
  }
  if (pausedEntriesCount.value > 0) {
    return t('quiz.wrongBook.emptyFilterActivePausedBody');
  }
  return t('quiz.wrongBook.emptyFilterActiveBody');
});

const clearResultBanner = computed<string>(() =>
  clearResult.value ? t(CLEAR_MASTERED_KEYS[clearResult.value]) : '',
);

const clearBannerClass = computed<string>(() => {
  if (clearResult.value === 'failed') {
    return 'is-failed';
  }
  if (clearResult.value === 'partial') {
    return 'is-partial';
  }
  return 'is-ok';
});

function setFilter(next: WrongBookFilter): void {
  filter.value = next;
  pendingDeleteWord.value = null;
}

function onShowAllFromEmpty(event: MouseEvent): void {
  const trigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  filterEmptyFocus.arm(trigger);
  setFilter('all');
  void nextTick(() => {
    const allFilterBtn = sectionRef.value?.querySelector<HTMLElement>(
      '.quiz-filter-btn[data-filter="all"]',
    );
    filterEmptyFocus.restore(allFilterBtn);
  });
}

function onStartPractice(): void {
  const words = selectPracticeWords(props.wrongBook.entries, props.roundSize);
  if (words.length === 0) {
    return;
  }
  emit('practice', words);
}

function onClearMasteredClick(): void {
  pendingDeleteWord.value = null;
  clearResult.value = props.onClearMastered();
  void nextTick(() => {
    clearBannerRef.value?.focus();
  });
}

function findEntryElement(word: string): HTMLElement | null {
  const root = sectionRef.value;
  if (!root) {
    return null;
  }
  const items = root.querySelectorAll<HTMLElement>('.quiz-wrongbook-item');
  for (const item of items) {
    if (item.dataset.entryWord === word) {
      return item;
    }
  }
  return null;
}

function requestDelete(word: string): void {
  pendingDeleteWord.value = word;
  void nextTick(() => {
    const item = findEntryElement(word);
    const confirmBtn = item?.querySelector<HTMLElement>('.quiz-wrongbook-confirm-delete-btn');
    confirmBtn?.focus();
  });
}

function cancelDelete(word: string): void {
  pendingDeleteWord.value = null;
  void nextTick(() => {
    const item = findEntryElement(word);
    const deleteBtn = item?.querySelector<HTMLElement>('.quiz-wrongbook-delete-btn');
    deleteBtn?.focus();
  });
}

function restoreFocusAfterRowUpdate(
  word: string,
  nextFocusWord: string | null,
  sameRowSelector?: string,
): void {
  void nextTick(() => {
    if (sameRowSelector) {
      const sameItem = findEntryElement(word);
      const sameTarget = sameItem?.querySelector<HTMLElement>(sameRowSelector);
      if (sameTarget) {
        sameTarget.focus();
        return;
      }
    }
    if (nextFocusWord) {
      const nextItem = findEntryElement(nextFocusWord);
      const target = nextItem?.querySelector<HTMLElement>(
        '.quiz-wrongbook-word-link, button',
      );
      if (target) {
        target.focus();
        return;
      }
    }
    if (emptyAllRef.value) {
      emptyAllRef.value.focus();
      return;
    }
    if (emptyFilterRef.value) {
      emptyFilterRef.value.focus();
      return;
    }
    const activeFilterBtn = sectionRef.value?.querySelector<HTMLElement>(
      '.quiz-filter-btn.is-active',
    );
    activeFilterBtn?.focus();
  });
}

function getNeighborWord(word: string): string | null {
  const currentList = filteredEntries.value;
  const idx = currentList.findIndex((entry) => entry.word === word);
  if (idx < 0) {
    return null;
  }
  return currentList[idx + 1]?.word ?? currentList[idx - 1]?.word ?? null;
}

function onToggleStatus(word: string, nextStatus: 'active' | 'mastered'): void {
  const nextFocusWord = getNeighborWord(word);
  if (pendingDeleteWord.value === word) {
    pendingDeleteWord.value = null;
  }
  if (nextStatus === 'mastered') {
    emit('mark-mastered', word);
  } else {
    emit('restore-active', word);
  }
  restoreFocusAfterRowUpdate(
    word,
    nextFocusWord,
    nextStatus === 'mastered' ? '.quiz-wrongbook-restore-btn' : '.quiz-wrongbook-master-btn',
  );
}

function confirmDelete(word: string): void {
  const nextFocusWord = getNeighborWord(word);
  pendingDeleteWord.value = null;
  emit('delete-word', word);
  restoreFocusAfterRowUpdate(word, nextFocusWord);
}

function onWordLinkClick(event: MouseEvent, word: string): void {
  if (!isPlainPrimaryClick(event)) {
    return;
  }
  event.preventDefault();
  emit('open-word', word);
}
</script>
