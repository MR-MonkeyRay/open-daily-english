/**
 * @fileoverview Locale-aware `Intl` formatters for the public Stats page.
 * Handles compact/exact numbers, percentages, signed period deltas,
 * timezone-safe timestamps, and chart axis/table labels.
 */

import type {StatsGranularity} from '../types';
import type {Locale} from './i18n';

const ISO_DATE_PREFIX_RE = /^(\d{4})-(\d{2})-(\d{2})/;
const ISO_HOUR_PREFIX_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):\d{2}/;

const compactCache = new Map<Locale, Intl.NumberFormat>();
const integerCache = new Map<Locale, Intl.NumberFormat>();
const percentCache = new Map<string, Intl.NumberFormat>();
const signedPercentCache = new Map<Locale, Intl.NumberFormat>();

function getCompactFormatter(locale: Locale): Intl.NumberFormat {
  let fmt = compactCache.get(locale);
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, {
      notation: 'compact',
      maximumFractionDigits: 1,
    });
    compactCache.set(locale, fmt);
  }
  return fmt;
}

function getIntegerFormatter(locale: Locale): Intl.NumberFormat {
  let fmt = integerCache.get(locale);
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, {
      maximumFractionDigits: 0,
    });
    integerCache.set(locale, fmt);
  }
  return fmt;
}

function getPercentFormatter(locale: Locale, maximumFractionDigits: number): Intl.NumberFormat {
  const key = `${locale}:${maximumFractionDigits}`;
  let fmt = percentCache.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, {
      style: 'percent',
      maximumFractionDigits,
    });
    percentCache.set(key, fmt);
  }
  return fmt;
}

function getSignedPercentFormatter(locale: Locale): Intl.NumberFormat {
  let fmt = signedPercentCache.get(locale);
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, {
      style: 'percent',
      maximumFractionDigits: 1,
      signDisplay: 'exceptZero',
    });
    signedPercentCache.set(locale, fmt);
  }
  return fmt;
}

/** Formats a number in locale-appropriate compact notation (e.g. `1.2万` / `12K`). */
export function formatCompact(value: number, locale: Locale): string {
  if (!Number.isFinite(value)) {
    return '—';
  }
  return getCompactFormatter(locale).format(value);
}

/** Formats an exact grouped integer (e.g. `770,609`). */
export function formatInteger(value: number, locale: Locale): string {
  if (!Number.isFinite(value)) {
    return '—';
  }
  return getIntegerFormatter(locale).format(Math.round(value));
}

/** Formats a ratio in `[0, 1]` as a localized percentage (e.g. `0.125` -> `12.5%`). */
export function formatPercent(
  ratio: number,
  locale: Locale,
  maximumFractionDigits = 1,
): string {
  if (!Number.isFinite(ratio)) {
    return '—';
  }
  return getPercentFormatter(locale, maximumFractionDigits).format(ratio);
}

/**
 * Computes the relative change `(current - previous) / previous`.
 * Returns `null` when `previous` is `null`, `undefined`, `0`, or non-finite.
 */
export function computePercentChange(
  current: number,
  previous: number | null | undefined,
): number | null {
  if (
    previous === null ||
    previous === undefined ||
    !Number.isFinite(previous) ||
    previous === 0 ||
    !Number.isFinite(current)
  ) {
    return null;
  }
  return (current - previous) / previous;
}

/**
 * Formats the signed percentage change between `current` and `previous`
 * (e.g. `+16.5%`, `-4.2%`, `0%`), returning `null` when `previous` is `null` or `0`.
 */
export function formatPercentChange(
  current: number,
  previous: number | null | undefined,
  locale: Locale,
): string | null {
  const delta = computePercentChange(current, previous);
  if (delta === null) {
    return null;
  }
  return getSignedPercentFormatter(locale).format(delta);
}

/**
 * Formats an RFC 3339 / ISO timestamp in `locale` using an explicit `timeZone`
 * when valid, falling back safely if `timeZone` is invalid or `iso` cannot be parsed.
 */
export function formatTimestamp(
  iso: string,
  locale: Locale,
  timeZone?: string,
): string {
  const trimmed = iso.trim();
  if (!trimmed) {
    return '';
  }
  const dt = new Date(trimmed);
  if (Number.isNaN(dt.getTime())) {
    return iso;
  }
  const baseOptions: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  };
  if (timeZone) {
    try {
      return new Intl.DateTimeFormat(locale, {...baseOptions, timeZone}).format(dt);
    } catch {
      // Invalid or unsupported IANA timeZone: fall back to runtime timezone.
    }
  }
  try {
    return new Intl.DateTimeFormat(locale, baseOptions).format(dt);
  } catch {
    return iso;
  }
}

function extractDateParts(
  dt: Date,
  timeZone?: string,
): {year: string; month: string; day: string; hour: string} | null {
  const baseOptions: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  };
  const attempt = (tz?: string): Intl.DateTimeFormatPart[] =>
    new Intl.DateTimeFormat('en-GB', tz ? {...baseOptions, timeZone: tz} : baseOptions).formatToParts(dt);

  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = attempt(timeZone);
  } catch {
    try {
      parts = attempt(undefined);
    } catch {
      return null;
    }
  }
  const lookup = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '';
  const year = lookup('year');
  const month = lookup('month').padStart(2, '0');
  const day = lookup('day').padStart(2, '0');
  const hour = lookup('hour').padStart(2, '0');
  if (!month || !day || !hour) {
    return null;
  }
  return {year, month, day, hour};
}

/**
 * Formats a `StatsSeriesPoint.t` string into a concise chart x-axis label:
 * `HH:00` for `'hour'` granularity, `MM-DD` for `'day'` granularity.
 */
export function formatSeriesAxisLabel(
  t: string,
  granularity: StatsGranularity,
  timeZone?: string,
): string {
  if (granularity === 'day') {
    const match = ISO_DATE_PREFIX_RE.exec(t);
    if (match) {
      return `${match[2]}-${match[3]}`;
    }
    const dt = new Date(t);
    if (!Number.isNaN(dt.getTime())) {
      const parts = extractDateParts(dt, timeZone);
      if (parts) {
        return `${parts.month}-${parts.day}`;
      }
    }
    return t;
  }

  // Hour granularity: prefer explicit timeZone when supplied, else preserve the
  // server-local offset already encoded in the RFC 3339 string.
  if (timeZone) {
    const dt = new Date(t);
    if (!Number.isNaN(dt.getTime())) {
      try {
        const parts = new Intl.DateTimeFormat('en-GB', {
          timeZone,
          hour: '2-digit',
          hourCycle: 'h23',
        }).formatToParts(dt);
        const hour = parts.find((p) => p.type === 'hour')?.value;
        if (hour) {
          return `${hour.padStart(2, '0')}:00`;
        }
      } catch {
        // Invalid timeZone: fall through to RFC 3339 local hour extraction.
      }
    }
  }

  const hourMatch = ISO_HOUR_PREFIX_RE.exec(t);
  if (hourMatch) {
    return `${hourMatch[4]}:00`;
  }

  const dt = new Date(t);
  if (!Number.isNaN(dt.getTime())) {
    const parts = extractDateParts(dt);
    if (parts) {
      return `${parts.hour}:00`;
    }
  }
  return t;
}

/**
 * Formats a `StatsSeriesPoint.t` string for tooltips and data tables:
 * `YYYY-MM-DD` for `'day'` granularity, `MM-DD HH:00` for `'hour'` granularity.
 */
export function formatSeriesTableLabel(
  t: string,
  granularity: StatsGranularity,
  timeZone?: string,
): string {
  if (granularity === 'day') {
    const match = ISO_DATE_PREFIX_RE.exec(t);
    if (match) {
      return `${match[1]}-${match[2]}-${match[3]}`;
    }
    const dt = new Date(t);
    if (!Number.isNaN(dt.getTime())) {
      const parts = extractDateParts(dt, timeZone);
      if (parts) {
        return `${parts.year}-${parts.month}-${parts.day}`;
      }
    }
    return t;
  }

  if (timeZone) {
    const dt = new Date(t);
    if (!Number.isNaN(dt.getTime())) {
      try {
        const parts = new Intl.DateTimeFormat('en-GB', {
          timeZone,
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          hourCycle: 'h23',
        }).formatToParts(dt);
        const month = parts.find((p) => p.type === 'month')?.value;
        const day = parts.find((p) => p.type === 'day')?.value;
        const hour = parts.find((p) => p.type === 'hour')?.value;
        if (month && day && hour) {
          return `${month.padStart(2, '0')}-${day.padStart(2, '0')} ${hour.padStart(2, '0')}:00`;
        }
      } catch {
        // Fall through to RFC 3339 local extraction.
      }
    }
  }

  const match = ISO_HOUR_PREFIX_RE.exec(t);
  if (match) {
    return `${match[2]}-${match[3]} ${match[4]}:00`;
  }

  const dt = new Date(t);
  if (!Number.isNaN(dt.getTime())) {
    const parts = extractDateParts(dt);
    if (parts) {
      return `${parts.month}-${parts.day} ${parts.hour}:00`;
    }
  }
  return t;
}

/** Formats a local hour index `0..23` as `HH:00`. */
export function formatHourLabel(hour: number): string {
  if (!Number.isFinite(hour)) {
    return '00:00';
  }
  const normalized = ((Math.trunc(hour) % 24) + 24) % 24;
  return `${String(normalized).padStart(2, '0')}:00`;
}
