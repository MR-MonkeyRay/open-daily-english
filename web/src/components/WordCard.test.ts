/**
 * @fileoverview Unit tests for `WordCard.vue`, focusing on CEFR provenance indicators.
 */

import {mount} from '@vue/test-utils';
import {beforeEach, describe, expect, it} from 'vitest';
import {initLocalePreference, LOCALE_STORAGE_KEY} from '../composables/i18n';
import type {LexicalWord} from '../types';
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
    expect(badge.attributes('title')).toBe(
      '等级根据词频、柯林斯星级和考试标签推断，非官方标注',
    );
    expect(badge.find('.sr-only').text()).toContain(
      '等级根据词频、柯林斯星级和考试标签推断，非官方标注',
    );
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
});
