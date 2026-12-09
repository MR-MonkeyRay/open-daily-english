/**
 * @fileoverview Reactive Chart.js theme tokens synchronized with Lexicon Press
 * CSS custom properties, active light/dark theme, and `prefers-reduced-motion`.
 * Loaded lazily only by Stats chart modules.
 */

import {
  createSharedComposable,
  useMutationObserver,
  usePreferredDark,
  usePreferredReducedMotion,
} from '@vueuse/core';
import {
  computed,
  nextTick,
  ref,
  watch,
  type ComputedRef,
  type Ref,
} from 'vue';
import type {EffectiveTheme} from './theme';

/** Resolved Lexicon Press colors and typography for Chart.js canvases. */
export interface ChartThemeTokens {
  isDark: boolean;
  accentPrimary: string;
  accentText: string;
  accentSoft: string;
  literaryPrimary: string;
  techPrimary: string;
  inkPrimary: string;
  inkSecondary: string;
  inkMuted: string;
  bgSurface: string;
  bgSubtle: string;
  borderHairline: string;
  borderSubtle: string;
  borderStrong: string;
  chartTrack: string;
  chartGrid: string;
  chartCrosshair: string;
  chartBarBase: string;
  chartBarInProgress: string;
  chartSeriesBrass: string;
  chartSeriesSlate: string;
  fontSans: string;
  fontMono: string;
  fontSerif: string;
}

/** Reactive chart palette and motion state exposed by `useChartTheme`. */
export interface ChartThemeState {
  tokens: Ref<ChartThemeTokens>;
  reducedMotion: ComputedRef<boolean>;
  /** `false` when `prefers-reduced-motion: reduce` is active, else a short motion spec. */
  animation: ComputedRef<false | {duration: number}>;
  refresh: () => Promise<void>;
}

const LIGHT_FALLBACK: ChartThemeTokens = {
  isDark: false,
  accentPrimary: '#1b5e54',
  accentText: '#18554c',
  accentSoft: '#e3efec',
  literaryPrimary: '#7c364a',
  techPrimary: '#255785',
  inkPrimary: '#17201d',
  inkSecondary: '#46534e',
  inkMuted: '#56655f',
  bgSurface: '#fafbf9',
  bgSubtle: '#e6eae4',
  borderHairline: '#d6ddd8',
  borderSubtle: '#e3e8e4',
  borderStrong: '#b6c2bb',
  chartTrack: '#eef2ed',
  chartGrid: 'rgba(23, 32, 29, 0.08)',
  chartCrosshair: 'rgba(27, 94, 84, 0.34)',
  chartBarBase: '#5d8d83',
  chartBarInProgress: 'rgba(27, 94, 84, 0.14)',
  chartSeriesBrass: '#8a5a19',
  chartSeriesSlate: '#52625c',
  fontSans: 'Inter, -apple-system, BlinkMacSystemFont, sans-serif',
  fontMono: 'JetBrains Mono, ui-monospace, monospace',
  fontSerif: 'Instrument Serif, Georgia, serif',
};

const DARK_FALLBACK: ChartThemeTokens = {
  isDark: true,
  accentPrimary: '#5bb5a2',
  accentText: '#72c4b2',
  accentSoft: 'rgba(91, 181, 162, 0.14)',
  literaryPrimary: '#d6889e',
  techPrimary: '#7fb3dc',
  inkPrimary: '#ecf0ed',
  inkSecondary: '#adb8b3',
  inkMuted: '#8e9c96',
  bgSurface: '#171c1b',
  bgSubtle: '#252d2b',
  borderHairline: '#2b3532',
  borderSubtle: '#222a28',
  borderStrong: '#404e4a',
  chartTrack: '#212826',
  chartGrid: 'rgba(236, 240, 237, 0.09)',
  chartCrosshair: 'rgba(91, 181, 162, 0.42)',
  chartBarBase: '#3c7c6f',
  chartBarInProgress: 'rgba(91, 181, 162, 0.18)',
  chartSeriesBrass: '#dfb46b',
  chartSeriesSlate: '#869690',
  fontSans: 'Inter, -apple-system, BlinkMacSystemFont, sans-serif',
  fontMono: 'JetBrains Mono, ui-monospace, monospace',
  fontSerif: 'Instrument Serif, Georgia, serif',
};

const HEX_SHORT_RE = /^#([0-9a-f]{3})$/i;
const HEX_LONG_RE = /^#([0-9a-f]{6})$/i;
const RGB_RE = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+)?\s*\)$/i;

/** Returns `color` with alpha replaced by `alpha` (`0..1`), supporting hex and rgb(a). */
export function colorWithAlpha(color: string, alpha: number): string {
  const clamped = Math.max(0, Math.min(1, alpha));
  const trimmed = color.trim();

  const shortMatch = HEX_SHORT_RE.exec(trimmed);
  if (shortMatch) {
    const hex = shortMatch[1]!;
    const r = Number.parseInt(hex[0]! + hex[0]!, 16);
    const g = Number.parseInt(hex[1]! + hex[1]!, 16);
    const b = Number.parseInt(hex[2]! + hex[2]!, 16);
    return `rgba(${r}, ${g}, ${b}, ${clamped})`;
  }

  const longMatch = HEX_LONG_RE.exec(trimmed);
  if (longMatch) {
    const hex = longMatch[1]!;
    const r = Number.parseInt(hex.slice(0, 2), 16);
    const g = Number.parseInt(hex.slice(2, 4), 16);
    const b = Number.parseInt(hex.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${clamped})`;
  }

  const rgbMatch = RGB_RE.exec(trimmed);
  if (rgbMatch) {
    return `rgba(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]}, ${clamped})`;
  }

  return trimmed;
}

function readDomDarkOverride(fallbackDark: boolean): boolean {
  if (typeof document === 'undefined') {
    return fallbackDark;
  }
  const attr = document.documentElement.getAttribute('data-theme');
  if (attr === 'dark') {
    return true;
  }
  if (attr === 'light') {
    return false;
  }
  return fallbackDark;
}

function readTokensFromRoot(fallbackDark: boolean, preferDomAttr: boolean): ChartThemeTokens {
  const isDark = preferDomAttr ? readDomDarkOverride(fallbackDark) : fallbackDark;
  const fallback = isDark ? DARK_FALLBACK : LIGHT_FALLBACK;

  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') {
    return {...fallback};
  }

  const style = getComputedStyle(document.documentElement);
  const cssVar = (name: string, fb: string): string => {
    const raw = style.getPropertyValue(name).trim();
    return raw || fb;
  };

  return {
    isDark,
    accentPrimary: cssVar('--accent-primary', fallback.accentPrimary),
    accentText: cssVar('--accent-text', fallback.accentText),
    accentSoft: cssVar('--accent-soft', fallback.accentSoft),
    literaryPrimary: cssVar('--literary-primary', fallback.literaryPrimary),
    techPrimary: cssVar('--tech-primary', fallback.techPrimary),
    inkPrimary: cssVar('--ink-primary', fallback.inkPrimary),
    inkSecondary: cssVar('--ink-secondary', fallback.inkSecondary),
    inkMuted: cssVar('--ink-muted', fallback.inkMuted),
    bgSurface: cssVar('--bg-surface', fallback.bgSurface),
    bgSubtle: cssVar('--bg-subtle', fallback.bgSubtle),
    borderHairline: cssVar('--border-hairline', fallback.borderHairline),
    borderSubtle: cssVar('--border-subtle', fallback.borderSubtle),
    borderStrong: cssVar('--border-strong', fallback.borderStrong),
    chartTrack: cssVar('--chart-track', fallback.chartTrack),
    chartGrid: cssVar('--chart-grid', fallback.chartGrid),
    chartCrosshair: cssVar('--chart-crosshair', fallback.chartCrosshair),
    chartBarBase: cssVar('--chart-bar-base', fallback.chartBarBase),
    chartBarInProgress: cssVar('--chart-bar-in-progress', fallback.chartBarInProgress),
    chartSeriesBrass: cssVar('--chart-series-brass', fallback.chartSeriesBrass),
    chartSeriesSlate: cssVar('--chart-series-slate', fallback.chartSeriesSlate),
    fontSans: cssVar('--font-sans', fallback.fontSans),
    fontMono: cssVar('--font-mono', fallback.fontMono),
    fontSerif: cssVar('--font-serif', fallback.fontSerif),
  };
}

function createChartThemeState(
  externalTheme?: Readonly<Ref<EffectiveTheme>>,
): ChartThemeState {
  const preferDomAttr = externalTheme === undefined;
  const preferredDark = usePreferredDark();
  const preferredMotion = usePreferredReducedMotion();

  const fallbackDark = computed<boolean>(() =>
    externalTheme !== undefined ? externalTheme.value === 'dark' : preferredDark.value,
  );

  const tokens = ref<ChartThemeTokens>(
    readTokensFromRoot(fallbackDark.value, preferDomAttr),
  );

  const reducedMotion = computed<boolean>(
    () => preferredMotion.value === 'reduce',
  );
  const animation = computed<false | {duration: number}>(() =>
    reducedMotion.value ? false : {duration: 200},
  );

  async function refresh(): Promise<void> {
    await nextTick();
    tokens.value = readTokensFromRoot(fallbackDark.value, preferDomAttr);
  }

  watch(fallbackDark, () => {
    void refresh();
  });

  if (typeof document !== 'undefined') {
    useMutationObserver(
      document.documentElement,
      () => {
        void refresh();
      },
      {attributes: true, attributeFilter: ['data-theme']},
    );
  }

  return {
    tokens,
    reducedMotion,
    animation,
    refresh,
  };
}

const useSharedChartTheme = createSharedComposable(() => createChartThemeState());

/**
 * Tracks active light/dark theme (`effectiveTheme` + `html[data-theme]` mutations)
 * and `prefers-reduced-motion`, exposing reactive Chart.js colors, fonts, and
 * animation settings after `nextTick`.
 *
 * Callers without an `externalTheme` share a single observer set via
 * `createSharedComposable` until the last subscriber scope disposes.
 */
export function useChartTheme(
  externalTheme?: Readonly<Ref<EffectiveTheme>>,
): ChartThemeState {
  if (externalTheme !== undefined) {
    return createChartThemeState(externalTheme);
  }
  return useSharedChartTheme();
}
