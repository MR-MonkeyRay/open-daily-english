<template>
  <section
    class="reading-stage"
    :aria-label="t('explore.stageAria')"
  >
    <div class="explore-mode-bar">
      <div
        ref="modeTrackRef"
        class="seg-track explore-mode-seg"
        role="tablist"
        :aria-label="t('explore.modeAria')"
        :data-pointer-focus="modeTabPointerFocused ? '' : undefined"
        @pointerdown="onModeTabsPointerDown"
        @mousedown="onModeTabsPointerDown"
        @focusin="onModeTabsFocusIn"
        @focusout="onModeTabsFocusOut"
      >
        <span ref="modeGliderRef" class="fx-glider" aria-hidden="true" />
        <button
          ref="lookupModeBtnRef"
          type="button"
          role="tab"
          class="seg-btn"
          :class="{'is-active': exploreMode === 'lookup'}"
          :aria-selected="exploreMode === 'lookup'"
          :tabindex="exploreMode === 'lookup' ? 0 : -1"
          @click="onModeTabClick('lookup', $event)"
          @keydown="onModeTabKeydown"
        >
          <AppIcon name="search" :size="13" />
          <span>{{ t('explore.modeLookup') }}</span>
        </button>
        <button
          ref="flashModeBtnRef"
          type="button"
          role="tab"
          class="seg-btn"
          :class="{'is-active': exploreMode === 'flashcard'}"
          :aria-selected="exploreMode === 'flashcard'"
          :tabindex="exploreMode === 'flashcard' ? 0 : -1"
          @click="onModeTabClick('flashcard', $event)"
          @keydown="onModeTabKeydown"
        >
          <AppIcon name="layers" :size="13" />
          <span>{{ t('explore.modeFlashcard') }}</span>
        </button>
      </div>
    </div>

    <div v-show="exploreMode === 'lookup'" class="explorer-toolbar">
      <form class="search-form" @submit.prevent="onSearchSubmit">
        <div ref="searchBoxRef" class="search-field" @focusout="onSearchFocusOut">
          <AppIcon name="search" :size="16" class="search-leading-icon" />
          <input
            ref="lookupInputRef"
            v-model.trim="lookupQuery"
            class="search-input"
            type="search"
            autocomplete="off"
            role="combobox"
            :aria-expanded="explore.suggestionsListVisible.value"
            :aria-controls="explore.suggestionsListVisible.value ? 'explore-search-suggestions' : undefined"
            aria-autocomplete="list"
            :aria-activedescendant="activeSuggestionId"
            :placeholder="t('explore.searchPlaceholder')"
            :aria-label="t('explore.searchAria')"
            @input="explore.onLookupInput"
            @focus="explore.onLookupFocus"
            @compositionstart="isLookupComposing = true"
            @compositionend="isLookupComposing = false"
            @keydown="onLookupKeydown"
          >
          <kbd v-if="!lookupQuery" class="search-kbd" aria-hidden="true">/</kbd>
          <button
            v-if="lookupQuery"
            type="button"
            class="search-clear-btn"
            :aria-label="t('explore.clearSearchAria')"
            @click="onClearLookup($event)"
          >
            <AppIcon name="x" :size="14" />
          </button>

          <Transition name="popover-fade">
            <div
              v-if="explore.suggestionsPopoverVisible.value"
              ref="suggestionsRef"
              class="search-suggestions"
            >
              <div
                v-if="explore.isSearchingSuggestions.value && !explore.suggestionsListVisible.value"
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
                  v-for="(item, idx) in explore.searchSuggestions.value"
                  :id="suggestionOptionId(idx)"
                  :key="item.id"
                  type="button"
                  role="option"
                  tabindex="-1"
                  class="search-suggestion-row"
                  :class="{'is-active': idx === explore.activeSuggestionIndex.value}"
                  :aria-selected="idx === explore.activeSuggestionIndex.value"
                  @mousedown.prevent
                  @click="explore.selectSearchSuggestion(item)"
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
        <button
          type="submit"
          class="btn btn-secondary"
          :aria-busy="explore.isLookingUp.value"
          @keydown="guardBusyKeydown($event)"
        >
          {{ explore.isLookingUp.value ? t('explore.searchingBtn') : t('explore.searchBtn') }}
        </button>
      </form>

      <button
        ref="filterToggleBtnRef"
        type="button"
        class="btn btn-secondary filter-toggle-btn"
        :class="{'is-active': explore.filterDrawerOpen.value || explore.activeFilterCount.value > 0}"
        :aria-expanded="explore.filterDrawerOpen.value"
        :aria-controls="exploreMode === 'lookup' && explore.filterDrawerOpen.value ? 'explore-filter-drawer' : undefined"
        @click="explore.toggleFilterDrawer"
      >
        <AppIcon name="sliders" :size="15" />
        <span>{{ t('explore.filterBtn') }}</span>
        <span v-if="explore.activeFilterCount.value > 0" class="filter-count-dot tabular-nums">
          {{ explore.activeFilterCount.value }}
        </span>
      </button>
    </div>

    <div class="cefr-rail explore-cefr-rail" role="group" :aria-label="t('explore.cefrAria')">
      <button
        ref="cefrAllBtnRef"
        type="button"
        class="cefr-pill"
        :class="{'is-active': explore.filters.cefr === ''}"
        :aria-pressed="explore.filters.cefr === ''"
        @keydown="guardBusyKeydown($event)"
        @click="onSelectQuickCefr('')"
      >
        {{ t('explore.cefrAll') }}
      </button>
      <button
        v-for="lvl in CEFR_LEVELS"
        :key="lvl"
        type="button"
        class="cefr-pill"
        :class="{'is-active': explore.filters.cefr === lvl}"
        :data-cefr="lvl"
        :aria-pressed="explore.filters.cefr === lvl"
        @keydown="guardBusyKeydown($event)"
        @click="onToggleQuickCefr(lvl)"
      >
        <span class="cefr-dot" aria-hidden="true" />
        <span>{{ lvl }}</span>
      </button>
    </div>

    <Transition name="drawer-slide">
      <div
        v-if="exploreMode === 'lookup' && explore.filterDrawerOpen.value"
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
              ref="filterCefrRef"
              v-model="cefrFilter"
              class="control-select"
              @change="explore.applyRandomFilters"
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
              v-model="posFilter"
              class="control-select"
              @change="explore.applyRandomFilters"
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
              v-model="tagFilter"
              class="control-select"
              @change="explore.applyRandomFilters"
            >
              <option value="">{{ t('explore.tagAll') }}</option>
              <option
                v-for="tagItem in availableTags"
                :key="tagItem.name"
                :value="tagItem.name"
              >
                {{ tagLabel(tagItem.name) }} ({{ tagItem.count }})
              </option>
            </select>
          </label>

          <label class="filter-field">
            <span class="filter-field-label">{{ t('explore.ipaLabel') }}</span>
            <select
              id="filter-ipa"
              v-model="ipaVariantFilter"
              class="control-select"
              @change="explore.applyRandomFilters"
            >
              <option value="both">{{ t('explore.ipaBoth') }}</option>
              <option value="us">{{ t('explore.ipaUs') }}</option>
              <option value="uk">{{ t('explore.ipaUk') }}</option>
            </select>
          </label>
        </div>

        <div v-if="explore.activeFilterCount.value > 0" class="filter-drawer-footer">
          <button
            ref="resetFilterBtnRef"
            type="button"
            class="btn-link filter-reset-btn"
            @click="onResetAllFilters('drawer', $event)"
          >
            <AppIcon name="rotate-ccw" :size="13" />
            <span>{{ t('explore.resetFilters') }}</span>
          </button>
        </div>
      </div>
    </Transition>

    <div
      v-if="explore.activeFilterChips.value.length > 0"
      ref="activeFiltersBarRef"
      class="active-filters-bar"
    >
      <button
        v-for="(chip, idx) in explore.activeFilterChips.value"
        :key="chip.key"
        type="button"
        class="filter-chip"
        :aria-label="t('explore.removeFilterAria', {label: filterChipLabel(chip)})"
        @click="onRemoveFilterChip(chip.key, idx, $event)"
      >
        <span>{{ filterChipLabel(chip) }}</span>
        <AppIcon name="x" :size="12" />
      </button>
    </div>

    <div
      v-if="explore.lookupNotFoundText.value"
      class="notice-banner notice-banner-inline"
      role="status"
    >
      <span>{{ explore.lookupNotFoundText.value }}</span>
      <button type="button" class="btn-link" @click="onClearLookup($event)">
        {{ t('explore.clearLookupBtn') }}
      </button>
    </div>

    <div
      v-else-if="explore.exploreAlertText.value"
      class="alert-banner"
      role="alert"
    >
      <AppIcon name="alert" :size="15" />
      <span>{{ explore.exploreAlertText.value }}</span>
    </div>

    <div class="editorial-spread" :class="{'is-primary-empty': !hasPrimaryCard}">
      <div class="spread-primary">
        <!-- Mode B: True Two-Sided 3D Physical Flashcard Deck -->
        <template v-if="exploreMode === 'flashcard' && explore.displayedRandomWord.value">
          <div class="flashcard-deck-wrap">
            <span class="flashcard-stack-back layer-2" aria-hidden="true" />
            <span class="flashcard-stack-back layer-1" aria-hidden="true" />
            <Transition :name="explore.randomTransitionName.value" mode="out-in">
              <div
                :key="`fc-${explore.displayedRandomWord.value.id}-${explore.displayedRandomWord.value.word}`"
                class="flashcard-3d-scene"
              >
                <!-- Article avoids invalid buttons nested in role="button" and preserves face semantics for AT. -->
                <article
                  class="flashcard-3d-body"
                  :class="{'is-flipped': isFlashcardFlipped}"
                  :aria-label="explore.displayedRandomWord.value.word"
                  @click="toggleFlashcardFlip"
                >
                  <!-- Front Face: Headword + CEFR + Acoustic IPA -->
                  <div
                    ref="flashcardFrontRef"
                    class="flashcard-face flashcard-face-front"
                    :inert="isFlashcardFlipped || undefined"
                    :aria-hidden="isFlashcardFlipped ? 'true' : undefined"
                  >
                    <span
                      v-if="explore.displayedRandomWord.value.cefr"
                      class="meta-badge meta-badge-cefr"
                      :data-cefr="explore.displayedRandomWord.value.cefr"
                    >
                      CEFR {{ explore.displayedRandomWord.value.cefr }}
                    </span>
                    <h2 class="flashcard-headword">{{ explore.displayedRandomWord.value.word }}</h2>
                    <div
                      v-if="explore.displayedRandomWord.value.ipa?.uk || explore.displayedRandomWord.value.ipa?.us"
                      class="ipa-row"
                    >
                      <button
                        v-if="explore.displayedRandomWord.value.ipa?.uk"
                        type="button"
                        class="ipa-btn"
                        :class="{'is-speaking': speakingAccent === 'en-GB'}"
                        :aria-label="t('word.pronounceUkAria', {word: explore.displayedRandomWord.value.word})"
                        @click.stop="speakWord(explore.displayedRandomWord.value.word, 'en-GB')"
                      >
                        <span class="ipa-region">UK</span>
                        <span class="ipa-phonetic">{{ explore.displayedRandomWord.value.ipa.uk }}</span>
                        <span class="wave-bars" aria-hidden="true"><i /><i /><i /><i /></span>
                      </button>
                      <button
                        v-if="explore.displayedRandomWord.value.ipa?.us"
                        type="button"
                        class="ipa-btn"
                        :class="{'is-speaking': speakingAccent === 'en-US'}"
                        :aria-label="t('word.pronounceUsAria', {word: explore.displayedRandomWord.value.word})"
                        @click.stop="speakWord(explore.displayedRandomWord.value.word, 'en-US')"
                      >
                        <span class="ipa-region">US</span>
                        <span class="ipa-phonetic">{{ explore.displayedRandomWord.value.ipa.us }}</span>
                        <span class="wave-bars" aria-hidden="true"><i /><i /><i /><i /></span>
                      </button>
                    </div>
                    <button
                      ref="flashcardFrontFlipBtnRef"
                      type="button"
                      class="flashcard-hint-pill"
                      @click.stop="toggleFlashcardFlip"
                    >
                      {{ t('explore.flipHint') }}
                    </button>
                  </div>

                  <!-- Back Face: Bilingual Senses + Example + Queue Bookmark -->
                  <div
                    ref="flashcardBackRef"
                    class="flashcard-face flashcard-face-back"
                    :inert="!isFlashcardFlipped || undefined"
                    :aria-hidden="!isFlashcardFlipped ? 'true' : undefined"
                  >
                    <div class="word-header-top">
                      <h3 class="headword">{{ explore.displayedRandomWord.value.word }}</h3>
                      <span class="flashcard-queue-action" @click.stop>
                        <QueueToggleButton
                          :word="explore.displayedRandomWord.value"
                          :dataset-version="datasetVersion"
                        />
                      </span>
                    </div>
                    <ol v-if="explore.displayedRandomWord.value.senses?.length" class="sense-list">
                      <li
                        v-for="(sense, idx) in explore.displayedRandomWord.value.senses.slice(0, 3)"
                        :key="idx"
                        class="sense-item"
                      >
                        <span class="sense-pos">{{ sense.pos }}</span>
                        <div class="sense-body">
                          <p v-if="sense.zh" class="sense-zh">{{ sense.zh }}</p>
                          <p v-if="sense.en" class="sense-en">{{ sense.en }}</p>
                        </div>
                      </li>
                    </ol>
                    <p
                      v-if="explore.displayedRandomWord.value.examples?.[0]"
                      class="example-en"
                    >
                      {{ explore.displayedRandomWord.value.examples[0].en }}
                    </p>
                    <button
                      ref="flashcardBackFlipBtnRef"
                      type="button"
                      class="flashcard-hint-pill"
                      @click.stop="toggleFlashcardFlip"
                    >
                      {{ t('explore.flipBackHint') }}
                    </button>
                  </div>
                </article>
              </div>
            </Transition>
          </div>
        </template>

        <!-- Mode A: Lookup & Full WordCard View -->
        <Transition v-else :name="explore.randomTransitionName.value" mode="out-in">
          <div
            v-if="explore.displayedRandomWord.value"
            :key="`${explore.displayedRandomWord.value.id}-${explore.displayedRandomWord.value.word}`"
          >
            <WordCard
              :word="explore.displayedRandomWord.value"
              :dataset-version="datasetVersion"
              :show-quiz-cta="true"
              @quiz="emit('start-quiz')"
            />
          </div>
          <WordCardSkeleton
            v-else-if="explore.prefetch.isLoading.value || explore.isLookingUp.value"
            key="random-skeleton"
            :label="t('explore.loadingAria')"
          />
          <div
            v-else-if="explore.prefetch.errorMessage.value"
            key="random-error"
            class="empty-state-card"
            role="alert"
          >
            <span class="empty-state-medallion" aria-hidden="true">
              <AppIcon name="alert" :size="20" class="empty-state-icon" />
            </span>
            <p class="empty-state-text">{{ explore.prefetch.errorMessage.value }}</p>
            <button
              ref="wordsRetryBtnRef"
              type="button"
              class="btn btn-primary"
              @keydown="guardBusyKeydown($event, explore.prefetch.isLoading.value)"
              @click="onRetryWords($event)"
            >
              {{ t('today.retry') }}
            </button>
          </div>
          <div
            v-else-if="explore.prefetch.isEmpty.value"
            key="random-empty"
            class="empty-state-card"
            role="status"
          >
            <span class="empty-state-medallion" aria-hidden="true">
              <AppIcon name="search" :size="20" class="empty-state-icon" />
            </span>
            <p class="empty-state-text">{{ t('explore.emptyFilter') }}</p>
            <button
              v-if="explore.activeFilterCount.value > 0"
              ref="emptyResetBtnRef"
              type="button"
              class="btn btn-primary"
              @click="onResetAllFilters('empty', $event)"
            >
              {{ t('explore.resetFilters') }}
            </button>
          </div>
        </Transition>

        <div class="explore-action-bar deck-bar">
          <button
            ref="prevDeckBtnRef"
            type="button"
            class="btn btn-secondary deck-btn"
            :disabled="!explore.canGoBackRandom.value"
            :title="t('explore.prevWordTitle')"
            @click="onPrevRandomWord"
          >
            <AppIcon name="arrow-left" :size="15" />
            <span>{{ t('explore.prevWord') }}</span>
            <kbd class="deck-kbd" aria-hidden="true">←</kbd>
          </button>
          <button
            ref="nextDeckBtnRef"
            type="button"
            class="btn btn-primary deck-btn deck-next-btn"
            :disabled="explore.prefetch.isEmpty.value"
            :aria-disabled="explore.prefetch.isLoading.value ? 'true' : undefined"
            :aria-busy="explore.prefetch.isLoading.value ? 'true' : undefined"
            :title="t('explore.nextWordTitle')"
            @keydown="guardBusyKeydown($event, explore.prefetch.isLoading.value)"
            @click="onNextRandomWord"
          >
            <span>{{ t('explore.nextWord') }}</span>
            <kbd class="deck-kbd deck-kbd-inverse" aria-hidden="true">→</kbd>
            <span class="cta-icon-arrow" aria-hidden="true">
              <AppIcon name="arrow-right" :size="15" />
            </span>
          </button>
        </div>
      </div>

      <aside class="spread-companion">
        <Transition name="quote-fade" mode="out-in">
          <QuoteBox
            v-if="explore.randomQuote.value"
            :key="explore.randomQuote.value.en"
            :quote="explore.randomQuote.value"
          >
            <template #actions>
              <button
                ref="refreshQuoteBtnRef"
                type="button"
                class="btn btn-ghost btn-sm quote-refresh-btn"
                :aria-disabled="explore.isLoadingQuote.value ? 'true' : undefined"
                :aria-busy="explore.isLoadingQuote.value ? 'true' : undefined"
                @keydown="guardBusyKeydown($event, explore.isLoadingQuote.value)"
                @click="onRefreshQuote"
              >
                <AppIcon
                  name="refresh"
                  :size="14"
                  :class="{'icon-spin': explore.isLoadingQuote.value}"
                />
                <span>{{ t('explore.refreshQuote') }}</span>
              </button>
            </template>
          </QuoteBox>
          <div
            v-else-if="explore.quoteLoadFailed.value"
            key="quote-retry"
            class="editorial-quote bookplate quote-empty-card"
            role="status"
          >
            <div class="bookplate-frame">
              <p class="quote-empty-text">{{ t('explore.quoteLoadFailed') }}</p>
              <button
                ref="quoteRetryBtnRef"
                type="button"
                class="btn btn-ghost btn-sm quote-refresh-btn"
                :aria-disabled="explore.isLoadingQuote.value ? 'true' : undefined"
                :aria-busy="explore.isLoadingQuote.value ? 'true' : undefined"
                @keydown="guardBusyKeydown($event, explore.isLoadingQuote.value)"
                @click="onRetryQuote"
              >
                <AppIcon
                  name="refresh"
                  :size="14"
                  :class="{'icon-spin': explore.isLoadingQuote.value}"
                />
                <span>{{ t('today.retry') }}</span>
              </button>
            </div>
          </div>
        </Transition>
      </aside>
    </div>
  </section>
</template>

<script setup lang="ts">
import {computed, nextTick, onMounted, onUnmounted, ref, watch} from 'vue';
import {examTagCodeSuffix, examTagLabel} from '../composables/exam_tags';
import {CEFR_LEVELS, type ExploreDeckController, type FilterKey} from '../composables/explore_deck';
import {
  guardBusyKeydown,
  injectPageHeadingRef,
  usePendingFocusRestore,
  type PendingFocusToken,
} from '../composables/focus_restore';
import {useI18n} from '../composables/i18n';
import {pulseVerbIcon, syncGliderTrack} from '../composables/motion';
import {useSpeech} from '../composables/speech';
import type {LexicalWord, RandomFilterOptions, TagStat} from '../types';
import AppIcon from './AppIcon.vue';
import QueueToggleButton from './QueueToggleButton.vue';
import QuoteBox from './QuoteBox.vue';
import WordCard from './WordCard.vue';
import WordCardSkeleton from './WordCardSkeleton.vue';

const props = withDefaults(
  defineProps<{
    explore: ExploreDeckController;
    availableTags: readonly TagStat[];
    datasetVersion?: number | null;
  }>(),
  {
    datasetVersion: null,
  },
);

const emit = defineEmits<{
  'start-quiz': [];
}>();

const i18n = useI18n();
const {t} = i18n;
const {
  speaking: isSpeakingWord,
  speakingAccent,
  speak: speakWord,
  cancel: cancelSpeech,
} = useSpeech();

const exploreMode = ref<'lookup' | 'flashcard'>('lookup');
const isFlashcardFlipped = ref<boolean>(false);
const modeTabPointerFocused = ref<boolean>(false);
let awaitingModeTabPointerClick = false;

const hasPrimaryCard = computed<boolean>(() =>
  Boolean(
    props.explore.displayedRandomWord.value ||
      props.explore.prefetch.isLoading.value ||
      props.explore.isLookingUp.value ||
      props.explore.prefetch.errorMessage.value ||
      props.explore.prefetch.isEmpty.value,
  ),
);

const modeTrackRef = ref<HTMLElement | null>(null);
const modeGliderRef = ref<HTMLElement | null>(null);
const lookupModeBtnRef = ref<HTMLButtonElement | null>(null);
const flashModeBtnRef = ref<HTMLButtonElement | null>(null);
const filterToggleBtnRef = ref<HTMLButtonElement | null>(null);
const cefrAllBtnRef = ref<HTMLButtonElement | null>(null);
const filterCefrRef = ref<HTMLSelectElement | null>(null);
const activeFiltersBarRef = ref<HTMLElement | null>(null);
const prevDeckBtnRef = ref<HTMLButtonElement | null>(null);
const nextDeckBtnRef = ref<HTMLButtonElement | null>(null);
const wordsRetryBtnRef = ref<HTMLButtonElement | null>(null);
const emptyResetBtnRef = ref<HTMLButtonElement | null>(null);
const refreshQuoteBtnRef = ref<HTMLButtonElement | null>(null);
const quoteRetryBtnRef = ref<HTMLButtonElement | null>(null);
const resetFilterBtnRef = ref<HTMLButtonElement | null>(null);
const flashcardFrontRef = ref<HTMLElement | null>(null);
const flashcardBackRef = ref<HTMLElement | null>(null);
const flashcardFrontFlipBtnRef = ref<HTMLButtonElement | null>(null);
const flashcardBackFlipBtnRef = ref<HTMLButtonElement | null>(null);
const pageHeadingRef = injectPageHeadingRef();
const flashcardFocus = usePendingFocusRestore();
const quoteFocus = usePendingFocusRestore();
let pendingQuoteMount: PendingFocusToken | null = null;
const wordsRetryFocus = usePendingFocusRestore();
let pendingWordsRetryMount: PendingFocusToken | null = null;
const nextEmptyFocus = usePendingFocusRestore();
let pendingNextEmptyMount: PendingFocusToken | null = null;
const clearLookupFocus = usePendingFocusRestore();

function isFocusInsideFlashcard(): boolean {
  const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
  return Boolean(
    activeEl &&
      (flashcardFrontRef.value?.contains(activeEl) || flashcardBackRef.value?.contains(activeEl)),
  );
}

function syncExploreModeGlider(animate = true): void {
  const activeBtn =
    exploreMode.value === 'lookup' ? lookupModeBtnRef.value : flashModeBtnRef.value;
  syncGliderTrack(modeTrackRef.value, modeGliderRef.value, activeBtn, 'x', {animate});
}

function setExploreMode(nextMode: 'lookup' | 'flashcard'): void {
  if (exploreMode.value === nextMode) {
    return;
  }
  exploreMode.value = nextMode;
  isFlashcardFlipped.value = false;
  flashcardFocus.cancel();
  void nextTick(() => syncExploreModeGlider(true));
}

function onModeTabsPointerDown(event: Event): void {
  if (!(event.target instanceof Element) || !event.target.closest('[role="tab"]')) {
    return;
  }
  modeTabPointerFocused.value = true;
  awaitingModeTabPointerClick = true;
}

function onModeTabsFocusIn(): void {
  if (!awaitingModeTabPointerClick) {
    modeTabPointerFocused.value = false;
  }
}

function onModeTabsFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget as Node | null;
  if (!next || !modeTrackRef.value?.contains(next)) {
    modeTabPointerFocused.value = false;
    awaitingModeTabPointerClick = false;
  }
}

function onModeTabClick(nextMode: 'lookup' | 'flashcard', event: MouseEvent): void {
  const fromPointer = awaitingModeTabPointerClick || event.detail > 0;
  awaitingModeTabPointerClick = false;
  modeTabPointerFocused.value = fromPointer;
  setExploreMode(nextMode);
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
  if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
    modeTabPointerFocused.value = false;
    awaitingModeTabPointerClick = false;
    return;
  }
  if (modeTabPointerFocused.value) {
    // Let global ArrowLeft/ArrowRight turn the word when focus came from a pointer click.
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
  const nextMode: 'lookup' | 'flashcard' =
    event.key === 'Home'
      ? 'lookup'
      : event.key === 'End'
        ? 'flashcard'
        : exploreMode.value === 'lookup'
          ? 'flashcard'
          : 'lookup';
  setExploreMode(nextMode);
  (nextMode === 'lookup' ? lookupModeBtnRef.value : flashModeBtnRef.value)?.focus();
}

function toggleFlashcardFlip(): void {
  const turningAwayFace = isFlashcardFlipped.value
    ? flashcardBackRef.value
    : flashcardFrontRef.value;
  const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
  const focusWasInTurningAwayFace = Boolean(
    activeEl && turningAwayFace && turningAwayFace.contains(activeEl),
  );
  isFlashcardFlipped.value = !isFlashcardFlipped.value;
  if (focusWasInTurningAwayFace) {
    const expectedFlipped = isFlashcardFlipped.value;
    // Wait a tick so inert clears on the newly visible face before moving focus into it.
    void nextTick(() => {
      if (exploreMode.value !== 'flashcard' || isFlashcardFlipped.value !== expectedFlipped) {
        return;
      }
      const nextFlipBtn = expectedFlipped
        ? flashcardBackFlipBtnRef.value
        : flashcardFrontFlipBtnRef.value;
      nextFlipBtn?.focus({preventScroll: true});
    });
  }
}

function onSelectQuickCefr(level: string): void {
  isFlashcardFlipped.value = false;
  props.explore.selectQuickCefr(level);
}

function onToggleQuickCefr(level: string): void {
  if (props.explore.prefetch.isLoading.value && props.explore.filters.cefr === level) {
    return;
  }
  onSelectQuickCefr(props.explore.filters.cefr === level ? '' : level);
}

function onPrevRandomWord(): void {
  isFlashcardFlipped.value = false;
  props.explore.showPreviousRandomWord();
}

function onNextRandomWord(): void {
  if (!props.explore.canGoNextRandom.value) {
    return;
  }
  isFlashcardFlipped.value = false;
  pulseVerbIcon(nextDeckBtnRef.value, 'riffle');
  void props.explore.showNextRandomWord();
}

async function runQuoteAction(trigger: HTMLButtonElement | null): Promise<void> {
  if (props.explore.isLoadingQuote.value) {
    return;
  }
  const prevQuoteEn = props.explore.randomQuote.value?.en ?? null;
  pendingQuoteMount = null;
  const pending = quoteFocus.begin(trigger);
  let handedOffToWatcher = false;
  try {
    pulseVerbIcon(trigger, 'spin-cw');
    await props.explore.loadRandomQuote();
    await nextTick();
    if (!pending.isActive() || props.explore.isLoadingQuote.value) {
      return;
    }
    const nextQuoteEn = props.explore.randomQuote.value?.en ?? null;
    // If the keyed card did not change (failed quote retry, or identical/kept quote),
    // the same button stayed mounted and kept focus throughout loading — simply disarm.
    if (nextQuoteEn === prevQuoteEn) {
      return;
    }
    // Key changed: restore now if the replacement button already mounted; if quote-fade
    // out-in is still leaving the old card, the refreshQuoteBtnRef watcher restores on mount.
    if (refreshQuoteBtnRef.value && refreshQuoteBtnRef.value !== trigger) {
      pending.restore(refreshQuoteBtnRef.value);
    } else if (!refreshQuoteBtnRef.value && nextQuoteEn !== null) {
      pendingQuoteMount = pending;
      handedOffToWatcher = true;
    }
  } finally {
    if (!handedOffToWatcher) {
      pending.cancel();
    }
  }
}

async function onRetryWords(event: MouseEvent): Promise<void> {
  if (props.explore.prefetch.isLoading.value) {
    return;
  }
  const trigger =
    event.currentTarget instanceof HTMLElement ? event.currentTarget : wordsRetryBtnRef.value;
  pendingWordsRetryMount = null;
  const pending = wordsRetryFocus.begin(trigger);
  let handedOffToWatcher = false;
  try {
    await props.explore.applyRandomFilters();
    await nextTick();
    if (!pending.isActive() || props.explore.prefetch.isLoading.value) {
      return;
    }
    if (props.explore.prefetch.errorMessage.value) {
      // Restore immediately if the error card already mounted; if the card-fade out-in
      // transition is still leaving the skeleton, the wordsRetryBtnRef watcher handles mount.
      if (wordsRetryBtnRef.value && wordsRetryBtnRef.value !== trigger) {
        pending.restore(wordsRetryBtnRef.value);
      } else if (!wordsRetryBtnRef.value) {
        pendingWordsRetryMount = pending;
        handedOffToWatcher = true;
      }
      return;
    }
    pending.restore(pageHeadingRef?.value ?? lookupModeBtnRef.value);
  } finally {
    if (!handedOffToWatcher) {
      pending.cancel();
    }
  }
}

function onRefreshQuote(): void {
  void runQuoteAction(refreshQuoteBtnRef.value);
}

function onRetryQuote(): void {
  void runQuoteAction(quoteRetryBtnRef.value);
}

function onClearLookup(event?: MouseEvent): void {
  const trigger = event?.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  clearLookupFocus.arm(trigger);
  props.explore.clearLookup();
  void nextTick(() => {
    const target =
      exploreMode.value === 'lookup'
        ? lookupInputRef.value
        : (cefrAllBtnRef.value ?? flashModeBtnRef.value);
    clearLookupFocus.restore(target);
  });
}

function onRemoveFilterChip(key: FilterKey, index: number, event: MouseEvent): void {
  const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
  const hadFocus = Boolean(event.currentTarget && activeEl === event.currentTarget);
  props.explore.removeFilter(key);
  if (!hadFocus) {
    return;
  }
  void nextTick(() => {
    const remaining = activeFiltersBarRef.value?.querySelectorAll<HTMLButtonElement>('.filter-chip');
    if (remaining && remaining.length > 0) {
      remaining[Math.min(index, remaining.length - 1)]?.focus({preventScroll: true});
      return;
    }
    const fallback =
      (exploreMode.value === 'lookup' ? filterToggleBtnRef.value : null) ?? cefrAllBtnRef.value;
    fallback?.focus({preventScroll: true});
  });
}

function onResetAllFilters(source: 'drawer' | 'empty' = 'drawer', event?: MouseEvent): void {
  const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
  const triggerEl =
    event?.currentTarget instanceof HTMLElement ? event.currentTarget : resetFilterBtnRef.value;
  const hadFocus = Boolean(triggerEl && activeEl === triggerEl);
  isFlashcardFlipped.value = false;
  pulseVerbIcon(resetFilterBtnRef.value, 'spin-ccw');
  props.explore.resetAllFilters();
  if (!hadFocus) {
    return;
  }
  void nextTick(() => {
    const fallback =
      (source === 'drawer' ? filterCefrRef.value : null) ??
      (exploreMode.value === 'lookup' && props.explore.filterDrawerOpen.value
        ? filterCefrRef.value
        : null) ??
      cefrAllBtnRef.value ??
      filterToggleBtnRef.value;
    fallback?.focus({preventScroll: true});
  });
}

const codeSuffix = computed(() => examTagCodeSuffix(props.availableTags.map(({name}) => name)));

function tagLabel(tag: string): string {
  return (examTagLabel(tag) ?? tag.toUpperCase()) + codeSuffix.value(tag);
}

function filterChipLabel(chip: {key: string; label: string}): string {
  return chip.key === 'tag' ? tagLabel(chip.label) : chip.label;
}

const lookupInputRef = ref<HTMLInputElement | null>(null);
const searchBoxRef = ref<HTMLElement | null>(null);
const suggestionsRef = ref<HTMLElement | null>(null);
let isLookupComposing = false;

const lookupQuery = computed<string>({
  get: () => props.explore.lookupQuery.value,
  set: (value: string) => {
    props.explore.setLookupQuery(value);
  },
});

const cefrFilter = computed<string>({
  get: () => props.explore.filters.cefr,
  set: (value: string) => {
    props.explore.setFilter('cefr', value);
  },
});

const posFilter = computed<string>({
  get: () => props.explore.filters.pos,
  set: (value: string) => {
    props.explore.setFilter('pos', value);
  },
});

const tagFilter = computed<string>({
  get: () => props.explore.filters.tag,
  set: (value: string) => {
    props.explore.setFilter('tag', value);
  },
});

const ipaVariantFilter = computed<RandomFilterOptions['ipaVariant']>({
  get: () => props.explore.filters.ipaVariant,
  set: (value: RandomFilterOptions['ipaVariant']) => {
    props.explore.setFilter('ipaVariant', value);
  },
});

const activeSuggestionId = computed<string | undefined>(() =>
  props.explore.suggestionsListVisible.value && props.explore.activeSuggestionIndex.value >= 0
    ? suggestionOptionId(props.explore.activeSuggestionIndex.value)
    : undefined,
);

function suggestionOptionId(idx: number): string {
  return `explore-suggestion-${idx}`;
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

function moveActiveSuggestion(nextIndex: number): void {
  props.explore.setActiveSuggestionIndex(nextIndex);
  void nextTick(() => {
    const el = document.getElementById(suggestionOptionId(nextIndex));
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({block: 'nearest'});
    }
  });
}

function onSearchSubmit(): void {
  if (isLookupComposing) {
    return;
  }
  void props.explore.lookupExactWord();
}

function onSearchFocusOut(event: FocusEvent): void {
  isLookupComposing = false;
  const next = event.relatedTarget as Node | null;
  // Keep open when focus moves into a suggestion row (touch/pointer); close (and cancel debounce) otherwise.
  if (next && next !== lookupInputRef.value && !suggestionsRef.value?.contains(next)) {
    props.explore.closeSuggestions();
  }
}

function onLookupKeydown(event: KeyboardEvent): void {
  if (
    event.defaultPrevented ||
    isLookupComposing ||
    event.isComposing ||
    event.key === 'Process' ||
    event.keyCode === 229
  ) {
    return;
  }
  if (event.key === 'Enter' && event.repeat) {
    event.preventDefault();
    return;
  }
  if (event.key === 'Escape') {
    if (props.explore.suggestionsPopoverVisible.value) {
      event.preventDefault();
    }
    props.explore.closeSuggestions();
    return;
  }
  if (!props.explore.suggestionsListVisible.value) {
    return;
  }
  if (event.altKey || event.ctrlKey || event.metaKey) {
    return;
  }
  const total = props.explore.searchSuggestions.value.length;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    moveActiveSuggestion((props.explore.activeSuggestionIndex.value + 1) % total);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    const current = props.explore.activeSuggestionIndex.value;
    moveActiveSuggestion(current <= 0 ? total - 1 : current - 1);
  } else if (event.key === 'Enter' && props.explore.activeSuggestionIndex.value >= 0) {
    const picked = props.explore.searchSuggestions.value[props.explore.activeSuggestionIndex.value];
    if (picked) {
      event.preventDefault();
      props.explore.selectSearchSuggestion(picked);
    }
  }
}

function focusSearchInput(): void {
  const focusIfVisible = (): void => {
    const input = lookupInputRef.value;
    if (!input || !input.isConnected || input.closest('[inert]')) {
      return;
    }
    input.focus();
    input.select();
  };
  if (exploreMode.value !== 'lookup') {
    exploreMode.value = 'lookup';
    void nextTick(() => {
      syncExploreModeGlider(false);
      focusIfVisible();
    });
    return;
  }
  focusIfVisible();
}

watch(
  lookupInputRef,
  (el) => {
    if (el && props.explore.consumeSearchFocus()) {
      focusSearchInput();
    }
  },
  {flush: 'post'},
);

watch(
  () => props.explore.lookupQuery.value,
  (q) => {
    if (q && exploreMode.value !== 'lookup') {
      exploreMode.value = 'lookup';
      isFlashcardFlipped.value = false;
      void nextTick(() => syncExploreModeGlider(false));
    }
  },
);

watch(
  [
    () => props.explore.displayedRandomWord.value?.id,
    () => props.explore.displayedRandomWord.value?.word,
  ],
  () => {
    if (isSpeakingWord.value) {
      cancelSpeech();
    }
    if (exploreMode.value === 'flashcard') {
      const activeEl =
        typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      if (activeEl && isFocusInsideFlashcard()) {
        flashcardFocus.arm(activeEl);
      } else if (activeEl && activeEl !== document.body) {
        flashcardFocus.cancel();
      }
    } else {
      flashcardFocus.cancel();
    }
    isFlashcardFlipped.value = false;
  },
);

watch(
  [
    flashcardFrontFlipBtnRef,
    wordsRetryBtnRef,
    emptyResetBtnRef,
    () => props.explore.displayedRandomWord.value,
    () => props.explore.prefetch.isLoading.value,
    () => props.explore.isLookingUp.value,
    () => props.explore.prefetch.errorMessage.value,
    () => props.explore.prefetch.isEmpty.value,
  ],
  () => {
    if (!flashcardFocus.isArmed()) {
      return;
    }
    if (exploreMode.value !== 'flashcard') {
      flashcardFocus.cancel();
      return;
    }
    if (props.explore.prefetch.isLoading.value || props.explore.isLookingUp.value) {
      return;
    }
    if (props.explore.displayedRandomWord.value) {
      if (flashcardFrontFlipBtnRef.value) {
        // Move focus once the new keyed card mounts (including after an out-in transition).
        flashcardFocus.restore(flashcardFrontFlipBtnRef.value);
      }
      return;
    }
    if (props.explore.prefetch.errorMessage.value) {
      if (wordsRetryBtnRef.value) {
        flashcardFocus.restore(wordsRetryBtnRef.value);
      }
      return;
    }
    if (props.explore.prefetch.isEmpty.value) {
      if (props.explore.activeFilterCount.value > 0) {
        if (emptyResetBtnRef.value) {
          flashcardFocus.restore(emptyResetBtnRef.value);
        }
        return;
      }
      flashcardFocus.restore(
        pageHeadingRef?.value ?? cefrAllBtnRef.value ?? flashModeBtnRef.value,
      );
      return;
    }
    flashcardFocus.restore(pageHeadingRef?.value ?? cefrAllBtnRef.value ?? flashModeBtnRef.value);
  },
  {flush: 'post'},
);

watch(
  [
    wordsRetryBtnRef,
    () => props.explore.prefetch.isLoading.value,
    () => props.explore.prefetch.errorMessage.value,
  ],
  ([el, loading, errorMsg]) => {
    if (!pendingWordsRetryMount) {
      return;
    }
    if (loading || !errorMsg) {
      pendingWordsRetryMount.cancel();
      pendingWordsRetryMount = null;
      return;
    }
    if (el) {
      pendingWordsRetryMount.restore(el);
      pendingWordsRetryMount = null;
    }
  },
  {flush: 'post'},
);

watch(
  [refreshQuoteBtnRef, () => props.explore.isLoadingQuote.value],
  ([el, loading]) => {
    if (!pendingQuoteMount) {
      return;
    }
    if (loading) {
      pendingQuoteMount.cancel();
      pendingQuoteMount = null;
      return;
    }
    if (el) {
      pendingQuoteMount.restore(el);
      pendingQuoteMount = null;
    }
  },
  {flush: 'post'},
);

watch(
  () => props.explore.canGoBackRandom.value,
  (canGoBack) => {
    if (canGoBack) {
      return;
    }
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    if (prevDeckBtnRef.value && activeEl === prevDeckBtnRef.value) {
      void nextTick(() => {
        if (nextDeckBtnRef.value && !nextDeckBtnRef.value.disabled) {
          nextDeckBtnRef.value.focus({preventScroll: true});
        }
      });
    }
  },
);

watch(
  () => props.explore.prefetch.isEmpty.value,
  (isEmpty) => {
    if (!isEmpty) {
      pendingNextEmptyMount?.cancel();
      pendingNextEmptyMount = null;
      nextEmptyFocus.cancel();
      return;
    }
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    if (nextDeckBtnRef.value && activeEl === nextDeckBtnRef.value) {
      const pending = nextEmptyFocus.begin(nextDeckBtnRef.value);
      pendingNextEmptyMount = pending;
      void nextTick(() => {
        if (!pending.isActive() || !props.explore.prefetch.isEmpty.value) {
          pending.cancel();
          if (pendingNextEmptyMount === pending) {
            pendingNextEmptyMount = null;
          }
          return;
        }
        if (props.explore.activeFilterCount.value > 0) {
          if (emptyResetBtnRef.value) {
            pending.restore(emptyResetBtnRef.value);
            if (pendingNextEmptyMount === pending) {
              pendingNextEmptyMount = null;
            }
          }
          return;
        }
        pending.restore(
          pageHeadingRef?.value ?? cefrAllBtnRef.value ?? lookupModeBtnRef.value,
        );
        if (pendingNextEmptyMount === pending) {
          pendingNextEmptyMount = null;
        }
      });
    }
  },
);

watch(
  [emptyResetBtnRef, () => props.explore.prefetch.isEmpty.value],
  ([el, isEmpty]) => {
    if (!pendingNextEmptyMount) {
      return;
    }
    if (!isEmpty) {
      pendingNextEmptyMount.cancel();
      pendingNextEmptyMount = null;
      return;
    }
    if (el) {
      pendingNextEmptyMount.restore(el);
      pendingNextEmptyMount = null;
    }
  },
  {flush: 'post'},
);

watch(exploreMode, (mode) => {
  if (isSpeakingWord.value) {
    cancelSpeech();
  }
  if (mode !== 'flashcard') {
    flashcardFocus.cancel();
  }
});

watch(
  () => i18n.locale.value,
  () => {
    void nextTick(() => syncExploreModeGlider(false));
  },
);

function handleOutsidePointerDown(event: PointerEvent): void {
  const target = event.target as Node | null;
  if (searchBoxRef.value && target && !searchBoxRef.value.contains(target)) {
    props.explore.closeSuggestions();
  }
}

onMounted(() => {
  document.addEventListener('pointerdown', handleOutsidePointerDown);
  void nextTick(() => syncExploreModeGlider(false));
});

onUnmounted(() => {
  document.removeEventListener('pointerdown', handleOutsidePointerDown);
});

defineExpose({focusSearchInput});
</script>
