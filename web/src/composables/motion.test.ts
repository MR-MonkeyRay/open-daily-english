/**
 * @fileoverview Unit tests for shared reduced-motion and scroll helpers (`motion.ts`).
 */

import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  prefersReducedMotion,
  scrollElementIntoView,
  scrollToElementById,
} from './motion';

describe('motion composable', () => {
  const originalMatchMedia = window.matchMedia;

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('reads prefers-reduced-motion dynamically on each call', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn(() => ({matches: false})),
    });
    expect(prefersReducedMotion()).toBe(false);

    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((q: string) => ({matches: q === '(prefers-reduced-motion: reduce)'})),
    });
    expect(prefersReducedMotion()).toBe(true);
  });

  it('scrolls elements smoothly or instantly based on reduced-motion preference', () => {
    const el = document.createElement('section');
    el.id = 'target-section';
    const spy = vi.fn();
    Object.defineProperty(el, 'scrollIntoView', {configurable: true, value: spy});
    document.body.appendChild(el);

    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn(() => ({matches: false})),
    });
    scrollElementIntoView(el, {block: 'nearest'});
    expect(spy).toHaveBeenCalledWith({behavior: 'smooth', block: 'nearest'});

    spy.mockClear();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((q: string) => ({matches: q === '(prefers-reduced-motion: reduce)'})),
    });
    scrollToElementById('target-section');
    expect(spy).toHaveBeenCalledWith({behavior: 'auto', block: 'start'});

    // Safely ignores null/missing targets.
    expect(() => scrollElementIntoView(null)).not.toThrow();
    expect(() => scrollToElementById('missing-section')).not.toThrow();
  });
});
