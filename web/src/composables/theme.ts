/**
 * @fileoverview Theme preference management (light / dark, defaulting to system) persisted in localStorage.
 * Applies `data-theme` on `<html>` without inline scripts to stay compliant with strict CSP.
 */

import {computed, onMounted, onUnmounted, ref, type ComputedRef, type Ref} from 'vue';

/** Persisted user theme choice. */
export type ThemePreference = 'system' | 'light' | 'dark';

/** Resolved palette active for the current page. */
export type EffectiveTheme = 'light' | 'dark';

/** localStorage key storing the user's explicit theme preference. */
export const THEME_STORAGE_KEY = 'ode-theme';

/** State and actions exposed by `useTheme`. */
export interface ThemeController {
  preference: Ref<ThemePreference>;
  effectiveTheme: ComputedRef<EffectiveTheme>;
  toggleTheme: () => void;
}

/** Reads the persisted theme preference, falling back to `'system'` on storage errors. */
function readStoredThemePreference(): ThemePreference {
  if (typeof window === 'undefined') {
    return 'system';
  }
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'light' || raw === 'dark') {
      return raw;
    }
    return 'system';
  } catch {
    return 'system';
  }
}

function writeStoredThemePreference(pref: EffectiveTheme): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, pref);
  } catch {
    // Ignore storage errors (e.g., private browsing or blocked storage).
  }
}

/**
 * Keeps `<meta name="theme-color">` in step with an explicit theme choice.
 * index.html ships one tag per `prefers-color-scheme`; with an explicit choice
 * both tags take the page's canvas color, and with `system` they are restored.
 */
function syncThemeColorMeta(pref: ThemePreference): void {
  const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  if (metas.length === 0) {
    return;
  }
  let color = '';
  if (pref !== 'system' && typeof getComputedStyle === 'function') {
    color = getComputedStyle(document.documentElement).getPropertyValue('--bg-canvas').trim();
  }
  for (const meta of metas) {
    if (meta.dataset.defaultContent === undefined) {
      meta.dataset.defaultContent = meta.content;
    }
    meta.content = color || meta.dataset.defaultContent;
  }
}

/** Applies or clears `html[data-theme]` so CSS rules match the chosen preference. */
function applyThemeAttribute(pref: ThemePreference): void {
  if (typeof document === 'undefined') {
    return;
  }
  if (pref === 'light' || pref === 'dark') {
    document.documentElement.setAttribute('data-theme', pref);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  syncThemeColorMeta(pref);
}

/** Initializes `html[data-theme]` from storage before mounting the Vue app. */
export function initThemePreference(): ThemePreference {
  const pref = readStoredThemePreference();
  applyThemeAttribute(pref);
  return pref;
}

function detectSystemDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

/** Creates reactive theme state synchronized with system preference and `localStorage`. */
export function useTheme(): ThemeController {
  const preference = ref<ThemePreference>(initThemePreference());
  const systemDark = ref<boolean>(detectSystemDark());

  let mediaQuery: MediaQueryList | null = null;

  function onMediaChange(event: MediaQueryListEvent): void {
    systemDark.value = event.matches;
  }

  const effectiveTheme = computed<EffectiveTheme>(() => {
    if (preference.value === 'system') {
      return systemDark.value ? 'dark' : 'light';
    }
    return preference.value;
  });

  /** Toggles directly between light and dark based on the currently active theme. */
  function toggleTheme(): void {
    const next: EffectiveTheme = effectiveTheme.value === 'dark' ? 'light' : 'dark';
    preference.value = next;
    applyThemeAttribute(next);
    writeStoredThemePreference(next);
  }

  onMounted(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    systemDark.value = mediaQuery.matches;
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', onMediaChange);
    }
  });

  onUnmounted(() => {
    if (mediaQuery && typeof mediaQuery.removeEventListener === 'function') {
      mediaQuery.removeEventListener('change', onMediaChange);
    }
    mediaQuery = null;
  });

  return {
    preference,
    effectiveTheme,
    toggleTheme,
  };
}
