/**
 * @fileoverview Unit tests for shared reduced-motion, scroll, WAAPI, FLIP glider,
 * verb kinetics, and rAF number-roll helpers (`motion.ts`).
 */

import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  animateNumberRoll,
  playWAAPI,
  prefersReducedMotion,
  pulseVerbIcon,
  scrollElementIntoView,
  scrollToElementById,
  syncGliderTrack,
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

    expect(() => scrollElementIntoView(null)).not.toThrow();
    expect(() => scrollToElementById('missing-section')).not.toThrow();
  });

  it('cancels superseded WAAPI animations on the same element and skips under reduced motion', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn(() => ({matches: false})),
    });
    const el = document.createElement('button');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    el.appendChild(svg);

    const cancelFirst = vi.fn();
    const cancelSecond = vi.fn();
    let callCount = 0;
    Object.defineProperty(svg, 'animate', {
      configurable: true,
      value: vi.fn(() => {
        callCount += 1;
        return {
          cancel: callCount === 1 ? cancelFirst : cancelSecond,
          onfinish: null,
          oncancel: null,
        } as unknown as Animation;
      }),
    });

    pulseVerbIcon(el, 'spin-cw');
    expect(callCount).toBe(1);
    expect(cancelFirst).not.toHaveBeenCalled();

    pulseVerbIcon(el, 'riffle');
    expect(cancelFirst).toHaveBeenCalledTimes(1);
    expect(callCount).toBe(2);

    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((q: string) => ({matches: q === '(prefers-reduced-motion: reduce)'})),
    });
    expect(playWAAPI(svg, [{opacity: 0}, {opacity: 1}], {duration: 150})).toBeNull();
    expect(cancelSecond).toHaveBeenCalledTimes(1);
  });

  it('positions horizontal and vertical FLIP gliders and jumps counter rolls under reduced motion', () => {
    const track = document.createElement('div');
    const glider = document.createElement('span');
    const item = document.createElement('button');
    Object.defineProperty(item, 'offsetLeft', {configurable: true, value: 84});
    Object.defineProperty(item, 'offsetWidth', {configurable: true, value: 72});
    Object.defineProperty(item, 'offsetTop', {configurable: true, value: 36});
    Object.defineProperty(item, 'offsetHeight', {configurable: true, value: 32});

    syncGliderTrack(track, glider, item, 'x');
    expect(track.dataset.gliderReady).toBe('1');
    expect(glider.style.width).toBe('72px');
    expect(glider.style.transform).toMatch(/^translate3d\(84px,\s*0(?:px)?,\s*0(?:px)?\)$/);
    expect(glider.style.opacity).toBe('1');

    syncGliderTrack(track, glider, item, 'y');
    expect(glider.style.height).toBe('32px');
    expect(glider.style.transform).toMatch(/^translate3d\(0(?:px)?,\s*36px,\s*0(?:px)?\)$/);

    syncGliderTrack(track, glider, null, 'x');
    expect(glider.style.opacity).toBe('0');

    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((q: string) => ({matches: q === '(prefers-reduced-motion: reduce)'})),
    });
    const values: number[] = [];
    const cancel = animateNumberRoll(0, 1240, (val) => values.push(val), 400);
    expect(values).toEqual([1240]);
    expect(() => cancel()).not.toThrow();
  });

  it('uses sub-pixel bounding rects when available and avoids snapping in-flight glides on unchanged targets', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn(() => ({matches: false})),
    });
    const track = document.createElement('nav');
    const glider = document.createElement('span');
    const firstBtn = document.createElement('button');
    const secondBtn = document.createElement('button');

    Object.defineProperty(track, 'clientLeft', {configurable: true, value: 1});
    Object.defineProperty(track, 'scrollLeft', {configurable: true, value: 0});
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({
      left: 100.25,
      top: 12,
      width: 420,
      height: 38,
    } as DOMRect);
    vi.spyOn(firstBtn, 'getBoundingClientRect').mockReturnValue({
      left: 104.25,
      top: 15,
      width: 74.38,
      height: 32,
    } as DOMRect);
    vi.spyOn(secondBtn, 'getBoundingClientRect').mockReturnValue({
      left: 181.63,
      top: 15,
      width: 82.64,
      height: 32,
    } as DOMRect);

    // Initial sync snaps cleanly without leaving .is-instant behind.
    syncGliderTrack(track, glider, firstBtn, 'x', {animate: false});
    expect(glider.style.width).toBe('74.38px');
    expect(glider.style.transform).toMatch(/^translate3d\(3px,\s*0(?:px)?,\s*0(?:px)?\)$/);

    // Subsequent selection animates smoothly to fractional sub-pixel target.
    syncGliderTrack(track, glider, secondBtn, 'x', {animate: true});
    expect(glider.style.width).toBe('82.64px');
    expect(glider.style.transform).toMatch(/^translate3d\(80\.38px,\s*0(?:px)?,\s*0(?:px)?\)$/);

    // Redundant ResizeObserver sync with unchanged coordinates must not toggle .is-instant.
    const addSpy = vi.spyOn(glider.classList, 'add');
    syncGliderTrack(track, glider, secondBtn, 'x', {animate: false});
    expect(addSpy).not.toHaveBeenCalledWith('is-instant');
  });

  it('normalizes bounding-rect coordinates against ancestor CSS scale transforms (e.g. modal enter scale 0.975)', () => {
    const track = document.createElement('div');
    const glider = document.createElement('span');
    const btn = document.createElement('button');

    const scale = 0.975;
    Object.defineProperty(track, 'clientLeft', {configurable: true, value: 1});
    Object.defineProperty(track, 'scrollLeft', {configurable: true, value: 0});
    Object.defineProperty(track, 'offsetWidth', {configurable: true, value: 108});
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({
      left: 200,
      top: 50,
      width: 108 * scale,
      height: 36 * scale,
    } as DOMRect);
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue({
      left: 200 + 4 * scale,
      top: 50 + 4 * scale,
      width: 50 * scale,
      height: 28 * scale,
    } as DOMRect);

    syncGliderTrack(track, glider, btn, 'x', {animate: false});
    expect(glider.style.width).toBe('50px');
    expect(glider.style.transform).toMatch(/^translate3d\(3px,\s*0(?:px)?,\s*0(?:px)?\)$/);
  });
});
