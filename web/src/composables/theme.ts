/**
 * @fileoverview Theme preference management (system / light / dark) persisted in localStorage.
 * Applies `data-theme` on `<html>` without inline scripts to stay compliant with strict CSP.
 */

import {computed, onMounted, onUnmounted, ref, type ComputedRef, type Ref} from 'vue';

/** Persisted user theme choice. */
export type ThemePreference = 'system' | 'light' | 'dark';

/** Resolved palette active for the current page. */
export type EffectiveTheme = 'light' | 'dark';

/** localStorage key storing the user's explicit theme preference. */
export const THEME_STORAGE_KEY = 'ode-theme';

const THEME_CYCLE: readonly ThemePreference[] = ['system', 'light', 'dark'];

const THEME_LABELS: Record<ThemePreference, string> = {
  system: '跟随系统',
  light: '浅色',
  dark: '深色',
};

/** State and actions exposed by `useTheme`. */
export interface ThemeController {
  preference: Ref<ThemePreference>;
  effectiveTheme: ComputedRef<EffectiveTheme>;
  themeLabel: ComputedRef<string>;
  cycleTheme: () => void;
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

function writeStoredThemePreference(pref: ThemePreference): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, pref);
  } catch {
    // Ignore storage errors (e.g., private browsing or blocked storage).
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

  const themeLabel = computed<string>(() => THEME_LABELS[preference.value]);

  function cycleTheme(): void {
    const idx = THEME_CYCLE.indexOf(preference.value);
    const next = THEME_CYCLE[(idx + 1) % THEME_CYCLE.length];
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
    themeLabel,
    cycleTheme,
  };
}
