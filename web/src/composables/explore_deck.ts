/**
 * @fileoverview Persistent Explore state: prefetched random words, filter
 * drawer, exact dictionary lookup, debounced fuzzy suggestions, and quote
 * companion preserved across tab switches.
 */

import {
  computed,
  onScopeDispose,
  reactive,
  ref,
  type ComputedRef,
  type Ref,
} from 'vue';
import type {
  ApiEnvelope,
  BilingualQuote,
  LexicalWord,
  RandomFilterOptions,
} from '../types';
import {useI18n} from './i18n';
import {useWordPrefetchQueue} from './prefetch_queue';
import {
  keyedMessage,
  rawMessage,
  renderUiMessage,
  type UiMessage,
} from './ui_message';

export type FilterKey = 'cefr' | 'pos' | 'tag' | 'ipaVariant';

export const CEFR_LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] as const;

const JSON_HEADERS = {Accept: 'application/json'} as const;
const SUGGESTION_DEBOUNCE_MS = 180;
const MIN_SUGGESTION_LETTERS = 3;
const MAX_SUGGESTION_CODE_POINTS = 64;

function isLexicalWord(value: unknown): value is LexicalWord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return typeof candidate.word === 'string' && candidate.word.trim().length > 0;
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

function isEligibleSuggestionQuery(query: string): boolean {
  const trimmed = query.trim();
  return (
    countAsciiLetters(trimmed) >= MIN_SUGGESTION_LETTERS &&
    Array.from(trimmed).length <= MAX_SUGGESTION_CODE_POINTS
  );
}

export interface UseExploreDeckOptions {
  initialWord?: string;
  syncWordQueryParam?: (word: string | null, mode?: 'push' | 'replace') => void;
}

export interface ExploreDeckController {
  filters: RandomFilterOptions;
  filterDrawerOpen: Ref<boolean>;
  prefetch: ReturnType<typeof useWordPrefetchQueue>;
  lookupQuery: Ref<string>;
  lookupNotFoundText: ComputedRef<string>;
  isLookingUp: Ref<boolean>;
  searchSuggestions: Ref<LexicalWord[]>;
  suggestionsOpen: Ref<boolean>;
  isSearchingSuggestions: Ref<boolean>;
  activeSuggestionIndex: Ref<number>;
  randomTransitionName: Ref<'card-fade' | 'word-next' | 'word-prev'>;
  randomQuote: Ref<BilingualQuote | null>;
  isLoadingQuote: Ref<boolean>;
  quoteLoadFailed: Ref<boolean>;
  activeFilterChips: ComputedRef<Array<{key: FilterKey; label: string}>>;
  activeFilterCount: ComputedRef<number>;
  displayedRandomWord: ComputedRef<LexicalWord | null>;
  canGoBackRandom: ComputedRef<boolean>;
  canGoNextRandom: ComputedRef<boolean>;
  exploreAlertText: ComputedRef<string>;
  suggestionsListVisible: ComputedRef<boolean>;
  suggestionsPopoverVisible: ComputedRef<boolean>;
  getUrlWordParam: () => string | null;
  ensureLoaded: (options?: {skipWords?: boolean; word?: string}) => void;
  handlePopState: (
    targetWord: string,
    activateExplore: (skipExploreWords: boolean) => void,
  ) => void;
  onLeaveView: () => void;
  requestSearchFocus: () => void;
  consumeSearchFocus: () => boolean;
  applyRandomFilters: () => Promise<void>;
  setLookupQuery: (query: string) => void;
  toggleFilterDrawer: () => void;
  setActiveSuggestionIndex: (index: number) => void;
  setFilter: <K extends FilterKey>(key: K, value: RandomFilterOptions[K]) => void;
  selectQuickCefr: (level: string) => void;
  removeFilter: (key: FilterKey) => void;
  resetAllFilters: () => void;
  showPreviousRandomWord: () => void;
  showNextRandomWord: () => Promise<void>;
  closeSuggestions: () => void;
  onLookupInput: () => void;
  onLookupFocus: () => void;
  selectSearchSuggestion: (item: LexicalWord) => void;
  clearLookup: () => void;
  lookupExactWord: () => Promise<void>;
  loadRandomQuote: () => Promise<void>;
  openFromStatsWord: (word: string, activateExplore: (targetWord: string) => void) => void;
  openFromStatsFilter: (
    filter: {cefr?: string; tag?: string},
    activateExplore: () => void,
  ) => void;
}

/**
 * Creates persistent Explore state owned by the app shell so active filters,
 * word history, lookup state, and quotes survive tab switches while
 * `ExploreView` mounts and unmounts cleanly.
 */
export function useExploreDeck(options: UseExploreDeckOptions = {}): ExploreDeckController {
  const {t} = useI18n();
  const initialWord = options.initialWord?.trim() ?? '';
  const syncWordQueryParam = options.syncWordQueryParam;

  const filters = reactive<RandomFilterOptions>({
    cefr: '',
    pos: '',
    tag: '',
    ipaVariant: 'both',
  });

  const filterDrawerOpen = ref<boolean>(false);
  const searchSuggestions = ref<LexicalWord[]>([]);
  const suggestionsQuery = ref<string>('');
  const suggestionsOpen = ref<boolean>(false);
  const isSearchingSuggestions = ref<boolean>(false);
  const activeSuggestionIndex = ref<number>(-1);
  const randomTransitionName = ref<'card-fade' | 'word-next' | 'word-prev'>('card-fade');

  const prefetch = useWordPrefetchQueue(filters);
  const lookedUpWord = ref<LexicalWord | null>(null);
  const lookupQuery = ref<string>(initialWord);
  const lookupError = ref<UiMessage | null>(null);
  const lookupNotFoundQuery = ref<string>('');
  const isLookingUp = ref<boolean>(false);
  const randomQuote = ref<BilingualQuote | null>(null);
  const isLoadingQuote = ref<boolean>(false);
  const quoteLoadFailed = ref<boolean>(false);

  let lookupSeq = 0;
  let lookupAbort: AbortController | null = null;
  let activeLookupWord = initialWord;
  let resolvedLookupWord = '';
  let pendingLookupWord: string | null = null;
  let searchSuggestSeq = 0;
  let searchSuggestAbort: AbortController | null = null;
  let searchDebounceTimer: number | null = null;
  let pendingSearchFocus = false;
  let exploreInitialized = false;

  const lookupErrorText = computed<string>(() => renderUiMessage(lookupError.value));
  const lookupNotFoundText = computed<string>(() =>
    lookupNotFoundQuery.value ? t('explore.notFound', {query: lookupNotFoundQuery.value}) : '',
  );

  /** Removable chips for the non-CEFR filters (CEFR stays visible in the level buttons). */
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

  const suggestionsMatchQuery = computed<boolean>(
    () => suggestionsQuery.value !== '' && suggestionsQuery.value === lookupQuery.value.trim(),
  );

  const suggestionsListVisible = computed<boolean>(
    () =>
      suggestionsOpen.value &&
      searchSuggestions.value.length > 0 &&
      suggestionsMatchQuery.value,
  );

  const suggestionsPopoverVisible = computed<boolean>(
    () => suggestionsListVisible.value || (suggestionsOpen.value && isSearchingSuggestions.value),
  );

  function getUrlWordParam(): string | null {
    return activeLookupWord || null;
  }

  /** Abandons any in-flight exact lookup and releases the lookup button. */
  function cancelLookupRequest(): void {
    lookupSeq += 1;
    lookupAbort?.abort();
    lookupAbort = null;
    pendingLookupWord = null;
    isLookingUp.value = false;
  }

  function clearLookupFeedback(): void {
    lookupError.value = null;
    lookupNotFoundQuery.value = '';
  }

  function closeSuggestions(): void {
    if (searchDebounceTimer !== null) {
      window.clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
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

  function onLeaveView(): void {
    pendingSearchFocus = false;
    cancelPendingSuggestionSearch();
    closeSuggestions();
  }

  function requestSearchFocus(): void {
    pendingSearchFocus = true;
  }

  function consumeSearchFocus(): boolean {
    if (!pendingSearchFocus) {
      return false;
    }
    pendingSearchFocus = false;
    return true;
  }

  function ipaVariantQuery(): string {
    return filters.ipaVariant !== 'both' ? filters.ipaVariant : '';
  }

  function setLookupQuery(query: string): void {
    lookupQuery.value = query;
    if (query.trim() !== suggestionsQuery.value) {
      activeSuggestionIndex.value = -1;
    }
  }

  function toggleFilterDrawer(): void {
    filterDrawerOpen.value = !filterDrawerOpen.value;
  }

  function setActiveSuggestionIndex(index: number): void {
    activeSuggestionIndex.value = suggestionsMatchQuery.value ? index : -1;
  }

  function setFilter<K extends FilterKey>(key: K, value: RandomFilterOptions[K]): void {
    filters[key] = value;
  }

  async function applyRandomFilters(): Promise<void> {
    randomTransitionName.value = 'card-fade';
    cancelLookupRequest();
    activeLookupWord = '';
    resolvedLookupWord = '';
    lookedUpWord.value = null;
    clearLookupFeedback();
    syncWordQueryParam?.(null, 'replace');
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
    activeLookupWord = '';
    resolvedLookupWord = '';
    syncWordQueryParam?.(null, 'replace');
    if (lookedUpWord.value !== null && prefetch.currentWord.value !== null) {
      prefetch.cancelPendingNext();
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
    activeLookupWord = '';
    resolvedLookupWord = '';
    lookedUpWord.value = null;
    clearLookupFeedback();
    syncWordQueryParam?.(null, 'replace');
    await prefetch.nextWord();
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
        suggestionsQuery.value = '';
        closeSuggestions();
        return;
      }
      const parsed = (await resp.json().catch(() => null)) as {data?: unknown} | null;
      if (reqSeq !== searchSuggestSeq || query !== lookupQuery.value.trim()) {
        return;
      }
      const items = Array.isArray(parsed?.data) ? parsed.data.filter(isLexicalWord) : [];
      searchSuggestions.value = items;
      suggestionsQuery.value = items.length > 0 ? query : '';
      activeSuggestionIndex.value = -1;
      // Stay closed if the reader already dismissed the popover while it was loading.
      if (suggestionsOpen.value) {
        suggestionsOpen.value = items.length > 0;
      }
    } catch {
      if (reqSeq === searchSuggestSeq) {
        searchSuggestions.value = [];
        suggestionsQuery.value = '';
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
    const hadFeedback = Boolean(lookupError.value || lookupNotFoundQuery.value);
    clearLookupFeedback();
    if (!lookupQuery.value) {
      clearLookup();
      return;
    }
    // Keep the address bar in step with the card on screen when typing abandons a lookup.
    if (pendingLookupWord !== null || hadFeedback) {
      activeLookupWord = resolvedLookupWord || lookedUpWord.value?.word || '';
      syncWordQueryParam?.(activeLookupWord || null, 'replace');
    }
    cancelLookupRequest();
    cancelPendingSuggestionSearch();
    const snapshotQuery = lookupQuery.value.trim();
    if (snapshotQuery !== suggestionsQuery.value) {
      // Suggestions and any highlight only belong to the query they were fetched for.
      searchSuggestions.value = [];
      suggestionsQuery.value = '';
      closeSuggestions();
    }
    if (!isEligibleSuggestionQuery(lookupQuery.value)) {
      searchSuggestions.value = [];
      suggestionsQuery.value = '';
      closeSuggestions();
      return;
    }
    searchDebounceTimer = window.setTimeout(() => {
      searchDebounceTimer = null;
      void fetchFuzzySuggestions(snapshotQuery);
    }, SUGGESTION_DEBOUNCE_MS);
  }

  function onLookupFocus(): void {
    if (
      isEligibleSuggestionQuery(lookupQuery.value) &&
      searchSuggestions.value.length > 0 &&
      suggestionsMatchQuery.value
    ) {
      suggestionsOpen.value = true;
    }
  }

  function resetLookupState(): void {
    cancelPendingSuggestionSearch();
    cancelLookupRequest();
    searchSuggestions.value = [];
    suggestionsQuery.value = '';
    closeSuggestions();
    lookupQuery.value = '';
    clearLookupFeedback();
    lookedUpWord.value = null;
    activeLookupWord = '';
    resolvedLookupWord = '';
  }

  function ensureRandomWordIfMissing(): void {
    if (
      prefetch.currentWord.value === null &&
      !prefetch.isLoading.value &&
      !prefetch.isEmpty.value
    ) {
      void prefetch.resetWithFilters(filters);
    }
  }

  function clearLookupState(clearOptions: {
    historyMode: 'push' | 'replace' | 'none';
    ensureRandom: boolean;
  }): void {
    resetLookupState();
    if (clearOptions.historyMode !== 'none') {
      syncWordQueryParam?.(null, clearOptions.historyMode);
    }
    if (clearOptions.ensureRandom) {
      ensureRandomWordIfMissing();
    }
  }

  function selectSearchSuggestion(item: LexicalWord): void {
    cancelPendingSuggestionSearch();
    lookupQuery.value = item.word;
    searchSuggestions.value = [];
    suggestionsQuery.value = '';
    closeSuggestions();
    // Show the suggestion immediately; the exact lookup then adds examples.
    lookedUpWord.value = item;
    resolvedLookupWord = '';
    activeLookupWord = item.word;
    syncWordQueryParam?.(item.word, 'push');
    void performExactLookup(item.word, 'none');
  }

  function clearLookup(): void {
    clearLookupState({historyMode: 'replace', ensureRandom: true});
  }

  async function performExactLookup(
    rawQuery: string,
    historyMode: 'push' | 'replace' | 'none',
  ): Promise<void> {
    const query = rawQuery.trim();
    if (query && isLookingUp.value && pendingLookupWord === query) {
      return;
    }
    prefetch.cancelPendingNext();
    cancelPendingSuggestionSearch();
    closeSuggestions();
    cancelLookupRequest();
    const reqSeq = lookupSeq;
    clearLookupFeedback();
    if (!query) {
      activeLookupWord = '';
      resolvedLookupWord = '';
      lookedUpWord.value = null;
      if (historyMode !== 'none') {
        syncWordQueryParam?.(null, 'replace');
      }
      ensureRandomWordIfMissing();
      return;
    }
    if (historyMode === 'none') {
      activeLookupWord = query;
    }
    randomTransitionName.value = 'card-fade';
    isLookingUp.value = true;
    pendingLookupWord = query;
    const controller = new AbortController();
    lookupAbort = controller;
    try {
      const variant = ipaVariantQuery();
      const suffix = variant ? `?ipa_variant=${variant}` : '';
      // Always append outer `.json` so headwords ending in `.json`/`.md` are not stripped as format.
      const resp = await fetch(`/api/v1/dictionary/${encodeURIComponent(query)}.json${suffix}`, {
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
      resolvedLookupWord = query;
      activeLookupWord = query;
      if (historyMode !== 'none') {
        syncWordQueryParam?.(query, historyMode);
      }
    } catch {
      if (reqSeq === lookupSeq) {
        lookupError.value = keyedMessage('explore.lookupError');
      }
    } finally {
      if (reqSeq === lookupSeq) {
        isLookingUp.value = false;
        lookupAbort = null;
        pendingLookupWord = null;
      }
    }
  }

  async function lookupExactWord(): Promise<void> {
    await performExactLookup(lookupQuery.value, 'push');
  }

  async function loadRandomQuote(): Promise<void> {
    if (isLoadingQuote.value) {
      return;
    }
    isLoadingQuote.value = true;
    try {
      const resp = await fetch('/api/v1/quotes/random?count=1', {headers: JSON_HEADERS});
      if (!resp.ok) {
        if (randomQuote.value === null) {
          quoteLoadFailed.value = true;
        }
        return;
      }
      const env = (await resp.json().catch(() => null)) as ApiEnvelope<BilingualQuote[]> | null;
      const nextQuote = Array.isArray(env?.data) ? (env.data[0] ?? null) : null;
      if (nextQuote) {
        randomQuote.value = nextQuote;
        quoteLoadFailed.value = false;
      } else if (randomQuote.value === null) {
        quoteLoadFailed.value = true;
      }
    } catch {
      // Keep existing quote if transient network error occurs; surface retry when empty.
      if (randomQuote.value === null) {
        quoteLoadFailed.value = true;
      }
    } finally {
      isLoadingQuote.value = false;
    }
  }

  function ensureLoaded(initOptions: {skipWords?: boolean; word?: string} = {}): void {
    if (exploreInitialized) {
      if (randomQuote.value === null && !isLoadingQuote.value) {
        void loadRandomQuote();
      }
      return;
    }
    exploreInitialized = true;
    const targetWord = initOptions.word?.trim() ?? '';
    const tasks: Array<Promise<void>> = [loadRandomQuote()];
    if (targetWord) {
      lookupQuery.value = targetWord;
      tasks.unshift(performExactLookup(targetWord, 'none'));
    } else if (!initOptions.skipWords) {
      tasks.unshift(prefetch.resetWithFilters(filters));
    }
    void Promise.all(tasks);
  }

  function handlePopState(
    targetWord: string,
    activateExplore: (skipExploreWords: boolean) => void,
  ): void {
    const trimmed = targetWord.trim();
    if (!exploreInitialized) {
      if (trimmed) {
        lookupQuery.value = trimmed;
        activateExplore(true);
        void performExactLookup(trimmed, 'none');
        return;
      }
      resetLookupState();
      activateExplore(false);
      return;
    }

    activateExplore(true);

    if (!trimmed) {
      clearLookupState({historyMode: 'none', ensureRandom: true});
      return;
    }

    lookupQuery.value = trimmed;
    if (pendingLookupWord === trimmed) {
      activeLookupWord = trimmed;
      return;
    }
    if (
      resolvedLookupWord === trimmed &&
      lookedUpWord.value !== null &&
      lookupError.value === null &&
      !lookupNotFoundQuery.value &&
      pendingLookupWord === null
    ) {
      activeLookupWord = trimmed;
      return;
    }
    void performExactLookup(trimmed, 'none');
  }

  function openFromStatsWord(
    word: string,
    activateExplore: (targetWord: string) => void,
  ): void {
    const trimmed = word.trim();
    if (!trimmed) {
      return;
    }
    activateExplore(trimmed);
    lookupQuery.value = trimmed;
    void performExactLookup(trimmed, 'none');
  }

  function openFromStatsFilter(
    filter: {cefr?: string; tag?: string},
    activateExplore: () => void,
  ): void {
    filters.cefr = filter.cefr ?? '';
    filters.pos = '';
    filters.tag = filter.tag ?? '';
    filters.ipaVariant = 'both';
    resetLookupState();
    activateExplore();
    void applyRandomFilters();
  }

  onScopeDispose(() => {
    cancelPendingSuggestionSearch();
    cancelLookupRequest();
  });

  return {
    filters,
    filterDrawerOpen,
    prefetch,
    lookupQuery,
    lookupNotFoundText,
    isLookingUp,
    searchSuggestions,
    suggestionsOpen,
    isSearchingSuggestions,
    activeSuggestionIndex,
    randomTransitionName,
    randomQuote,
    isLoadingQuote,
    quoteLoadFailed,
    activeFilterChips,
    activeFilterCount,
    displayedRandomWord,
    canGoBackRandom,
    canGoNextRandom,
    exploreAlertText,
    suggestionsListVisible,
    suggestionsPopoverVisible,
    getUrlWordParam,
    ensureLoaded,
    handlePopState,
    onLeaveView,
    requestSearchFocus,
    consumeSearchFocus,
    applyRandomFilters,
    setLookupQuery,
    toggleFilterDrawer,
    setActiveSuggestionIndex,
    setFilter,
    selectQuickCefr,
    removeFilter,
    resetAllFilters,
    showPreviousRandomWord,
    showNextRandomWord,
    closeSuggestions,
    onLookupInput,
    onLookupFocus,
    selectSearchSuggestion,
    clearLookup,
    lookupExactWord,
    loadRandomQuote,
    openFromStatsWord,
    openFromStatsFilter,
  };
}
