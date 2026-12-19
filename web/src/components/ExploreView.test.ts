/**
 * @fileoverview Component tests for `ExploreView.vue` flashcard keyboard isolation,
 * ARIA structure, inert hidden faces, focus retention on flip, and word transitions.
 */

import {flushPromises, mount, type VueWrapper} from '@vue/test-utils';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {effectScope, nextTick, ref, type EffectScope} from 'vue';
import {useExploreDeck} from '../composables/explore_deck';
import {PAGE_HEADING_REF_KEY} from '../composables/focus_restore';
import {initLocalePreference, LOCALE_STORAGE_KEY} from '../composables/i18n';
import {QUIZ_STORAGE_KEYS} from '../composables/quiz_storage';
import type {LexicalWord} from '../types';
import ExploreView from './ExploreView.vue';

const FLASHCARD_WORDS: LexicalWord[] = [
  {
    id: 201,
    word: 'resilience',
    ipa: {uk: '/rɪˈzɪl.jəns/', us: '/rɪˈzɪl.jəns/'},
    cefr: 'C1',
    senses: [{pos: 'n', zh: '韧性', en: 'ability to recover quickly'}],
    examples: [
      {
        en: 'Resilience grows through practice.',
        zh: '韧性在历练中成长。',
        source: 'tatoeba',
        attribution: 'Tatoeba #2',
        license: 'CC-BY-2.0-FR',
      },
    ],
  },
  {
    id: 202,
    word: 'ephemeral',
    ipa: {uk: '/ɪˈfem.ər.əl/', us: '/ɪˈfem.ɚ.əl/'},
    cefr: 'C2',
    senses: [{pos: 'adj', zh: '短暂的', en: 'lasting for a very short time'}],
    examples: [
      {
        en: 'Morning mist is ephemeral.',
        zh: '晨雾转瞬即逝。',
        source: 'tatoeba',
        attribution: 'Tatoeba #3',
        license: 'CC-BY-2.0-FR',
      },
    ],
  },
];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'content-type': 'application/json'},
  });
}

async function mountFlashcardExplore(): Promise<{wrapper: VueWrapper; cleanup: () => void}> {
  const scope: EffectScope = effectScope();
  const explore = scope.run(() => useExploreDeck())!;
  explore.ensureLoaded();
  const wrapper = mount(ExploreView, {
    props: {
      explore,
      availableTags: [],
      datasetVersion: 20,
    },
    attachTo: document.body,
  });
  await flushPromises();
  await wrapper.findAll('.explore-mode-seg .seg-btn')[1]!.trigger('click');
  await flushPromises();
  await nextTick();
  return {
    wrapper,
    cleanup: () => {
      wrapper.unmount();
      scope.stop();
    },
  };
}

describe('ExploreView.vue flashcards', () => {
  beforeEach(() => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    window.localStorage.removeItem(QUIZ_STORAGE_KEYS.wrongBook);
    Object.defineProperty(navigator, 'languages', {configurable: true, value: ['zh-CN']});
    Object.defineProperty(navigator, 'language', {configurable: true, value: 'zh-CN'});
    initLocalePreference();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.startsWith('/api/v1/words/random')) {
          return jsonResponse({data: FLASHCARD_WORDS, meta: {dataset_version: 20}});
        }
        if (url.startsWith('/api/v1/quotes/random')) {
          return jsonResponse({
            data: {
              en: 'Practice makes progress.',
              zh: '熟能生巧。',
              author: 'Proverb',
              category: 'quote',
              source: 'wikiquote',
              attribution: 'Wikiquote',
              license: 'CC-BY-SA-4.0',
            },
          });
        }
        return jsonResponse({detail: 'not found'}, 404);
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.removeItem(QUIZ_STORAGE_KEYS.wrongBook);
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    initLocalePreference();
  });

  it('does not prevent or flip on Enter/Space pressed on inner pronunciation or queue buttons', async () => {
    const {wrapper, cleanup} = await mountFlashcardExplore();
    try {
      const card = wrapper.find('.flashcard-3d-body');
      expect(card.exists()).toBe(true);

      // Enter and Space on UK / US pronunciation buttons must not be prevented or flip the card.
      const ipaButtons = wrapper.findAll('.flashcard-face-front .ipa-btn');
      expect(ipaButtons).toHaveLength(2);
      for (const btn of ipaButtons) {
        for (const key of ['Enter', ' ']) {
          const ev = new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true});
          btn.element.dispatchEvent(ev);
          await nextTick();
          expect(ev.defaultPrevented).toBe(false);
          expect(card.classes()).not.toContain('is-flipped');
        }
      }

      // Clicking inner IPA buttons must not flip the card; clicking the card surface does.
      await ipaButtons[0]!.trigger('click');
      await nextTick();
      expect(card.classes()).not.toContain('is-flipped');

      // Flip via front face surface click, then check QueueToggleButton on the back face.
      await wrapper.find('.flashcard-face-front .flashcard-headword').trigger('click');
      await nextTick();
      expect(card.classes()).toContain('is-flipped');

      const queueBtn = wrapper.find('.flashcard-face-back .btn-queue-morph');
      expect(queueBtn.exists()).toBe(true);
      await queueBtn.trigger('click');
      await nextTick();
      expect(card.classes()).toContain('is-flipped');
      for (const key of ['Enter', ' ']) {
        const ev = new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true});
        queueBtn.element.dispatchEvent(ev);
        await nextTick();
        expect(ev.defaultPrevented).toBe(false);
        expect(card.classes()).toContain('is-flipped');
      }
    } finally {
      cleanup();
    }
  });

  it('exposes structured flashcard content without nesting buttons inside role="button"', async () => {
    const {wrapper, cleanup} = await mountFlashcardExplore();
    try {
      const card = wrapper.find('.flashcard-3d-body');
      expect(card.attributes('role')).not.toBe('button');
      expect(card.element.closest('[role="button"]')).toBeNull();
      expect(wrapper.findAll('[role="button"] button')).toHaveLength(0);

      // Each face has its own semantic flip button that toggles the card cleanly.
      const frontFlipBtn = wrapper.find('.flashcard-face-front button.flashcard-hint-pill');
      const backFlipBtn = wrapper.find('.flashcard-face-back button.flashcard-hint-pill');
      expect(frontFlipBtn.exists()).toBe(true);
      expect(backFlipBtn.exists()).toBe(true);

      await frontFlipBtn.trigger('click');
      await nextTick();
      expect(card.classes()).toContain('is-flipped');

      await backFlipBtn.trigger('click');
      await nextTick();
      expect(card.classes()).not.toContain('is-flipped');
    } finally {
      cleanup();
    }
  });

  it('marks the turned-away face inert and aria-hidden and moves focus to the visible face on flip', async () => {
    const {wrapper, cleanup} = await mountFlashcardExplore();
    try {
      const frontFace = wrapper.find('.flashcard-face-front');
      const backFace = wrapper.find('.flashcard-face-back');

      expect(frontFace.attributes('inert')).toBeUndefined();
      expect(frontFace.attributes('aria-hidden')).toBeUndefined();
      expect(backFace.attributes('inert')).toBeDefined();
      expect(backFace.attributes('aria-hidden')).toBe('true');

      // Focus an element inside the front face and flip -> focus must move into the back face.
      const frontFlipBtn = wrapper.find('.flashcard-face-front button.flashcard-hint-pill');
      (frontFlipBtn.element as HTMLButtonElement).focus();
      expect(document.activeElement).toBe(frontFlipBtn.element);

      await frontFlipBtn.trigger('click');
      await nextTick();

      expect(frontFace.attributes('inert')).toBeDefined();
      expect(frontFace.attributes('aria-hidden')).toBe('true');
      expect(backFace.attributes('inert')).toBeUndefined();
      expect(backFace.attributes('aria-hidden')).toBeUndefined();

      const backFlipBtn = wrapper.find('.flashcard-face-back button.flashcard-hint-pill');
      expect(document.activeElement).toBe(backFlipBtn.element);

      // Focus the queue button on the back face, then flip via the card surface -> focus moves to front face.
      const queueBtn = wrapper.find('.flashcard-face-back .btn-queue-morph').element as HTMLButtonElement;
      queueBtn.focus();
      expect(document.activeElement).toBe(queueBtn);

      await wrapper.find('.flashcard-face-back .headword').trigger('click');
      await nextTick();

      expect(frontFace.attributes('inert')).toBeUndefined();
      expect(backFace.attributes('inert')).toBeDefined();
      expect(document.activeElement).toBe(frontFlipBtn.element);
    } finally {
      cleanup();
    }
  });

  it('always shows the front face active and back face inert when moving to another word', async () => {
    const {wrapper, cleanup} = await mountFlashcardExplore();
    try {
      const card = wrapper.find('.flashcard-3d-body');
      await wrapper.find('.flashcard-face-front .flashcard-headword').trigger('click');
      await nextTick();
      expect(card.classes()).toContain('is-flipped');

      // Advance to the next word.
      const nextBtn = wrapper.find('.deck-next-btn');
      await nextBtn.trigger('click');
      await flushPromises();
      await nextTick();

      const nextCard = wrapper.find('.flashcard-3d-body');
      expect(nextCard.classes()).not.toContain('is-flipped');
      expect(wrapper.find('.flashcard-face-front .flashcard-headword').text()).toBe('ephemeral');
      expect(wrapper.find('.flashcard-face-front').attributes('inert')).toBeUndefined();
      expect(wrapper.find('.flashcard-face-back').attributes('inert')).toBeDefined();
      expect(wrapper.find('.flashcard-face-back').attributes('aria-hidden')).toBe('true');
    } finally {
      cleanup();
    }
  });

  it('moves focus to the new card flip button when the word changes while focus is inside the flashcard', async () => {
    const scope: EffectScope = effectScope();
    const explore = scope.run(() => useExploreDeck())!;
    explore.ensureLoaded();
    const wrapper = mount(ExploreView, {
      props: {explore, availableTags: [], datasetVersion: 20},
      attachTo: document.body,
    });
    try {
      await flushPromises();
      await wrapper.findAll('.explore-mode-seg .seg-btn')[1]!.trigger('click');
      await flushPromises();
      await nextTick();

      // Focus an inner button on the front face, then change word as an arrow key shortcut does.
      const ipaBtn = wrapper.find('.flashcard-face-front .ipa-btn').element as HTMLButtonElement;
      ipaBtn.focus();
      expect(document.activeElement).toBe(ipaBtn);

      await explore.showNextRandomWord();
      await flushPromises();
      await nextTick();

      expect(wrapper.find('.flashcard-face-front .flashcard-headword').text()).toBe('ephemeral');
      const newFrontFlipBtn = wrapper.find('.flashcard-face-front button.flashcard-hint-pill').element;
      expect(document.activeElement).toBe(newFrontFlipBtn);

      // Flip and focus the back-face queue button, then step back -> focus lands on the new card's flip button.
      await wrapper.find('.flashcard-face-front button.flashcard-hint-pill').trigger('click');
      await nextTick();
      const queueBtn = wrapper.find('.flashcard-face-back .btn-queue-morph').element as HTMLButtonElement;
      queueBtn.focus();
      expect(document.activeElement).toBe(queueBtn);

      explore.showPreviousRandomWord();
      await flushPromises();
      await nextTick();

      expect(wrapper.find('.flashcard-face-front .flashcard-headword').text()).toBe('resilience');
      const prevFrontFlipBtn = wrapper.find('.flashcard-face-front button.flashcard-hint-pill').element;
      expect(document.activeElement).toBe(prevFrontFlipBtn);

      // Changing word while focus is outside the card (e.g. on Next button) must keep focus there.
      const nextBtn = wrapper.find('.deck-next-btn').element as HTMLButtonElement;
      nextBtn.focus();
      await wrapper.find('.deck-next-btn').trigger('click');
      await flushPromises();
      await nextTick();
      expect(document.activeElement).toBe(nextBtn);
    } finally {
      wrapper.unmount();
      scope.stop();
    }
  });

  it('supports roving tabindex, ArrowLeft/ArrowRight, Home, and End on Lookup/Flashcards tabs while ignoring modified keys', async () => {
    const scope: EffectScope = effectScope();
    const explore = scope.run(() => useExploreDeck())!;
    explore.ensureLoaded();
    const wrapper = mount(ExploreView, {
      props: {explore, availableTags: [], datasetVersion: 20},
      attachTo: document.body,
    });
    try {
      await flushPromises();
      const [lookupTab, flashTab] = wrapper.findAll('.explore-mode-seg [role="tab"]');
      expect(lookupTab!.attributes('aria-selected')).toBe('true');
      expect(lookupTab!.attributes('tabindex')).toBe('0');
      expect(flashTab!.attributes('aria-selected')).toBe('false');
      expect(flashTab!.attributes('tabindex')).toBe('-1');

      // Modified arrow keys (e.g. Alt+ArrowLeft browser back) must be ignored.
      (lookupTab!.element as HTMLButtonElement).focus();
      const altArrow = new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        altKey: true,
        bubbles: true,
        cancelable: true,
      });
      lookupTab!.element.dispatchEvent(altArrow);
      await nextTick();
      expect(altArrow.defaultPrevented).toBe(false);
      expect(lookupTab!.attributes('aria-selected')).toBe('true');

      // ArrowRight switches to Flashcards and moves focus and tabindex=0 there.
      const arrowRight = new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true, cancelable: true});
      lookupTab!.element.dispatchEvent(arrowRight);
      await nextTick();
      expect(arrowRight.defaultPrevented).toBe(true);
      expect(flashTab!.attributes('aria-selected')).toBe('true');
      expect(flashTab!.attributes('tabindex')).toBe('0');
      expect(lookupTab!.attributes('tabindex')).toBe('-1');
      expect(document.activeElement).toBe(flashTab!.element);

      // ArrowLeft wraps back to Lookup.
      const arrowLeft = new KeyboardEvent('keydown', {key: 'ArrowLeft', bubbles: true, cancelable: true});
      flashTab!.element.dispatchEvent(arrowLeft);
      await nextTick();
      expect(arrowLeft.defaultPrevented).toBe(true);
      expect(lookupTab!.attributes('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(lookupTab!.element);

      // End selects Flashcards; Home selects Lookup.
      const endEv = new KeyboardEvent('keydown', {key: 'End', bubbles: true, cancelable: true});
      lookupTab!.element.dispatchEvent(endEv);
      await nextTick();
      expect(endEv.defaultPrevented).toBe(true);
      expect(flashTab!.attributes('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(flashTab!.element);

      const homeEv = new KeyboardEvent('keydown', {key: 'Home', bubbles: true, cancelable: true});
      flashTab!.element.dispatchEvent(homeEv);
      await nextTick();
      expect(homeEv.defaultPrevented).toBe(true);
      expect(lookupTab!.attributes('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(lookupTab!.element);
    } finally {
      wrapper.unmount();
      scope.stop();
    }
  });

  it('hides the filter drawer in Flashcards mode while keeping chosen filters active', async () => {
    const scope: EffectScope = effectScope();
    const explore = scope.run(() => useExploreDeck())!;
    explore.ensureLoaded();
    const wrapper = mount(ExploreView, {
      props: {explore, availableTags: [], datasetVersion: 20},
      attachTo: document.body,
    });
    try {
      await flushPromises();
      await wrapper.find('.filter-toggle-btn').trigger('click');
      await nextTick();
      expect(wrapper.find('#explore-filter-drawer').exists()).toBe(true);

      await wrapper.find('#filter-pos').setValue('n');
      await flushPromises();
      expect(explore.filters.pos).toBe('n');
      expect(wrapper.findAll('.filter-chip')).toHaveLength(1);

      // Switching to Flashcards hides the drawer without clearing active filters.
      await wrapper.findAll('.explore-mode-seg [role="tab"]')[1]!.trigger('click');
      await nextTick();
      expect(wrapper.find('#explore-filter-drawer').exists()).toBe(false);
      expect(explore.filters.pos).toBe('n');
      expect(wrapper.findAll('.filter-chip')).toHaveLength(1);

      // Returning to Lookup restores the drawer with the chosen filter still active.
      await wrapper.findAll('.explore-mode-seg [role="tab"]')[0]!.trigger('click');
      await nextTick();
      expect(wrapper.find('#explore-filter-drawer').exists()).toBe(true);
      expect(explore.filters.pos).toBe('n');
    } finally {
      wrapper.unmount();
      scope.stop();
    }
  });

  it('cancels flashcard pronunciation when the word or mode changes', async () => {
    const cancelSpy = vi.fn();
    const speakSpy = vi.fn();
    const originalSpeech = Object.getOwnPropertyDescriptor(window, 'speechSynthesis');
    vi.stubGlobal(
      'SpeechSynthesisUtterance',
      class {
        text: string;
        lang = '';
        rate = 1;
        onend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      },
    );
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {speak: speakSpy, cancel: cancelSpy},
    });

    const {wrapper, cleanup} = await mountFlashcardExplore();
    try {
      // 1. Word change cancels active pronunciation and clears .is-speaking on the new card.
      await wrapper.find('.flashcard-face-front .ipa-btn').trigger('click');
      await nextTick();
      expect(wrapper.find('.flashcard-face-front .ipa-btn.is-speaking').exists()).toBe(true);

      cancelSpy.mockClear();
      await wrapper.find('.deck-next-btn').trigger('click');
      await flushPromises();
      await nextTick();

      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(wrapper.find('.flashcard-face-front .ipa-btn.is-speaking').exists()).toBe(false);

      // 2. Mode change (Flashcards -> Lookup) also cancels active pronunciation.
      await wrapper.find('.flashcard-face-front .ipa-btn').trigger('click');
      await nextTick();
      expect(wrapper.find('.flashcard-face-front .ipa-btn.is-speaking').exists()).toBe(true);

      cancelSpy.mockClear();
      await wrapper.findAll('.explore-mode-seg [role="tab"]')[0]!.trigger('click');
      await nextTick();

      expect(cancelSpy).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
      if (originalSpeech) {
        Object.defineProperty(window, 'speechSynthesis', originalSpeech);
      } else {
        Reflect.deleteProperty(window, 'speechSynthesis');
      }
    }
  });

  it('moves focus to a sensible neighbour when search clear, filter chips, reset, or prev-word remove or disable themselves', async () => {
    const scope: EffectScope = effectScope();
    const explore = scope.run(() => useExploreDeck())!;
    explore.ensureLoaded();
    const wrapper = mount(ExploreView, {
      props: {explore, availableTags: [{name: 'gre', count: 10}], datasetVersion: 20},
      attachTo: document.body,
    });
    try {
      await flushPromises();

      // 1. Search clear button -> moves focus to search input.
      const input = wrapper.find('.search-input');
      await input.setValue('ser');
      await nextTick();
      const clearBtn = wrapper.find('.search-clear-btn').element as HTMLButtonElement;
      clearBtn.focus();
      expect(document.activeElement).toBe(clearBtn);
      await wrapper.find('.search-clear-btn').trigger('click');
      await flushPromises();
      await nextTick();
      expect(document.activeElement).toBe(input.element);

      // 2. Filter chips: removing first of two focuses the remaining chip; removing the last focuses Filter toggle.
      await wrapper.find('.filter-toggle-btn').trigger('click');
      await nextTick();
      await wrapper.find('#filter-pos').setValue('n');
      await wrapper.find('#filter-ipa').setValue('us');
      await flushPromises();
      await nextTick();
      const chipsBefore = wrapper.findAll('.filter-chip');
      expect(chipsBefore).toHaveLength(2);
      (chipsBefore[0]!.element as HTMLButtonElement).focus();
      await chipsBefore[0]!.trigger('click');
      await flushPromises();
      await nextTick();
      const chipsAfterFirst = wrapper.findAll('.filter-chip');
      expect(chipsAfterFirst).toHaveLength(1);
      expect(document.activeElement).toBe(chipsAfterFirst[0]!.element);

      await chipsAfterFirst[0]!.trigger('click');
      await flushPromises();
      await nextTick();
      expect(wrapper.findAll('.filter-chip')).toHaveLength(0);
      expect(document.activeElement).toBe(wrapper.find('.filter-toggle-btn').element);

      // 3. Reset button inside filter drawer -> moves focus to #filter-cefr.
      await wrapper.find('#filter-pos').setValue('v');
      await flushPromises();
      await nextTick();
      const resetBtn = wrapper.find('.filter-reset-btn').element as HTMLButtonElement;
      resetBtn.focus();
      await wrapper.find('.filter-reset-btn').trigger('click');
      await flushPromises();
      await nextTick();
      expect(wrapper.find('.filter-reset-btn').exists()).toBe(false);
      expect(document.activeElement).toBe(wrapper.find('#filter-cefr').element);

      // 4. Prev word button disabling at start of history -> moves focus to Next word button.
      await wrapper.find('.deck-next-btn').trigger('click');
      await flushPromises();
      await nextTick();
      const prevBtn = wrapper.find('.deck-btn').element as HTMLButtonElement;
      prevBtn.focus();
      expect(document.activeElement).toBe(prevBtn);
      await wrapper.find('.deck-btn').trigger('click');
      await flushPromises();
      await nextTick();
      expect(prevBtn.disabled).toBe(true);
      expect(document.activeElement).toBe(wrapper.find('.deck-next-btn').element);
    } finally {
      wrapper.unmount();
      scope.stop();
    }
  });

  it('keeps focus on New quote, Quote retry, and slow Next buttons while loading and guards held Enter', async () => {
    let quoteCall = 0;
    let resolveQuote: ((resp: Response) => void) | null = null;
    let wordsCall = 0;
    let resolveWords: ((resp: Response) => void) | null = null;

    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) => {
        const url = String(input);
        if (url.startsWith('/api/v1/words/random')) {
          wordsCall += 1;
          if (wordsCall === 1) {
            return Promise.resolve(
              jsonResponse({data: [FLASHCARD_WORDS[0]!], meta: {dataset_version: 20}}),
            );
          }
          return new Promise<Response>((resolve) => {
            resolveWords = resolve;
          });
        }
        if (url.startsWith('/api/v1/quotes/random')) {
          quoteCall += 1;
          if (quoteCall === 1) {
            return Promise.resolve(jsonResponse({detail: 'quote failed'}, 500));
          }
          return new Promise<Response>((resolve) => {
            resolveQuote = resolve;
          });
        }
        return Promise.resolve(jsonResponse({detail: 'not found'}, 404));
      }),
    );

    const scope: EffectScope = effectScope();
    const explore = scope.run(() => useExploreDeck())!;
    explore.ensureLoaded();
    const wrapper = mount(ExploreView, {
      props: {explore, availableTags: [], datasetVersion: 20},
      attachTo: document.body,
    });
    try {
      await flushPromises();
      await nextTick();

      // 1. Quote retry keeps focus during loading and after failing again; ignores repeat/busy presses.
      const retryBtn = wrapper.find('.quote-empty-card .quote-refresh-btn');
      const retryEl = retryBtn.element as HTMLButtonElement;
      retryEl.focus();
      expect(document.activeElement).toBe(retryEl);

      await retryBtn.trigger('click');
      await nextTick();
      expect(quoteCall).toBe(2);
      expect(retryEl.disabled).toBe(false);
      expect(retryEl.getAttribute('aria-disabled')).toBe('true');
      expect(retryEl.getAttribute('aria-busy')).toBe('true');
      expect(document.activeElement).toBe(retryEl);

      const busyEnter = new KeyboardEvent('keydown', {key: 'Enter', cancelable: true});
      retryEl.dispatchEvent(busyEnter);
      expect(busyEnter.defaultPrevented).toBe(true);
      await retryBtn.trigger('click');
      expect(quoteCall).toBe(2);

      // Fail again -> focus stays on quote retry button, and held Enter is still prevented.
      resolveQuote!(jsonResponse({detail: 'quote failed again'}, 500));
      resolveQuote = null;
      await flushPromises();
      await nextTick();
      expect(retryEl.getAttribute('aria-disabled')).toBeNull();
      expect(document.activeElement).toBe(retryEl);

      const repeatEnter = new KeyboardEvent('keydown', {
        key: 'Enter',
        repeat: true,
        cancelable: true,
      });
      retryEl.dispatchEvent(repeatEnter);
      expect(repeatEnter.defaultPrevented).toBe(true);

      // Retry again and succeed -> QuoteBox mounts and focus moves to New quote button.
      await retryBtn.trigger('click');
      await nextTick();
      expect(quoteCall).toBe(3);
      resolveQuote!(
        jsonResponse({
          data: [
            {
              en: 'First working quote.',
              zh: '第一句名言。',
              author: 'Author A',
              category: 'quote',
              source: 'wikiquote',
              attribution: 'Wikiquote',
              license: 'CC-BY-SA-4.0',
            },
          ],
        }),
      );
      resolveQuote = null;
      await flushPromises();
      await nextTick();
      const refreshBtn1 = wrapper.find('.quote-refresh-btn');
      expect(document.activeElement).toBe(refreshBtn1.element);

      // 2. New quote keeps focus while loading and moves focus to the replacement QuoteBox button.
      await refreshBtn1.trigger('click');
      await nextTick();
      expect(quoteCall).toBe(4);
      expect((refreshBtn1.element as HTMLButtonElement).disabled).toBe(false);
      expect(refreshBtn1.attributes('aria-disabled')).toBe('true');
      expect(refreshBtn1.attributes('aria-busy')).toBe('true');
      expect(document.activeElement).toBe(refreshBtn1.element);

      resolveQuote!(
        jsonResponse({
          data: [
            {
              en: 'Second working quote.',
              zh: '第二句名言。',
              author: 'Author B',
              category: 'quote',
              source: 'wikiquote',
              attribution: 'Wikiquote',
              license: 'CC-BY-SA-4.0',
            },
          ],
        }),
      );
      resolveQuote = null;
      await flushPromises();
      await nextTick();
      const refreshBtn2 = wrapper.find('.quote-refresh-btn');
      expect(document.activeElement).toBe(refreshBtn2.element);

      // Moving focus away while New quote is loading must NOT steal focus back when it arrives.
      await refreshBtn2.trigger('click');
      await nextTick();
      expect(quoteCall).toBe(5);
      const searchInput = wrapper.find('.search-input').element as HTMLInputElement;
      searchInput.focus();
      expect(document.activeElement).toBe(searchInput);
      resolveQuote!(
        jsonResponse({
          data: [
            {
              en: 'Third working quote.',
              zh: '第三句名言。',
              author: 'Author C',
              category: 'quote',
              source: 'wikiquote',
              attribution: 'Wikiquote',
              license: 'CC-BY-SA-4.0',
            },
          ],
        }),
      );
      resolveQuote = null;
      await flushPromises();
      await nextTick();
      expect(document.activeElement).toBe(searchInput);

      // 3. Slow Next when queue is empty keeps focus with aria-disabled/aria-busy and blocks extra clicks.
      const nextBtn = wrapper.find('.deck-next-btn');
      const nextEl = nextBtn.element as HTMLButtonElement;
      nextEl.focus();
      expect(document.activeElement).toBe(nextEl);

      await nextBtn.trigger('click');
      await nextTick();
      expect(wordsCall).toBe(2);
      expect(nextEl.disabled).toBe(false);
      expect(nextEl.getAttribute('aria-disabled')).toBe('true');
      expect(nextEl.getAttribute('aria-busy')).toBe('true');
      expect(document.activeElement).toBe(nextEl);

      // Extra clicks / Enter while loading are ignored.
      const busyNextEnter = new KeyboardEvent('keydown', {key: 'Enter', cancelable: true});
      nextEl.dispatchEvent(busyNextEnter);
      expect(busyNextEnter.defaultPrevented).toBe(true);
      await nextBtn.trigger('click');
      expect(wordsCall).toBe(2);

      resolveWords!(
        jsonResponse({data: [FLASHCARD_WORDS[1]!], meta: {dataset_version: 20}}),
      );
      resolveWords = null;
      await flushPromises();
      await nextTick();
      expect(nextEl.getAttribute('aria-disabled')).toBeNull();
      expect(document.activeElement).toBe(nextEl);
      expect(wrapper.find('.headword').text()).toBe('ephemeral');
    } finally {
      wrapper.unmount();
      scope.stop();
    }
  });

  it('restores focus to Retry on repeated random-word failure, to page heading on recovery, and leaves moved focus alone', async () => {
    let wordsCall = 0;
    let resolveWords: ((resp: Response) => void) | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) => {
        const url = String(input);
        if (url.startsWith('/api/v1/words/random')) {
          wordsCall += 1;
          if (wordsCall === 1) {
            return Promise.resolve(jsonResponse({detail: 'boom'}, 500));
          }
          return new Promise<Response>((resolve) => {
            resolveWords = resolve;
          });
        }
        if (url.startsWith('/api/v1/quotes/random')) {
          return Promise.resolve(jsonResponse({data: []}));
        }
        return Promise.resolve(jsonResponse({detail: 'not found'}, 404));
      }),
    );

    const heading = document.createElement('h1');
    heading.tabIndex = -1;
    document.body.append(heading);

    const scope: EffectScope = effectScope();
    const explore = scope.run(() => useExploreDeck())!;
    explore.ensureLoaded();
    const wrapper = mount(ExploreView, {
      props: {explore, availableTags: [], datasetVersion: 20},
      global: {provide: {[PAGE_HEADING_REF_KEY as symbol]: ref<HTMLElement | null>(heading)}},
      attachTo: document.body,
    });
    try {
      await flushPromises();
      await nextTick();

      // 1. Retry fails again -> focus lands on the new Retry button.
      const retry1 = wrapper.find('.empty-state-card button');
      (retry1.element as HTMLButtonElement).focus();
      await retry1.trigger('click');
      resolveWords!(jsonResponse({detail: 'boom again'}, 500));
      resolveWords = null;
      await flushPromises();
      await nextTick();
      const retry2 = wrapper.find('.empty-state-card button');
      expect(document.activeElement).toBe(retry2.element);

      // 2. User moves focus away while retrying -> focus is NOT stolen when it recovers.
      await retry2.trigger('click');
      const searchInput = wrapper.find('.search-input').element as HTMLInputElement;
      searchInput.focus();
      resolveWords!(jsonResponse({detail: 'boom 3'}, 500));
      resolveWords = null;
      await flushPromises();
      await nextTick();
      expect(document.activeElement).toBe(searchInput);

      // 3. Retry succeeds while focused -> focus moves to page heading (not body or a button).
      const retry3 = wrapper.find('.empty-state-card button');
      (retry3.element as HTMLButtonElement).focus();
      await retry3.trigger('click');
      resolveWords!(jsonResponse({data: FLASHCARD_WORDS, meta: {dataset_version: 20}}));
      resolveWords = null;
      await flushPromises();
      await nextTick();
      expect(wrapper.find('.headword').text()).toBe('resilience');
      expect(document.activeElement).toBe(heading);
    } finally {
      wrapper.unmount();
      scope.stop();
      heading.remove();
    }
  });

  it('moves focus to a visible Flashcards control instead of the hidden search input when clearing a not-found notice in Flashcards mode', async () => {
    const scope: EffectScope = effectScope();
    const explore = scope.run(() => useExploreDeck())!;
    explore.ensureLoaded();
    const wrapper = mount(ExploreView, {
      props: {explore, availableTags: [], datasetVersion: 20},
      attachTo: document.body,
    });
    try {
      await flushPromises();
      await nextTick();

      // Look up a nonexistent word -> not-found notice appears.
      const input = wrapper.find('.search-input');
      await input.setValue('zzqqxx');
      await wrapper.find('.search-form').trigger('submit');
      await flushPromises();
      await nextTick();
      expect(wrapper.find('.notice-banner-inline .btn-link').exists()).toBe(true);

      // Switch to Flashcards mode: the search toolbar is hidden via v-show="exploreMode === 'lookup'".
      await wrapper.findAll('.explore-mode-seg [role="tab"]')[1]!.trigger('click');
      await nextTick();
      expect(wrapper.find('.explorer-toolbar').attributes('style')).toContain('display: none');

      const backToRandomBtn = wrapper.get<HTMLButtonElement>('.notice-banner-inline .btn-link');
      backToRandomBtn.element.focus();
      expect(document.activeElement).toBe(backToRandomBtn.element);

      await backToRandomBtn.trigger('click');
      await flushPromises();
      await nextTick();
      expect(wrapper.find('.notice-banner-inline').exists()).toBe(false);
      // Focus must NOT go to the hidden search input or document.body.
      expect(document.activeElement).not.toBe(input.element);
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).toBe(wrapper.get('.explore-cefr-rail .cefr-pill').element);
    } finally {
      wrapper.unmount();
      scope.stop();
    }
  });

  it('cancels wordsRetryFocus when a newer word load supersedes Retry so a later error cannot steal focus', async () => {
    let wordsCall = 0;
    let resolveCall2: ((resp: Response) => void) | null = null;
    let resolveCall3: ((resp: Response) => void) | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) => {
        const url = String(input);
        if (url.startsWith('/api/v1/words/random')) {
          wordsCall += 1;
          if (wordsCall === 1) {
            return Promise.resolve(jsonResponse({detail: 'boom 1'}, 500));
          }
          if (wordsCall === 2) {
            return new Promise<Response>((resolve) => {
              resolveCall2 = resolve;
            });
          }
          if (wordsCall === 3) {
            return new Promise<Response>((resolve) => {
              resolveCall3 = resolve;
            });
          }
          return Promise.resolve(jsonResponse({detail: 'later boom'}, 500));
        }
        if (url.startsWith('/api/v1/quotes/random')) {
          return Promise.resolve(jsonResponse({data: []}));
        }
        return Promise.resolve(jsonResponse({detail: 'not found'}, 404));
      }),
    );

    const scope: EffectScope = effectScope();
    const explore = scope.run(() => useExploreDeck())!;
    explore.ensureLoaded();
    const wrapper = mount(ExploreView, {
      props: {explore, availableTags: [], datasetVersion: 20},
      attachTo: document.body,
    });
    try {
      await flushPromises();
      await nextTick();

      // 1. Focus Retry and click it -> arms wordsRetryFocus and starts call #2 (error card unmounts -> focus on body).
      const retryBtn = wrapper.get<HTMLButtonElement>('.empty-state-card button');
      retryBtn.element.focus();
      await retryBtn.trigger('click');
      await nextTick();
      expect(document.activeElement).toBe(document.body);

      // 2. While call #2 is pending, a newer filter load (call #3) starts without moving focus (e.g. pointer click).
      await wrapper.get('.cefr-pill[data-cefr="B1"]').trigger('click');
      resolveCall2!(jsonResponse({detail: 'aborted'}, 500));
      resolveCall2 = null;
      await flushPromises();
      await nextTick();

      // 3. Call #3 succeeds, then much later call #4 fails and renders a new Retry button while focus is on body.
      resolveCall3!(jsonResponse({data: FLASHCARD_WORDS, meta: {dataset_version: 20}}));
      resolveCall3 = null;
      await flushPromises();
      await nextTick();
      expect(wrapper.find('.headword').text()).toBe('resilience');

      await wrapper.get('.cefr-pill[data-cefr="C1"]').trigger('click');
      await flushPromises();
      await nextTick();
      const laterRetryBtn = wrapper.get<HTMLButtonElement>('.empty-state-card button');
      // Because wordsRetryFocus was cancelled on the superseded early return, it must NOT steal focus later.
      expect(document.activeElement).not.toBe(laterRetryBtn.element);
    } finally {
      wrapper.unmount();
      scope.stop();
    }
  });

  it('disarms flashcardFocus and restores visible focus when a flashcard gives way to error/empty or typing leaves Flashcards', async () => {
    let mode: 'ok' | 'error' | 'empty' = 'ok';
    let resolveSlow: ((resp: Response) => void) | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) => {
        const url = String(input);
        if (url.startsWith('/api/v1/words/random')) {
          if (mode === 'error') {
            return Promise.resolve(jsonResponse({detail: 'boom'}, 500));
          }
          if (mode === 'empty') {
            return Promise.resolve(jsonResponse({data: [], meta: {dataset_version: 20}}));
          }
          if (url.includes('cefr=A2')) {
            return new Promise<Response>((resolve) => {
              resolveSlow = resolve;
            });
          }
          return Promise.resolve(jsonResponse({data: FLASHCARD_WORDS, meta: {dataset_version: 20}}));
        }
        if (url.startsWith('/api/v1/quotes/random')) {
          return Promise.resolve(jsonResponse({data: []}));
        }
        return Promise.resolve(jsonResponse({detail: 'not found'}, 404));
      }),
    );

    const scope: EffectScope = effectScope();
    const explore = scope.run(() => useExploreDeck())!;
    explore.ensureLoaded();
    const wrapper = mount(ExploreView, {
      props: {explore, availableTags: [], datasetVersion: 20},
      attachTo: document.body,
    });
    try {
      await flushPromises();
      await nextTick();

      // Switch to Flashcards mode.
      await wrapper.findAll('.explore-mode-seg [role="tab"]')[1]!.trigger('click');
      await nextTick();

      // 1. Focus inside flashcard -> filter load fails -> moves focus to Retry (not body) and disarms flashcardFocus.
      wrapper.get<HTMLButtonElement>('.flashcard-face-front .flashcard-hint-pill').element.focus();
      mode = 'error';
      await wrapper.get('.cefr-pill[data-cefr="B1"]').trigger('click');
      await flushPromises();
      await nextTick();
      const retryBtn = wrapper.get<HTMLButtonElement>('.empty-state-card button');
      expect(document.activeElement).toBe(retryBtn.element);

      // Recover via a pointer click (focus on body) -> flashcardFocus must NOT still be armed to grab focus.
      mode = 'ok';
      retryBtn.element.blur();
      expect(document.activeElement).toBe(document.body);
      await wrapper.get('.cefr-pill[data-cefr="B1"]').trigger('click');
      await flushPromises();
      await nextTick();
      expect(document.activeElement).not.toBe(
        wrapper.get<HTMLButtonElement>('.flashcard-face-front .flashcard-hint-pill').element,
      );

      // 2. Focus inside flashcard -> filter load returns empty -> moves focus to Reset filters (not body).
      wrapper.get<HTMLButtonElement>('.flashcard-face-front .flashcard-hint-pill').element.focus();
      mode = 'empty';
      await wrapper.get('.cefr-pill[data-cefr="C2"]').trigger('click');
      await flushPromises();
      await nextTick();
      const emptyResetBtn = wrapper.get<HTMLButtonElement>('.empty-state-card button');
      expect(document.activeElement).toBe(emptyResetBtn.element);

      // Recover back to a flashcard.
      mode = 'ok';
      await emptyResetBtn.trigger('click');
      await flushPromises();
      await nextTick();

      // 3. Focus inside flashcard -> slow load arms flashcardFocus -> typing/lookupQuery leaves Flashcards mode ->
      //    flashcardFocus must be cancelled so switching back to Flashcards later cannot steal focus.
      wrapper.get<HTMLButtonElement>('.flashcard-face-front .flashcard-hint-pill').element.focus();
      await wrapper.get('.cefr-pill[data-cefr="A2"]').trigger('click');
      await nextTick();
      // Typing / programmatic lookupQuery switches Explore back to lookup mode while load is in flight.
      explore.setLookupQuery('apple');
      await nextTick();
      expect(wrapper.findAll('.explore-mode-seg [role="tab"]')[0]!.attributes('aria-selected')).toBe(
        'true',
      );
      // Clear query, blur to body, switch back to Flashcards, and resolve the slow load -> must NOT steal focus!
      explore.setLookupQuery('');
      (document.activeElement as HTMLElement | null)?.blur?.();
      await wrapper.findAll('.explore-mode-seg [role="tab"]')[1]!.trigger('click');
      await nextTick();
      expect(document.activeElement).toBe(document.body);
      resolveSlow!(jsonResponse({data: FLASHCARD_WORDS, meta: {dataset_version: 20}}));
      resolveSlow = null;
      await flushPromises();
      await nextTick();
      expect(document.activeElement).not.toBe(
        wrapper.get<HTMLButtonElement>('.flashcard-face-front .flashcard-hint-pill').element,
      );
    } finally {
      wrapper.unmount();
      scope.stop();
    }
  });

  it('prevents held keys and duplicate in-flight requests on exact search, CEFR pills, and word retry while allowing a new lookup word immediately', async () => {
    let appleCalls = 0;
    let aprilCalls = 0;
    let appleSignal: AbortSignal | undefined;
    let resolveApple: ((resp: Response) => void) | null = null;
    let resolveApril: ((resp: Response) => void) | null = null;
    let randomUrls: string[] = [];
    let deferRandom = false;
    let resolveRandom: ((resp: Response) => void) | null = null;
    let failInitialRandom = false;

    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/v1/dictionary/apple.json')) {
          appleCalls += 1;
          appleSignal = init?.signal ?? undefined;
          return new Promise<Response>((resolve) => {
            resolveApple = resolve;
          });
        }
        if (url.startsWith('/api/v1/dictionary/april.json')) {
          aprilCalls += 1;
          return new Promise<Response>((resolve) => {
            resolveApril = resolve;
          });
        }
        if (url.startsWith('/api/v1/words/random')) {
          randomUrls.push(url);
          if (failInitialRandom) {
            return Promise.resolve(jsonResponse({detail: 'boom'}, 500));
          }
          if (deferRandom) {
            return new Promise<Response>((resolve) => {
              resolveRandom = resolve;
            });
          }
          return Promise.resolve(jsonResponse({data: FLASHCARD_WORDS, meta: {dataset_version: 20}}));
        }
        if (url.startsWith('/api/v1/quotes/random')) {
          return Promise.resolve(jsonResponse({data: []}));
        }
        return Promise.resolve(jsonResponse({detail: 'not found'}, 404));
      }),
    );

    const scope: EffectScope = effectScope();
    const explore = scope.run(() => useExploreDeck())!;
    explore.ensureLoaded();
    const wrapper = mount(ExploreView, {
      props: {explore, availableTags: [], datasetVersion: 20},
      attachTo: document.body,
    });
    try {
      await flushPromises();
      await nextTick();

      // 1. Exact search: held Enter in field & on button are suppressed; second submit for same in-flight word is ignored.
      const input = wrapper.get<HTMLInputElement>('.search-input');
      const submitBtn = wrapper.get<HTMLButtonElement>('.search-form button[type="submit"]');
      await input.setValue('apple');

      const repeatInputEnter = new KeyboardEvent('keydown', {
        key: 'Enter',
        repeat: true,
        cancelable: true,
      });
      input.element.dispatchEvent(repeatInputEnter);
      expect(repeatInputEnter.defaultPrevented).toBe(true);

      const repeatBtnEnter = new KeyboardEvent('keydown', {
        key: 'Enter',
        repeat: true,
        cancelable: true,
      });
      submitBtn.element.dispatchEvent(repeatBtnEnter);
      expect(repeatBtnEnter.defaultPrevented).toBe(true);

      await wrapper.find('.search-form').trigger('submit');
      await wrapper.find('.search-form').trigger('submit');
      await flushPromises();
      expect(appleCalls).toBe(1);
      expect(appleSignal?.aborted).toBe(false);

      // A new, different word while "apple" is still running aborts "apple" and starts immediately.
      explore.setLookupQuery('april');
      await wrapper.find('.search-form').trigger('submit');
      await flushPromises();
      expect(appleSignal?.aborted).toBe(true);
      expect(aprilCalls).toBe(1);

      resolveApril!(
        jsonResponse({data: {...FLASHCARD_WORDS[0]!, id: 501, word: 'april'}, meta: {dataset_version: 20}}),
      );
      resolveApple?.(jsonResponse({detail: 'aborted'}, 500));
      resolveApril = null;
      resolveApple = null;
      await flushPromises();
      await nextTick();
      expect(wrapper.find('.headword').text()).toBe('april');

      // 2. CEFR pills: held Enter/Space is prevented, and a second click on the active loading pill does not toggle/refetch.
      const b1Pill = wrapper.get<HTMLButtonElement>('.cefr-pill[data-cefr="B1"]');
      const repeatCefrEnter = new KeyboardEvent('keydown', {
        key: 'Enter',
        repeat: true,
        cancelable: true,
      });
      b1Pill.element.dispatchEvent(repeatCefrEnter);
      expect(repeatCefrEnter.defaultPrevented).toBe(true);

      const allPill = wrapper.get<HTMLButtonElement>('.explore-cefr-rail .cefr-pill');
      const repeatAllSpace = new KeyboardEvent('keydown', {
        key: ' ',
        repeat: true,
        cancelable: true,
      });
      allPill.element.dispatchEvent(repeatAllSpace);
      expect(repeatAllSpace.defaultPrevented).toBe(true);

      randomUrls = [];
      deferRandom = true;
      await b1Pill.trigger('click');
      await b1Pill.trigger('click');
      expect(randomUrls).toHaveLength(1);
      expect(randomUrls[0]).toContain('cefr=B1');

      resolveRandom!(jsonResponse({data: FLASHCARD_WORDS, meta: {dataset_version: 20}}));
      resolveRandom = null;
      deferRandom = false;
      await flushPromises();
      await nextTick();

      // After loading finishes, clicking B1 again still toggles it off back to All.
      randomUrls = [];
      await b1Pill.trigger('click');
      await flushPromises();
      expect(randomUrls).toHaveLength(1);
      expect(randomUrls[0]).not.toContain('cefr=');

      // 3. onRetryWords: a second click while loading does not fire a second request.
      failInitialRandom = true;
      await wrapper.get('.cefr-pill[data-cefr="C1"]').trigger('click');
      await flushPromises();
      await nextTick();
      failInitialRandom = false;
      deferRandom = true;
      randomUrls = [];

      const retryBtn = wrapper.get<HTMLButtonElement>('.empty-state-card button');
      // Dispatch two synchronous clicks before the error card unmounts.
      retryBtn.element.dispatchEvent(new MouseEvent('click', {bubbles: true}));
      retryBtn.element.dispatchEvent(new MouseEvent('click', {bubbles: true}));
      expect(randomUrls).toHaveLength(1);

      resolveRandom!(jsonResponse({data: FLASHCARD_WORDS, meta: {dataset_version: 20}}));
      resolveRandom = null;
      await flushPromises();
    } finally {
      wrapper.unmount();
      scope.stop();
    }
  });

  it('moves focus from Next word to Reset filters (or heading) when Next ends with an empty result, unless focus moved away', async () => {
    let phase: 'fail' | 'empty' | 'slow-empty' = 'fail';
    let resolveSlowEmpty: ((resp: Response) => void) | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) => {
        const url = String(input);
        if (url.startsWith('/api/v1/words/random')) {
          if (phase === 'fail') {
            return Promise.resolve(jsonResponse({detail: 'boom'}, 500));
          }
          if (phase === 'slow-empty') {
            return new Promise<Response>((resolve) => {
              resolveSlowEmpty = resolve;
            });
          }
          return Promise.resolve(jsonResponse({data: [], meta: {dataset_version: 20}}));
        }
        if (url.startsWith('/api/v1/quotes/random')) {
          return Promise.resolve(jsonResponse({data: []}));
        }
        return Promise.resolve(jsonResponse({detail: 'not found'}, 404));
      }),
    );

    const heading = document.createElement('h1');
    heading.tabIndex = -1;
    document.body.append(heading);

    const scope: EffectScope = effectScope();
    const explore = scope.run(() => useExploreDeck())!;
    explore.ensureLoaded();
    const wrapper = mount(ExploreView, {
      props: {explore, availableTags: [], datasetVersion: 20},
      global: {provide: {[PAGE_HEADING_REF_KEY as symbol]: ref<HTMLElement | null>(heading)}},
      attachTo: document.body,
    });
    try {
      await flushPromises();
      await nextTick();

      // 1. Active filter (B1) fails, then Next word returns empty -> Next disables and focus moves to Reset filters.
      await wrapper.get('.cefr-pill[data-cefr="B1"]').trigger('click');
      await flushPromises();
      await nextTick();
      phase = 'empty';
      const nextBtn = wrapper.get<HTMLButtonElement>('.deck-next-btn');
      nextBtn.element.focus();
      expect(document.activeElement).toBe(nextBtn.element);
      await nextBtn.trigger('click');
      await flushPromises();
      await nextTick();
      expect(nextBtn.element.disabled).toBe(true);
      const resetBtn = wrapper.get<HTMLButtonElement>('.empty-state-card button');
      expect(document.activeElement).toBe(resetBtn.element);

      // 2. No active filter: initial load fails, then Next returns empty -> Next disables and focus moves to heading.
      phase = 'fail';
      await resetBtn.trigger('click');
      await flushPromises();
      await nextTick();
      phase = 'empty';
      nextBtn.element.focus();
      await nextBtn.trigger('click');
      await flushPromises();
      await nextTick();
      expect(nextBtn.element.disabled).toBe(true);
      expect(wrapper.find('.empty-state-card button').exists()).toBe(false);
      expect(document.activeElement).toBe(heading);

      // 3. Reader tabs to a real neighbour (CEFR pill) while slow Next loads empty -> focus stays on the CEFR pill.
      phase = 'fail';
      await wrapper.get('.cefr-pill[data-cefr="C1"]').trigger('click');
      await flushPromises();
      await nextTick();
      phase = 'slow-empty';
      nextBtn.element.focus();
      await nextBtn.trigger('click');
      await nextTick();
      const allCefrPill = wrapper.get<HTMLButtonElement>('.explore-cefr-rail .cefr-pill').element;
      allCefrPill.focus();
      expect(document.activeElement).toBe(allCefrPill);

      resolveSlowEmpty!(jsonResponse({data: [], meta: {dataset_version: 20}}));
      resolveSlowEmpty = null;
      await flushPromises();
      await nextTick();
      expect(nextBtn.element.disabled).toBe(true);
      expect(document.activeElement).toBe(allCefrPill);
    } finally {
      wrapper.unmount();
      scope.stop();
      heading.remove();
    }
  });

  it('excludes aria-disabled quote refresh buttons from .quote-refresh-btn:hover rules in styles.css', () => {
    const nodeFs = (
      globalThis as unknown as {
        process?: {
          getBuiltinModule?: (id: string) => {readFileSync: (p: string, enc: string) => string};
        };
      }
    ).process?.getBuiltinModule?.('node:fs');
    const stylesCss = nodeFs!.readFileSync('src/styles.css', 'utf8');
    const hoverSelectors = Array.from(
      stylesCss.matchAll(/([^{}]*\.quote-refresh-btn:hover[^{},]*)(?=\s*[,{])/g),
      (m) => m[1]!.trim(),
    );
    expect(hoverSelectors.length).toBeGreaterThan(0);

    const enabledBtn = document.createElement('button');
    enabledBtn.className = 'btn btn-ghost btn-sm quote-refresh-btn';
    const busyBtn = document.createElement('button');
    busyBtn.className = 'btn btn-ghost btn-sm quote-refresh-btn';
    busyBtn.setAttribute('aria-disabled', 'true');
    const disabledBtn = document.createElement('button');
    disabledBtn.className = 'btn btn-ghost btn-sm quote-refresh-btn';
    disabledBtn.disabled = true;

    for (const sel of hoverSelectors) {
      // Strip descendant part (e.g. ` svg`) and `:hover` so we test the button part directly.
      const btnPart = sel.split(/\s+/).find((part) => part.includes('.quote-refresh-btn'))!;
      const withoutHover = btnPart.replace(/:hover/g, '');
      expect(enabledBtn.matches(withoutHover), `enabled should match ${sel}`).toBe(true);
      expect(busyBtn.matches(withoutHover), `aria-disabled should not match ${sel}`).toBe(false);
      expect(disabledBtn.matches(withoutHover), `disabled should not match ${sel}`).toBe(false);
    }
  });
});
