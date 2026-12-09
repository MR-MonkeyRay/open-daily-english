/**
 * @fileoverview Unit tests for `chart_theme.ts`: CSS variable reads after nextTick,
 * theme switching, `prefers-reduced-motion` handling, and color alpha helper.
 */

import {effectScope, nextTick, ref} from 'vue';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {colorWithAlpha, useChartTheme} from './chart_theme';
import type {EffectiveTheme} from './theme';

describe('chart_theme composable', () => {
  const originalMatchMedia = window.matchMedia;

  afterEach(() => {
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.style.removeProperty('--accent-primary');
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
    vi.restoreAllMocks();
  });

  it('converts hex and rgb(a) colors with alpha', () => {
    expect(colorWithAlpha('#1b5e54', 0.25)).toBe('rgba(27, 94, 84, 0.25)');
    expect(colorWithAlpha('#abc', 0.5)).toBe('rgba(170, 187, 204, 0.5)');
    expect(colorWithAlpha('rgb(91, 181, 162)', 0.4)).toBe('rgba(91, 181, 162, 0.4)');
    expect(colorWithAlpha('rgba(91, 181, 162, 0.9)', 0.1)).toBe('rgba(91, 181, 162, 0.1)');
    expect(colorWithAlpha('currentColor', 0.5)).toBe('currentColor');
  });

  it('reads CSS variables after nextTick when effectiveTheme changes', async () => {
    document.documentElement.style.setProperty('--accent-primary', '#1b5e54');
    const themeRef = ref<EffectiveTheme>('light');

    const scope = effectScope();
    const state = scope.run(() => useChartTheme(themeRef))!;

    expect(state.tokens.value.isDark).toBe(false);
    expect(state.tokens.value.accentPrimary).toBe('#1b5e54');

    document.documentElement.style.setProperty('--accent-primary', '#5bb5a2');
    themeRef.value = 'dark';
    await nextTick();
    await nextTick();

    expect(state.tokens.value.isDark).toBe(true);
    expect(state.tokens.value.accentPrimary).toBe('#5bb5a2');

    scope.stop();
  });

  it('sets animation to false when prefers-reduced-motion: reduce matches', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        matches: query === '(prefers-reduced-motion: reduce)',
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    const scope = effectScope();
    const state = scope.run(() => useChartTheme(ref<EffectiveTheme>('light')))!;

    expect(state.reducedMotion.value).toBe(true);
    expect(state.animation.value).toBe(false);

    scope.stop();
  });

  it('preserves existing html[data-theme="dark"] without clobbering it when localStorage is empty', () => {
    document.documentElement.setAttribute('data-theme', 'dark');

    const scope = effectScope();
    const state = scope.run(() => useChartTheme())!;

    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(state.tokens.value.isDark).toBe(true);
    expect(state.tokens.value.inkSecondary).toBe('#adb8b3');

    scope.stop();
  });

  it('shares a single MutationObserver across concurrent callers without externalTheme and disconnects when all dispose', async () => {
    const observeSpies: Array<ReturnType<typeof vi.fn>> = [];
    const disconnectSpies: Array<ReturnType<typeof vi.fn>> = [];
    const callbacks: MutationCallback[] = [];

    class MockMutationObserver {
      observe = vi.fn();
      disconnect = vi.fn();
      takeRecords = vi.fn(() => []);
      constructor(cb: MutationCallback) {
        callbacks.push(cb);
        observeSpies.push(this.observe);
        disconnectSpies.push(this.disconnect);
      }
    }

    const originalObserver = globalThis.MutationObserver;
    vi.stubGlobal('MutationObserver', MockMutationObserver);
    try {
      const scopeA = effectScope();
      const scopeB = effectScope();
      const scopeC = effectScope();

      const stateA = scopeA.run(() => useChartTheme())!;
      const stateB = scopeB.run(() => useChartTheme())!;
      const stateC = scopeC.run(() => useChartTheme())!;

      expect(stateA).toBe(stateB);
      expect(stateB).toBe(stateC);
      expect(observeSpies).toHaveLength(1);
      expect(observeSpies[0]).toHaveBeenCalledTimes(1);

      // Mutating html[data-theme] updates all subscribers through the single shared observer.
      document.documentElement.setAttribute('data-theme', 'dark');
      callbacks[0]!([], {} as MutationObserver);
      await nextTick();
      await nextTick();
      expect(stateA.tokens.value.isDark).toBe(true);
      expect(stateC.tokens.value.isDark).toBe(true);

      // Stopping individual scopes keeps the shared observer alive until the last subscriber disposes.
      scopeA.stop();
      scopeB.stop();
      expect(disconnectSpies[0]).not.toHaveBeenCalled();

      scopeC.stop();
      expect(disconnectSpies[0]).toHaveBeenCalledTimes(1);

      // A subsequent caller creates a fresh shared scope.
      const scopeD = effectScope();
      const stateD = scopeD.run(() => useChartTheme())!;
      expect(stateD).not.toBe(stateA);
      expect(observeSpies).toHaveLength(2);
      scopeD.stop();
      expect(disconnectSpies[1]).toHaveBeenCalledTimes(1);
    } finally {
      vi.stubGlobal('MutationObserver', originalObserver);
    }
  });
});
