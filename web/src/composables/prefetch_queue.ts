/**
 * @fileoverview Sliding prefetch buffer composable for random word cards.
 * Maintains a pre-fetched queue of random lexical entries and replenishes
 * asynchronously when remaining items drop to or below `LOW_WATERMARK`.
 */

import {computed, getCurrentScope, onScopeDispose, ref, type ComputedRef, type Ref} from 'vue';
import type {ApiEnvelope, LexicalWord, RandomFilterOptions} from '../types';
import {keyedMessage, renderUiMessage, type UiMessage} from './ui_message';

const BUFFER_BATCH_SIZE = 6;
const LOW_WATERMARK = 2;
const MAX_HISTORY_ITEMS = 40;

/** State and actions exposed by `useWordPrefetchQueue`. */
interface WordPrefetchQueue {
  currentWord: Ref<LexicalWord | null>;
  bufferedCount: ComputedRef<number>;
  canGoBack: ComputedRef<boolean>;
  isLoading: Ref<boolean>;
  /** True when the active filters matched no words at all (not an error). */
  isEmpty: Ref<boolean>;
  /** Localized error text, re-rendered when the UI language changes. */
  errorMessage: ComputedRef<string>;
  nextWord: () => Promise<void>;
  previousWord: () => void;
  cancelPendingNext: () => void;
  resetWithFilters: (filters: RandomFilterOptions) => Promise<void>;
}

/** Error raised for a non-2xx random-words response. */
class RandomWordsHttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status} while fetching random words`);
  }
}

function describeFetchError(err: unknown): UiMessage {
  if (err instanceof RandomWordsHttpError) {
    return keyedMessage('explore.loadRandomFailedStatus', {status: err.status});
  }
  return keyedMessage('explore.loadRandomFailed');
}

function buildRandomWordsUrl(filters: RandomFilterOptions): string {
  const params = new URLSearchParams();
  params.set('count', String(BUFFER_BATCH_SIZE));
  params.set('examples', 'true');
  if (filters.cefr) {
    params.set('cefr', filters.cefr);
  }
  if (filters.pos) {
    params.set('pos', filters.pos);
  }
  if (filters.tag) {
    params.set('tag', filters.tag);
  }
  if (filters.ipaVariant !== 'both') {
    params.set('ipa_variant', filters.ipaVariant);
  }
  return `/api/v1/words/random?${params.toString()}`;
}

/**
 * Creates a reactive prefetch queue backed by `/api/v1/words/random`.
 */
export function useWordPrefetchQueue(
  initialFilters: RandomFilterOptions,
): WordPrefetchQueue {
  const queue = ref<LexicalWord[]>([]);
  const history = ref<LexicalWord[]>([]);
  const historyIndex = ref<number>(-1);
  const currentWord = ref<LexicalWord | null>(null);
  const isLoading = ref<boolean>(false);
  const isEmpty = ref<boolean>(false);
  const errorState = ref<UiMessage | null>(null);
  const errorMessage = computed<string>(() => renderUiMessage(errorState.value));

  let activeFilters: RandomFilterOptions = {...initialFilters};
  let inflightPromise: Promise<void> | null = null;
  let activeAbort: AbortController | null = null;
  let lastReplenishError: UiMessage | null = null;
  let generation = 0;
  let navSeq = 0;
  let pendingNextNav: number | null = null;

  function cancelPendingNext(): void {
    navSeq += 1;
    if (pendingNextNav !== null) {
      pendingNextNav = null;
      isLoading.value = false;
    }
  }

  function abortActiveRequest(): void {
    activeAbort?.abort();
    activeAbort = null;
  }

  async function fetchBatch(): Promise<LexicalWord[]> {
    abortActiveRequest();
    const controller = new AbortController();
    activeAbort = controller;
    try {
      const response = await fetch(buildRandomWordsUrl(activeFilters), {
        headers: {Accept: 'application/json'},
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new RandomWordsHttpError(response.status);
      }
      const payload = (await response.json()) as ApiEnvelope<LexicalWord[]>;
      return Array.isArray(payload.data) ? payload.data : [];
    } finally {
      if (activeAbort === controller) {
        activeAbort = null;
      }
    }
  }

  async function replenishIfNeeded(): Promise<void> {
    if (queue.value.length > LOW_WATERMARK) {
      return;
    }
    if (inflightPromise !== null) {
      await inflightPromise;
      return;
    }
    const reqGen = generation;
    lastReplenishError = null;
    inflightPromise = (async () => {
      try {
        const items = await fetchBatch();
        if (reqGen !== generation || items.length === 0) {
          return;
        }
        const seenIds = new Set<number>(queue.value.map((w) => w.id));
        if (currentWord.value) {
          seenIds.add(currentWord.value.id);
        }
        for (const item of items) {
          if (!seenIds.has(item.id)) {
            queue.value.push(item);
            seenIds.add(item.id);
          }
        }
        if (queue.value.length === 0) {
          queue.value.push(...items);
        }
      } catch (err: unknown) {
        if (reqGen === generation) {
          const msg = describeFetchError(err);
          lastReplenishError = msg;
          if (currentWord.value === null) {
            errorState.value = msg;
          }
        }
      } finally {
        if (reqGen === generation) {
          inflightPromise = null;
        }
      }
    })();
    await inflightPromise;
  }

  function pushToHistory(word: LexicalWord): void {
    if (historyIndex.value < history.value.length - 1) {
      history.value = history.value.slice(0, historyIndex.value + 1);
    }
    history.value.push(word);
    if (history.value.length > MAX_HISTORY_ITEMS) {
      history.value.shift();
    }
    historyIndex.value = history.value.length - 1;
  }

  async function nextWord(): Promise<void> {
    if (historyIndex.value >= 0 && historyIndex.value < history.value.length - 1) {
      navSeq += 1;
      errorState.value = null;
      historyIndex.value += 1;
      currentWord.value = history.value[historyIndex.value] ?? null;
      return;
    }

    if (queue.value.length > 0) {
      navSeq += 1;
      errorState.value = null;
      const shifted = queue.value.shift() ?? null;
      if (shifted !== null) {
        currentWord.value = shifted;
        pushToHistory(shifted);
      }
      void replenishIfNeeded();
      return;
    }

    if (isLoading.value) {
      return;
    }

    errorState.value = null;
    const reqGen = generation;
    const reqNav = ++navSeq;
    pendingNextNav = reqNav;
    isLoading.value = true;
    try {
      await replenishIfNeeded();
      // Keep the replenished queue, but do not override a newer reader action (e.g. Prev).
      if (reqGen !== generation || reqNav !== navSeq) {
        return;
      }
      const shifted = queue.value.shift() ?? null;
      if (shifted !== null) {
        isEmpty.value = false;
        currentWord.value = shifted;
        pushToHistory(shifted);
        void replenishIfNeeded();
      } else if (lastReplenishError !== null) {
        errorState.value = lastReplenishError;
      } else if (history.value.length === 0) {
        // Nothing was ever drawn for these filters: they match no words.
        isEmpty.value = true;
      } else {
        errorState.value = keyedMessage('explore.emptyNext');
      }
    } finally {
      if (reqGen === generation && pendingNextNav === reqNav) {
        pendingNextNav = null;
        isLoading.value = false;
      }
    }
  }

  function previousWord(): void {
    if (historyIndex.value <= 0) {
      return;
    }
    cancelPendingNext();
    errorState.value = null;
    historyIndex.value -= 1;
    currentWord.value = history.value[historyIndex.value] ?? null;
  }

  async function resetWithFilters(filters: RandomFilterOptions): Promise<void> {
    generation += 1;
    navSeq += 1;
    pendingNextNav = null;
    abortActiveRequest();
    inflightPromise = null;
    lastReplenishError = null;
    activeFilters = {...filters};
    queue.value = [];
    history.value = [];
    historyIndex.value = -1;
    errorState.value = null;
    isEmpty.value = false;
    isLoading.value = true;
    const reqGen = generation;
    try {
      const batch = await fetchBatch();
      if (reqGen !== generation) {
        return;
      }
      if (batch.length === 0) {
        currentWord.value = null;
        isEmpty.value = true;
        return;
      }
      const [first, ...rest] = batch;
      currentWord.value = first;
      pushToHistory(first);
      queue.value = rest;
    } catch (err: unknown) {
      if (reqGen === generation) {
        // Do not leave a word from the previous filters on screen.
        currentWord.value = null;
        errorState.value = describeFetchError(err);
      }
    } finally {
      if (reqGen === generation) {
        isLoading.value = false;
      }
    }
  }

  if (getCurrentScope()) {
    onScopeDispose(() => {
      generation += 1;
      navSeq += 1;
      pendingNextNav = null;
      abortActiveRequest();
      inflightPromise = null;
    });
  }

  const bufferedCount = computed<number>(() => queue.value.length);
  const canGoBack = computed<boolean>(() => historyIndex.value > 0);

  return {
    currentWord,
    bufferedCount,
    canGoBack,
    isLoading,
    isEmpty,
    errorMessage,
    nextWord,
    previousWord,
    cancelPendingNext,
    resetWithFilters,
  };
}
