/**
 * @fileoverview Unit tests for browser-adaptive i18n composable (`i18n.ts`).
 */

import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {
  detectBrowserLocale,
  initLocalePreference,
  LOCALE_STORAGE_KEY,
  setLocale,
  toggleLocale,
  useI18n,
  type MessageKey,
} from './i18n';

describe('i18n composable', () => {
  const originalLanguages = navigator.languages;
  const originalLanguage = navigator.language;

  function mockNavigatorLanguages(langs: string[], primary = langs[0] ?? ''): void {
    Object.defineProperty(navigator, 'languages', {
      configurable: true,
      value: langs,
    });
    Object.defineProperty(navigator, 'language', {
      configurable: true,
      value: primary,
    });
  }

  beforeEach(() => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    document.documentElement.lang = '';
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'languages', {
      configurable: true,
      value: originalLanguages,
    });
    Object.defineProperty(navigator, 'language', {
      configurable: true,
      value: originalLanguage,
    });
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    initLocalePreference();
  });

  it('auto-detects zh-CN for Chinese browser locales (zh-CN, zh-TW, zh-Hans)', () => {
    mockNavigatorLanguages(['zh-CN', 'en-US']);
    expect(detectBrowserLocale()).toBe('zh-CN');
    expect(initLocalePreference()).toBe('zh-CN');
    expect(document.documentElement.lang).toBe('zh-CN');

    mockNavigatorLanguages(['zh-TW']);
    expect(detectBrowserLocale()).toBe('zh-CN');

    mockNavigatorLanguages(['zh-Hans']);
    expect(detectBrowserLocale()).toBe('zh-CN');
  });

  it('auto-detects en for English and other non-Chinese browser locales', () => {
    mockNavigatorLanguages(['en-US', 'en']);
    expect(detectBrowserLocale()).toBe('en');
    expect(initLocalePreference()).toBe('en');
    expect(document.documentElement.lang).toBe('en');

    mockNavigatorLanguages(['fr-FR', 'en-GB']);
    expect(detectBrowserLocale()).toBe('en');
  });

  it('toggles locale, persists to localStorage, and interpolates parameters', () => {
    mockNavigatorLanguages(['zh-CN']);
    initLocalePreference();
    const {locale, t} = useI18n();

    expect(locale.value).toBe('zh-CN');
    expect(t('nav.today')).toBe('今日');
    expect(t('explore.notFound', {query: 'xyz'})).toBe('未找到 “xyz”');

    toggleLocale();
    expect(locale.value).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');
    expect(t('nav.today')).toBe('Today');
    expect(t('explore.notFound', {query: 'xyz'})).toBe('Word “xyz” not found');

    // Stored preference overrides browser language on reload
    mockNavigatorLanguages(['zh-CN']);
    expect(initLocalePreference()).toBe('en');

    // Resetting back to auto clears storage and follows browser again
    setLocale('auto');
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
    expect(locale.value).toBe('zh-CN');
  });

  it('defines only the three quote category labels in both languages', () => {
    const {t} = useI18n();
    const obsoleteKeys = [
      'stats.quoteCat.wisdom',
      'stats.quoteCat.learning',
      'stats.quoteCat.perseverance',
      'stats.quoteCat.literature',
      'stats.quoteCat.curiosity',
      'stats.quoteCat.life',
      'stats.quoteCat.time',
      'stats.quoteCat.courage',
      'stats.quoteCat.science',
    ];

    setLocale('zh-CN');
    expect(t('stats.quoteCat.quote')).toBe('名言');
    expect(t('stats.quoteCat.proverb')).toBe('谚语');
    expect(t('stats.quoteCat.idiom')).toBe('成语');
    for (const key of obsoleteKeys) {
      expect(t(key as unknown as MessageKey)).toBe(key);
    }

    setLocale('en');
    expect(t('stats.quoteCat.quote')).toBe('Quote');
    expect(t('stats.quoteCat.proverb')).toBe('Proverb');
    expect(t('stats.quoteCat.idiom')).toBe('Idiom');
    for (const key of obsoleteKeys) {
      expect(t(key as unknown as MessageKey)).toBe(key);
    }
  });

  it('inserts replacement values containing $-patterns literally without interpretation', () => {
    mockNavigatorLanguages(['zh-CN']);
    initLocalePreference();
    const {t} = useI18n();

    expect(t('quiz.wrongBook.confirmDeletePrompt', {word: 'A$&B'})).toBe(
      '确定从错题本删除「A$&B」？',
    );
    expect(t('explore.notFound', {query: '$1$$$`$\''})).toBe('未找到 “$1$$$`$\'”');

    setLocale('en');
    expect(t('quiz.wrongBook.confirmDeletePrompt', {word: 'A$&B'})).toBe(
      'Remove "A$&B" from your wrong book?',
    );
  });
});
