/**
 * @fileoverview Unit tests for `WordCard.vue`, focusing on CEFR provenance indicators.
 */

import {mount} from '@vue/test-utils';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {initLocalePreference, LOCALE_STORAGE_KEY, setLocale} from '../composables/i18n';
import {
  QUIZ_STORAGE_KEYS,
  resetSharedQuizStorage,
  useQuizStorage,
} from '../composables/quiz_storage';
import type {LexicalWord} from '../types';
import QueueToggleButton from './QueueToggleButton.vue';
import WordCard from './WordCard.vue';

function makeWord(overrides: Partial<LexicalWord> = {}): LexicalWord {
  return {
    id: 1,
    word: 'resilient',
    cefr: 'B2',
    senses: [{pos: 'adj', zh: '坚韧的', en: 'able to recover quickly'}],
    ...overrides,
  };
}

describe('WordCard.vue', () => {
  beforeEach(() => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    Object.defineProperty(navigator, 'languages', {configurable: true, value: ['zh-CN']});
    Object.defineProperty(navigator, 'language', {configurable: true, value: 'zh-CN'});
    initLocalePreference();
  });

  it('marks inferred CEFR levels visibly with tooltip and screen-reader explanation', () => {
    const wrapper = mount(WordCard, {
      props: {
        word: makeWord({cefr: 'B1', cefr_source: 'inferred'}),
      },
    });

    const badge = wrapper.find('.meta-badge-cefr-inferred');
    expect(badge.exists()).toBe(true);
    expect(wrapper.find('.meta-badge-cefr').exists()).toBe(false);
    expect(badge.text()).toContain('CEFR B1 · 推断');
    expect(badge.attributes('title')).toBe('推断等级，非官方标注');
    expect(badge.find('.sr-only').text()).toContain('推断等级，非官方标注');
    wrapper.unmount();
  });

  it('adds source titles for official and curated CEFR levels without inferred marker', () => {
    const cases: Array<{source: 'cefrj' | 'octanove' | 'curated'; title: string}> = [
      {source: 'cefrj', title: 'CEFR-J 词表'},
      {source: 'octanove', title: 'Octanove C1/C2 词表'},
      {source: 'curated', title: '人工标注'},
    ];

    for (const tc of cases) {
      const wrapper = mount(WordCard, {
        props: {
          word: makeWord({cefr: 'C1', cefr_source: tc.source}),
        },
      });

      const badge = wrapper.find('.meta-badge-cefr');
      expect(badge.exists()).toBe(true);
      expect(wrapper.find('.meta-badge-cefr-inferred').exists()).toBe(false);
      expect(badge.text()).toBe('CEFR C1');
      expect(badge.attributes('title')).toBe(tc.title);
      expect(badge.find('.sr-only').exists()).toBe(false);
      wrapper.unmount();
    }
  });

  it('localizes exam chips, including both Kaoyan codes, and keeps unknown tags uppercase', async () => {
    const wrapper = mount(WordCard, {
      props: {word: makeWord({tags: ['zk', 'gk', 'cet4', 'cet6', 'kaoyan', 'ky', 'ielts', 'custom']})},
    });
    const labels = () => wrapper.findAll('.meta-stamp').map((stamp) => stamp.text());
    expect(labels()).toEqual(['中考', '高考', '四级', '六级', '考研', 'IELTS', 'CUSTOM']);
    setLocale('en');
    await wrapper.vm.$nextTick();
    expect(labels()).toEqual(['Zhongkao', 'Gaokao', 'CET-4', 'CET-6', 'Kaoyan', 'IELTS', 'CUSTOM']);
    wrapper.unmount();
  });

  describe('pronunciation', () => {
    interface FakeUtterance {
      text: string;
      lang: string;
      rate: number;
      onend: (() => void) | null;
      onerror: (() => void) | null;
    }
    const spoken: FakeUtterance[] = [];
    const cancelSpy = vi.fn();
    const originalSpeech = Object.getOwnPropertyDescriptor(window, 'speechSynthesis');

    beforeEach(() => {
      spoken.length = 0;
      cancelSpy.mockClear();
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
        value: {speak: (u: FakeUtterance) => spoken.push(u), cancel: cancelSpy},
      });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      if (originalSpeech) {
        Object.defineProperty(window, 'speechSynthesis', originalSpeech);
      } else {
        Reflect.deleteProperty(window, 'speechSynthesis');
      }
    });

    it('keeps the new accent highlighted when the cancelled utterance reports a late error', async () => {
      const wrapper = mount(WordCard, {
        props: {word: makeWord({ipa: {uk: '/rɪˈzɪl.i.ənt/', us: '/rɪˈzɪl.jənt/'}})},
      });
      const [ukBtn, usBtn] = wrapper.findAll('.ipa-btn');
      await ukBtn!.trigger('click');
      await usBtn!.trigger('click');
      expect(spoken).toHaveLength(2);

      // speechSynthesis.cancel() reports `interrupted` on the first utterance afterwards.
      spoken[0]!.onerror?.();
      await wrapper.vm.$nextTick();
      expect(usBtn!.classes()).toContain('is-speaking');
      expect(ukBtn!.classes()).not.toContain('is-speaking');

      spoken[1]!.onend?.();
      await wrapper.vm.$nextTick();
      expect(usBtn!.classes()).not.toContain('is-speaking');
      wrapper.unmount();
    });

    it('stops speaking when the card unmounts mid-utterance', async () => {
      const wrapper = mount(WordCard, {
        props: {word: makeWord({ipa: {uk: '/a/', us: '/b/'}})},
      });
      await wrapper.find('.ipa-btn').trigger('click');
      cancelSpy.mockClear();
      wrapper.unmount();
      expect(cancelSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps the CEFR badge unchanged when cefr_source is absent', () => {
    const wrapper = mount(WordCard, {
      props: {
        word: makeWord({cefr: 'C2'}),
      },
    });

    const badge = wrapper.find('.meta-badge-cefr');
    expect(badge.exists()).toBe(true);
    expect(badge.text()).toBe('CEFR C2');
    expect(badge.attributes('title')).toBeUndefined();
    expect(badge.find('.sr-only').exists()).toBe(false);
    wrapper.unmount();
  });

  it('clamps HelpTip provenance popover horizontally within narrow mobile viewports', async () => {
    const origInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', {configurable: true, value: 360});
    const offsetWidthSpy = vi
      .spyOn(HTMLElement.prototype, 'offsetWidth', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('help-tip-popover') ? 220 : 20;
      });
    try {
      const wrapper = mount(WordCard, {
        attachTo: document.body,
        props: {word: makeWord({cefr: 'B2', cefr_source: 'curated'})},
      });
      const wrapEl = wrapper.find('.help-tip-wrap').element as HTMLElement;
      const btnEl = wrapper.find('.help-tip-btn').element as HTMLElement;
      vi.spyOn(wrapEl, 'getBoundingClientRect').mockReturnValue({
        x: 260, y: 80, left: 260, right: 280, top: 80, bottom: 100, width: 20, height: 20,
        toJSON: () => ({}),
      });
      vi.spyOn(btnEl, 'getBoundingClientRect').mockReturnValue({
        x: 260, y: 80, left: 260, right: 280, top: 80, bottom: 100, width: 20, height: 20,
        toJSON: () => ({}),
      });

      await wrapper.find('.help-tip-btn').trigger('click');
      await wrapper.vm.$nextTick();

      const openedPop = wrapper.find('.help-tip-popover').element as HTMLElement;
      // 260 + 220 = 480 > 360 - 12 (348), so shiftX should be -132px
      expect(openedPop.style.getPropertyValue('--help-shift-x')).toBe('-132px');
      expect(openedPop.style.transformOrigin).toBe('142px top');
      wrapper.unmount();
    } finally {
      offsetWidthSpy.mockRestore();
      Object.defineProperty(window, 'innerWidth', {configurable: true, value: origInnerWidth});
    }
  });

  it('exposes aria-controls and aria-describedby on HelpTip only while open and consumes Escape for one layer', async () => {
    const wrapper = mount(WordCard, {
      attachTo: document.body,
      props: {word: makeWord({cefr: 'B2', cefr_source: 'curated'})},
    });
    const windowEscapeSpy = vi.fn();
    window.addEventListener('keydown', windowEscapeSpy);
    try {
      const btn = wrapper.find('.help-tip-btn');
      // Closed: no dangling aria-controls or aria-describedby references.
      expect(btn.attributes('aria-expanded')).toBe('false');
      expect(btn.attributes('aria-controls')).toBeUndefined();
      expect(btn.attributes('aria-describedby')).toBeUndefined();
      expect(wrapper.find('.help-tip-popover').exists()).toBe(false);

      // Open: aria-controls and aria-describedby both point to the rendered tooltip element.
      await btn.trigger('click');
      await wrapper.vm.$nextTick();
      const pop = wrapper.find('.help-tip-popover');
      expect(pop.exists()).toBe(true);
      const popId = pop.attributes('id');
      expect(popId).toBeTruthy();
      expect(btn.attributes('aria-expanded')).toBe('true');
      expect(btn.attributes('aria-controls')).toBe(popId);
      expect(btn.attributes('aria-describedby')).toBe(popId);

      // Escape closes the tip, prevents default, and stops before reaching outer window layers.
      const esc = new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true});
      btn.element.dispatchEvent(esc);
      await wrapper.vm.$nextTick();
      expect(esc.defaultPrevented).toBe(true);
      expect(windowEscapeSpy).not.toHaveBeenCalled();
      expect(wrapper.find('.help-tip-popover').exists()).toBe(false);
      expect(btn.attributes('aria-controls')).toBeUndefined();
      expect(btn.attributes('aria-describedby')).toBeUndefined();
      expect(document.activeElement).toBe(btn.element);
    } finally {
      window.removeEventListener('keydown', windowEscapeSpy);
      wrapper.unmount();
    }
  });

  it('uses an own-property lookup in QueueToggleButton so prototype keys like constructor are not treated as queued', async () => {
    window.localStorage.removeItem(QUIZ_STORAGE_KEYS.wrongBook);
    resetSharedQuizStorage();
    const wrapper = mount(QueueToggleButton, {
      props: {
        word: makeWord({id: 99, word: 'constructor'}),
      },
    });
    try {
      const btn = wrapper.find('.btn-queue-morph');
      expect(btn.attributes('aria-pressed')).toBe('false');
      expect(btn.classes()).not.toContain('is-queued');

      await btn.trigger('click');
      await wrapper.vm.$nextTick();
      expect(btn.attributes('aria-pressed')).toBe('true');
      expect(btn.classes()).toContain('is-queued');
      expect(
        Object.prototype.hasOwnProperty.call(
          useQuizStorage().wrongBook.value.entries,
          'constructor',
        ),
      ).toBe(true);

      await btn.trigger('click');
      await wrapper.vm.$nextTick();
      expect(btn.attributes('aria-pressed')).toBe('false');
      expect(btn.classes()).not.toContain('is-queued');
      expect(
        Object.prototype.hasOwnProperty.call(
          useQuizStorage().wrongBook.value.entries,
          'constructor',
        ),
      ).toBe(false);
    } finally {
      wrapper.unmount();
      resetSharedQuizStorage();
      window.localStorage.removeItem(QUIZ_STORAGE_KEYS.wrongBook);
    }
  });

  it('surfaces unsaved memory and readonly status at QueueToggleButton in both locales while leaving persistent mode unchanged', async () => {
    window.localStorage.clear();
    resetSharedQuizStorage();

    // 1. Normal persistent mode looks and reads unchanged (no title, no is-unsaved).
    const persistentWrapper = mount(QueueToggleButton, {
      props: {word: makeWord({id: 101, word: 'harbor'})},
    });
    const setSpy = vi.spyOn(Storage.prototype, 'setItem');
    try {
      const btn = persistentWrapper.find('.btn-queue-morph');
      expect(btn.text()).toBe('待练');
      expect(btn.attributes('title')).toBeUndefined();
      expect(btn.classes()).not.toContain('is-unsaved');

      await btn.trigger('click');
      await persistentWrapper.vm.$nextTick();
      expect(btn.text()).toBe('已待练');
      expect(btn.attributes('title')).toBeUndefined();
      expect(btn.attributes('aria-label')).toBe('将 harbor 移出待练本');
      expect(btn.classes()).not.toContain('is-unsaved');

      setLocale('en');
      await persistentWrapper.vm.$nextTick();
      expect(btn.text()).toBe('Queued');
      expect(btn.attributes('title')).toBeUndefined();
      expect(btn.attributes('aria-label')).toBe('Remove harbor from practice queue');
      setLocale('zh-CN');
      await persistentWrapper.vm.$nextTick();
    } finally {
      persistentWrapper.unmount();
      setSpy.mockRestore();
    }

    // 2. When saving fails (QuotaExceededError) on click, button switches to unsaved label, warning class, title, and aria-label.
    window.localStorage.clear();
    resetSharedQuizStorage();
    const failSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    const memWrapper = mount(QueueToggleButton, {
      props: {word: makeWord({id: 102, word: 'meadow'})},
    });
    try {
      const btn = memWrapper.find('.btn-queue-morph');
      expect(btn.text()).toBe('待练');
      expect(btn.attributes('title')).toBeUndefined();

      await btn.trigger('click');
      await memWrapper.vm.$nextTick();
      expect(btn.classes()).toContain('is-queued');
      expect(btn.classes()).toContain('is-unsaved');
      expect(btn.text()).toBe('未保存');
      expect(btn.attributes('title')).toContain('刷新页面后会丢失');
      expect(btn.attributes('aria-label')).toContain('刷新后会丢失');

      setLocale('en');
      await memWrapper.vm.$nextTick();
      expect(btn.text()).toBe('Unsaved');
      expect(btn.attributes('title')).toContain('lost on reload');
      expect(btn.attributes('aria-label')).toContain('lost on reload');

      // Readonly mode also shows the newer-version warning in title.
      memWrapper.unmount();
      failSpy.mockRestore();
      window.localStorage.setItem(
        QUIZ_STORAGE_KEYS.prefs,
        JSON.stringify({schemaVersion: 99, updatedAt: '2027-01-01T00:00:00.000Z', data: {}}),
      );
      resetSharedQuizStorage();
      const roWrapper = mount(QueueToggleButton, {
        props: {word: makeWord({id: 103, word: 'lantern'})},
      });
      try {
        const roBtn = roWrapper.find('.btn-queue-morph');
        expect(roBtn.attributes('title')).toContain('newer version');
        await roBtn.trigger('click');
        await roWrapper.vm.$nextTick();
        expect(roBtn.text()).toBe('Unsaved');
        expect(roBtn.classes()).toContain('is-unsaved');
        setLocale('zh-CN');
        await roWrapper.vm.$nextTick();
        expect(roBtn.text()).toBe('未保存');
        expect(roBtn.attributes('title')).toContain('更新版本');
      } finally {
        roWrapper.unmount();
      }
    } finally {
      failSpy.mockRestore();
      resetSharedQuizStorage();
      window.localStorage.clear();
    }
  });
});
