/**
 * @fileoverview Theme preference management (light / dark, defaulting to system) persisted in localStorage.
 * Applies `data-theme` on `<html>` without inline scripts to stay compliant with strict CSP,
 * and orchestrates a GPU-composited circular View Transition reveal when supported.
 */

import {computed, onMounted, onUnmounted, ref, type ComputedRef, type Ref} from 'vue';
import {prefersReducedMotion} from './motion';

/** Persisted user theme choice. */
export type ThemePreference = 'system' | 'light' | 'dark';

/** Resolved palette active for the current page. */
export type EffectiveTheme = 'light' | 'dark';

/** localStorage key storing the user's explicit theme preference. */
export const THEME_STORAGE_KEY = 'ode-theme';

interface ViewTransitionLike {
  ready: Promise<void>;
  finished: Promise<void>;
}

type DocumentWithViewTransition = Document & {
  startViewTransition?: (callback: () => void) => ViewTransitionLike;
};

/** State and actions exposed by `useTheme`. */
export interface ThemeController {
  preference: Ref<ThemePreference>;
  effectiveTheme: ComputedRef<EffectiveTheme>;
  toggleTheme: (event?: MouseEvent) => void;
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

function resolveRevealOrigin(event?: MouseEvent): {cx: number; cy: number; endRadius: number} {
  const vw = typeof window !== 'undefined' ? window.innerWidth || 1280 : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight || 800 : 800;
  let cx = vw - 44;
  let cy = 28;
  const target = event?.currentTarget;
  if (target instanceof Element && typeof target.getBoundingClientRect === 'function') {
    const rect = target.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) {
      cx = rect.left + rect.width / 2;
      cy = rect.top + rect.height / 2;
    }
  } else if (event && (event.clientX !== 0 || event.clientY !== 0)) {
    cx = event.clientX;
    cy = event.clientY;
  }
  const endRadius = Math.hypot(Math.max(cx, vw - cx), Math.max(cy, vh - cy));
  return {cx, cy, endRadius};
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

  /**
   * Toggles directly between light and dark based on the currently active theme,
   * using a GPU circular `clip-path` View Transition radiating from the toggle button
   * when supported and falling back synchronously otherwise.
   */
  function toggleTheme(event?: MouseEvent): void {
    const next: EffectiveTheme = effectiveTheme.value === 'dark' ? 'light' : 'dark';
    const commitTheme = (): void => {
      preference.value = next;
      applyThemeAttribute(next);
      writeStoredThemePreference(next);
    };

    const doc = typeof document !== 'undefined' ? (document as DocumentWithViewTransition) : null;
    if (
      !doc ||
      typeof doc.startViewTransition !== 'function' ||
      prefersReducedMotion() ||
      typeof doc.documentElement.animate !== 'function'
    ) {
      commitTheme();
      return;
    }

    const {cx, cy, endRadius} = resolveRevealOrigin(event);
    const root = doc.documentElement;
    root.classList.add('is-theme-vt');
    let cleaned = false;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
    const cleanup = (): void => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      root.classList.remove('is-theme-vt');
    };
    fallbackTimer = setTimeout(cleanup, 460);

    try {
      const vt = doc.startViewTransition(() => {
        commitTheme();
      });
      void vt.ready
        .then(() => {
          root.animate(
            {
              clipPath: [
                `circle(0px at ${cx}px ${cy}px)`,
                `circle(${Math.ceil(endRadius)}px at ${cx}px ${cy}px)`,
              ],
            },
            {
              duration: 380,
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
              pseudoElement: '::view-transition-new(root)',
            },
          );
        })
        .catch(() => {
          // Ignore rejected view-transition frames when interrupted.
        });
      void vt.finished.finally(cleanup);
    } catch {
      commitTheme();
      cleanup();
    }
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
