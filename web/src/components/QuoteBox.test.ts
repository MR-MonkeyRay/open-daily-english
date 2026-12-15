/**
 * @fileoverview Unit tests for `QuoteBox.vue`, focusing on source attribution tooltips.
 */

import {mount} from '@vue/test-utils';
import {describe, expect, it} from 'vitest';
import type {BilingualQuote} from '../types';
import QuoteBox from './QuoteBox.vue';

function makeQuote(overrides: Partial<BilingualQuote> = {}): BilingualQuote {
  return {
    en: 'Is it not pleasant to learn with a constant perseverance and application?',
    zh: '学而时习之，不亦说乎？',
    author: 'Confucius',
    category: 'quote',
    source: 'classics',
    attribution: 'Analects 1.1 · tr. James Legge via Standard Ebooks · zh: chinese-poetry (MIT)',
    license: 'MIT',
    ...overrides,
  };
}

describe('QuoteBox.vue', () => {
  it('uses record attribution as tooltip without duplicating license and keeps visible source', () => {
    const attribution =
      'Analects 1.1 · tr. James Legge via Standard Ebooks · zh: chinese-poetry (MIT)';
    const wrapper = mount(QuoteBox, {
      props: {
        quote: makeQuote({source: 'classics', attribution, license: 'MIT'}),
      },
    });

    const source = wrapper.get('.quote-source');
    expect(source.text()).toBe('classics');
    expect(source.attributes('title')).toBe(attribution);
    wrapper.unmount();
  });

  it('falls back to "source · license" when attribution is empty or whitespace', () => {
    for (const attribution of ['', '   ']) {
      const wrapper = mount(QuoteBox, {
        props: {
          quote: makeQuote({source: 'wikiquote', attribution, license: 'CC-BY-SA-4.0'}),
        },
      });

      const source = wrapper.get('.quote-source');
      expect(source.text()).toBe('wikiquote');
      expect(source.attributes('title')).toBe('wikiquote · CC-BY-SA-4.0');
      wrapper.unmount();
    }
  });

  it('falls back to source alone when both attribution and license are empty', () => {
    const wrapper = mount(QuoteBox, {
      props: {
        quote: makeQuote({source: 'curated', attribution: '', license: ''}),
      },
    });

    const source = wrapper.get('.quote-source');
    expect(source.text()).toBe('curated');
    expect(source.attributes('title')).toBe('curated');
    wrapper.unmount();
  });
});
