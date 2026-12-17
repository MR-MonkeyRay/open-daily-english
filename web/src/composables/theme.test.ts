/**
 * @fileoverview Unit tests for `theme.ts`: stored/system theme preference,
 * `prefers-color-scheme` MediaQueryList change events, `toggleTheme` persistence,
 * circular View Transition reveal with reduced-motion fallback, and `<meta name="theme-color">` synchronization.
 */

import {mount} from '@vue/test-utils';
import {defineComponent, nextTick} from 'vue';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {
  initThemePreference,
  THEME_STORAGE_KEY,
  useTheme,
  type ThemeController,
} from './theme';

interface MockMediaQuery {
  matches: boolean;
  media: string;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
  dispatchChange: (matches: boolean) => void;
}

function installDarkMediaQuery(initialMatches: boolean, reducedMotion = false): MockMediaQuery {
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const mql: MockMediaQuery = {
    matches: initialMatches,
    media: '(prefers-color-scheme: dark)',
    addEventListener: vi.fn((type: string, cb: (event: MediaQueryListEvent) => void) => {
      if (type === 'change') {
        listeners.add(cb);
      }
    }),
    removeEventListener: vi.fn((type: string, cb: (event: MediaQueryListEvent) => void) => {
      if (type === 'change') {
        listeners.delete(cb);
      }
    }),
    dispatchChange(matches: boolean) {
      mql.matches = matches;
      const event = {matches, media: mql.media} as MediaQueryListEvent;
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
  };

  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => {
      if (query === '(prefers-reduced-motion: reduce)') {
        return {
          matches: reducedMotion,
          media: query,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        };
      }
      return mql;
    }),
  });
  return mql;
}

function mountThemeHost(): {
  controller: ThemeController;
  unmount: () => void;
} {
  let controller!: ThemeController;
  const Host = defineComponent({
    setup() {
      controller = useTheme();
      return () => null;
    },
  });
  const wrapper = mount(Host);
  return {
    controller,
    unmount: () => wrapper.unmount(),
  };
}

describe('theme composable', () => {
  const originalMatchMedia = window.matchMedia;
  const addedMetas: HTMLMetaElement[] = [];

  function appendThemeColorMeta(content: string, media: string): HTMLMetaElement {
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    meta.content = content;
    meta.media = media;
    document.head.appendChild(meta);
    addedMetas.push(meta);
    return meta;
  }

  beforeEach(() => {
    window.localStorage.removeItem(THEME_STORAGE_KEY);
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.classList.remove('is-theme-vt');
    document.documentElement.style.removeProperty('--bg-canvas');
  });

  afterEach(() => {
    for (const meta of addedMetas.splice(0)) {
      meta.remove();
    }
    window.localStorage.removeItem(THEME_STORAGE_KEY);
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.classList.remove('is-theme-vt');
    document.documentElement.style.removeProperty('--bg-canvas');
    Reflect.deleteProperty(document, 'startViewTransition');
    Reflect.deleteProperty(document.documentElement, 'animate');
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
    vi.restoreAllMocks();
  });

  it('tracks prefers-color-scheme changes while on system preference and removes listener on unmount', async () => {
    const mql = installDarkMediaQuery(false);
    const {controller, unmount} = mountThemeHost();

    expect(controller.preference.value).toBe('system');
    expect(controller.effectiveTheme.value).toBe('light');
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();
    expect(mql.addEventListener).toHaveBeenCalledWith('change', expect.any(Function));

    mql.dispatchChange(true);
    await nextTick();
    expect(controller.preference.value).toBe('system');
    expect(controller.effectiveTheme.value).toBe('dark');

    mql.dispatchChange(false);
    await nextTick();
    expect(controller.effectiveTheme.value).toBe('light');

    unmount();
    expect(mql.removeEventListener).toHaveBeenCalledWith('change', expect.any(Function));
  });

  it('ignores OS color-scheme changes after an explicit toggle and persists the choice', async () => {
    const mql = installDarkMediaQuery(true);
    const {controller, unmount} = mountThemeHost();

    expect(controller.preference.value).toBe('system');
    expect(controller.effectiveTheme.value).toBe('dark');

    controller.toggleTheme();
    await nextTick();
    expect(controller.preference.value).toBe('light');
    expect(controller.effectiveTheme.value).toBe('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');

    mql.dispatchChange(true);
    await nextTick();
    expect(controller.effectiveTheme.value).toBe('light');

    controller.toggleTheme();
    await nextTick();
    expect(controller.preference.value).toBe('dark');
    expect(controller.effectiveTheme.value).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    unmount();
  });

  it('syncs <meta name="theme-color"> tags to --bg-canvas on explicit themes and restores defaults for system', () => {
    installDarkMediaQuery(false);
    const lightMeta = appendThemeColorMeta('#f6f9fd', '(prefers-color-scheme: light)');
    const darkMeta = appendThemeColorMeta('#070b14', '(prefers-color-scheme: dark)');

    expect(initThemePreference()).toBe('system');
    expect(lightMeta.content).toBe('#f6f9fd');
    expect(darkMeta.content).toBe('#070b14');

    const {controller, unmount} = mountThemeHost();

    document.documentElement.style.setProperty('--bg-canvas', '#070b14');
    controller.toggleTheme();
    expect(controller.effectiveTheme.value).toBe('dark');
    expect(lightMeta.content).toBe('#070b14');
    expect(darkMeta.content).toBe('#070b14');

    document.documentElement.style.setProperty('--bg-canvas', '#f6f9fd');
    controller.toggleTheme();
    expect(controller.effectiveTheme.value).toBe('light');
    expect(lightMeta.content).toBe('#f6f9fd');
    expect(darkMeta.content).toBe('#f6f9fd');

    window.localStorage.removeItem(THEME_STORAGE_KEY);
    expect(initThemePreference()).toBe('system');
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();
    expect(lightMeta.content).toBe('#f6f9fd');
    expect(darkMeta.content).toBe('#070b14');

    unmount();
  });

  it('drives circular clipPath View Transition when supported and cleans up class on finish', async () => {
    installDarkMediaQuery(false, false);
    const animateSpy = vi.fn();
    Object.defineProperty(document.documentElement, 'animate', {
      configurable: true,
      value: animateSpy,
    });
    const startVtSpy = vi.fn((cb: () => void) => {
      cb();
      return {
        ready: Promise.resolve(),
        finished: Promise.resolve(),
      };
    });
    Object.defineProperty(document, 'startViewTransition', {
      configurable: true,
      value: startVtSpy,
    });

    const {controller, unmount} = mountThemeHost();
    controller.toggleTheme({clientX: 920, clientY: 30} as MouseEvent);
    expect(startVtSpy).toHaveBeenCalledTimes(1);
    expect(controller.effectiveTheme.value).toBe('dark');

    await Promise.resolve();
    await Promise.resolve();
    expect(animateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        clipPath: expect.arrayContaining([expect.stringContaining('circle(0px at 920px 30px)')]),
      }),
      expect.objectContaining({pseudoElement: '::view-transition-new(root)'}),
    );
    expect(document.documentElement.classList.contains('is-theme-vt')).toBe(false);
    unmount();
  });

  it('falls back to system on invalid stored values and tolerates localStorage errors', () => {
    installDarkMediaQuery(false);
    window.localStorage.setItem(THEME_STORAGE_KEY, 'sepia');
    expect(initThemePreference()).toBe('system');
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });

    const {controller, unmount} = mountThemeHost();
    expect(controller.preference.value).toBe('system');
    expect(() => controller.toggleTheme()).not.toThrow();
    expect(controller.effectiveTheme.value).toBe('dark');
    unmount();
  });
});
