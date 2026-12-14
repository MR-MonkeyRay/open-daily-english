/**
 * @fileoverview Unit tests for `theme.ts`: stored/system theme preference,
 * `prefers-color-scheme` MediaQueryList change events, `toggleTheme` persistence,
 * and `<meta name="theme-color">` synchronization & restoration.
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

function installDarkMediaQuery(initialMatches: boolean): MockMediaQuery {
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
    value: vi.fn(() => mql),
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
    document.documentElement.style.removeProperty('--bg-canvas');
  });

  afterEach(() => {
    for (const meta of addedMetas.splice(0)) {
      meta.remove();
    }
    window.localStorage.removeItem(THEME_STORAGE_KEY);
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.style.removeProperty('--bg-canvas');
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

    // Toggling from system-dark explicitly switches to light and persists it.
    controller.toggleTheme();
    await nextTick();
    expect(controller.preference.value).toBe('light');
    expect(controller.effectiveTheme.value).toBe('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');

    // Subsequent OS change to dark does not override explicit light preference.
    mql.dispatchChange(true);
    await nextTick();
    expect(controller.effectiveTheme.value).toBe('light');

    // Toggling again switches to dark.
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
    const lightMeta = appendThemeColorMeta('#f3f5f2', '(prefers-color-scheme: light)');
    const darkMeta = appendThemeColorMeta('#111514', '(prefers-color-scheme: dark)');

    // System preference preserves each tag's original content.
    expect(initThemePreference()).toBe('system');
    expect(lightMeta.content).toBe('#f3f5f2');
    expect(darkMeta.content).toBe('#111514');

    const {controller, unmount} = mountThemeHost();

    // Explicit dark theme writes computed --bg-canvas to both meta tags.
    document.documentElement.style.setProperty('--bg-canvas', '#111514');
    controller.toggleTheme();
    expect(controller.effectiveTheme.value).toBe('dark');
    expect(lightMeta.content).toBe('#111514');
    expect(darkMeta.content).toBe('#111514');

    // Explicit light theme updates both meta tags to light canvas color.
    document.documentElement.style.setProperty('--bg-canvas', '#f3f5f2');
    controller.toggleTheme();
    expect(controller.effectiveTheme.value).toBe('light');
    expect(lightMeta.content).toBe('#f3f5f2');
    expect(darkMeta.content).toBe('#f3f5f2');

    // Returning to system preference restores each tag's original default content.
    window.localStorage.removeItem(THEME_STORAGE_KEY);
    expect(initThemePreference()).toBe('system');
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();
    expect(lightMeta.content).toBe('#f3f5f2');
    expect(darkMeta.content).toBe('#111514');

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
