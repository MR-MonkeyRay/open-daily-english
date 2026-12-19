/**
 * @fileoverview Locale-aware `Intl` formatters for the public Stats page.
 * Handles compact/exact numbers, percentages, signed period deltas,
 * timezone-safe timestamps, and chart axis/table labels.
 */

import type {StatsGranularity} from '../types';
import type {Locale} from './i18n';

const ISO_DATE_PREFIX_RE = /^(\d{4})-(\d{2})-(\d{2})/;
const ISO_HOUR_PREFIX_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?/;
const UTC_OFFSET_RE = /^(?:GMT|UTC)?([+-])(\d{1,2})(?::?(\d{2}))?$/;

const compactCache = new Map<Locale, Intl.NumberFormat>();
const integerCache = new Map<Locale, Intl.NumberFormat>();
const percentCache = new Map<string, Intl.NumberFormat>();
const signedPercentCache = new Map<Locale, Intl.NumberFormat>();
const editionDateCache = new Map<Locale, Intl.DateTimeFormat>();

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
 * Formats a non-negative share ratio as a localized percentage while showing tiny
 * positive shares (`0 < ratio < 0.001`) honestly as `'<0.1%'` instead of `'0%'`.
 */
export function formatHonestPercent(ratio: number, locale: Locale): string {
  if (!Number.isFinite(ratio)) {
    return '—';
  }
  if (ratio <= 0) {
    return '0%';
  }
  if (ratio < 0.001) {
    return '<0.1%';
  }
  return formatPercent(ratio, locale);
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

interface ResolvedDateParts {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  utcOffset: string;
}

function normalizeUtcOffset(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'Z' || trimmed === 'GMT' || trimmed === 'UTC') {
    return trimmed ? 'UTC' : '';
  }
  const match = UTC_OFFSET_RE.exec(trimmed);
  if (!match) {
    return '';
  }
  const sign = match[1] === '-' ? '\u2212' : '+';
  const hours = Number.parseInt(match[2]!, 10);
  const minutes = match[3] ? Number.parseInt(match[3], 10) : 0;
  if (hours === 0 && minutes === 0) {
    return 'UTC';
  }
  if (minutes === 0) {
    return `UTC${sign}${hours}`;
  }
  return `UTC${sign}${hours}:${String(minutes).padStart(2, '0')}`;
}

function normalizeHour24(hour: string): string {
  const padded = hour.padStart(2, '0');
  return padded === '24' ? '00' : padded;
}

function extractDateParts(
  dt: Date,
  timeZone?: string,
  includeOffset = false,
): ResolvedDateParts | null {
  const baseOptions: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    ...(includeOffset ? {timeZoneName: 'shortOffset' as const} : {}),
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
  const hour = normalizeHour24(lookup('hour'));
  const minute = lookup('minute').padStart(2, '0');
  const utcOffset = includeOffset ? normalizeUtcOffset(lookup('timeZoneName')) : '';
  if (!month || !day || !hour || !minute) {
    return null;
  }
  return {year, month, day, hour, minute, utcOffset};
}

function extractHourPointParts(
  t: string,
  timeZone?: string,
): ResolvedDateParts | null {
  if (timeZone) {
    const dt = new Date(t);
    if (!Number.isNaN(dt.getTime())) {
      try {
        const parts = new Intl.DateTimeFormat('en-GB', {
          timeZone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
          timeZoneName: 'shortOffset',
        }).formatToParts(dt);
        const lookup = (type: Intl.DateTimeFormatPartTypes): string =>
          parts.find((p) => p.type === type)?.value ?? '';
        const year = lookup('year');
        const month = lookup('month').padStart(2, '0');
        const day = lookup('day').padStart(2, '0');
        const hour = normalizeHour24(lookup('hour'));
        const minute = lookup('minute').padStart(2, '0');
        const utcOffset = normalizeUtcOffset(lookup('timeZoneName'));
        if (year && month && day && hour && minute) {
          return {year, month, day, hour, minute, utcOffset};
        }
      } catch {
        // Invalid timeZone: fall through to RFC 3339 local extraction.
      }
    }
  }

  const match = ISO_HOUR_PREFIX_RE.exec(t);
  if (match) {
    return {
      year: match[1]!,
      month: match[2]!,
      day: match[3]!,
      hour: normalizeHour24(match[4]!),
      minute: match[5]!,
      utcOffset: match[6] ? normalizeUtcOffset(match[6]) : '',
    };
  }

  const dt = new Date(t);
  if (!Number.isNaN(dt.getTime())) {
    return extractDateParts(dt, undefined, true);
  }
  return null;
}

/**
 * Extracts the server-local hour (`0..23`) of an RFC 3339 timestamp, or `null`
 * if the timestamp cannot be parsed.
 */
export function extractLocalHour(
  iso: string | null | undefined,
  timeZone?: string,
): number | null {
  if (!iso || !iso.trim()) {
    return null;
  }
  const parts = extractHourPointParts(iso.trim(), timeZone);
  if (!parts) {
    return null;
  }
  const hour = Number.parseInt(parts.hour, 10);
  return Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : null;
}

function formatComparisonEndpoint(
  dt: Date,
  parts: ResolvedDateParts,
  locale: Locale,
  includeYear: boolean,
  timeZone?: string,
): string {
  const time = `${parts.hour}:${parts.minute}`;
  if (locale === 'zh-CN') {
    const datePart = includeYear
      ? `${parts.year}/${parts.month}/${parts.day}`
      : `${parts.month}/${parts.day}`;
    return `${datePart} ${time}`;
  }
  let monthShort = parts.month;
  try {
    monthShort = new Intl.DateTimeFormat(
      'en',
      timeZone ? {month: 'short', timeZone} : {month: 'short'},
    ).format(dt);
  } catch {
    try {
      monthShort = new Intl.DateTimeFormat('en', {month: 'short'}).format(dt);
    } catch {
      monthShort = parts.month;
    }
  }
  const dayNum = Number.parseInt(parts.day, 10);
  const dayStr = Number.isFinite(dayNum) ? String(dayNum) : parts.day;
  return includeYear
    ? `${monthShort} ${dayStr}, ${parts.year} ${time}`
    : `${monthShort} ${dayStr} ${time}`;
}

/**
 * Formats a previous-period comparison window `[startIso, endIso]` in the
 * server timezone (e.g. `11/23 00:00 – 11/29 10:38` / `Nov 23 00:00 – Nov 29 10:38`).
 * Returns `''` when either instant is missing or invalid.
 */
export function formatComparisonWindow(
  startIso: string | null | undefined,
  endIso: string | null | undefined,
  locale: Locale,
  timeZone?: string,
  referenceIso?: string | null,
): string {
  const startTrim = startIso?.trim() ?? '';
  const endTrim = endIso?.trim() ?? '';
  if (!startTrim || !endTrim) {
    return '';
  }
  const startDt = new Date(startTrim);
  const endDt = new Date(endTrim);
  if (Number.isNaN(startDt.getTime()) || Number.isNaN(endDt.getTime())) {
    return '';
  }
  const startParts = extractDateParts(startDt, timeZone);
  const endParts = extractDateParts(endDt, timeZone);
  if (!startParts || !endParts) {
    return '';
  }
  let includeYear = startParts.year !== endParts.year;
  if (!includeYear && referenceIso?.trim()) {
    const refDt = new Date(referenceIso.trim());
    if (!Number.isNaN(refDt.getTime())) {
      const refParts = extractDateParts(refDt, timeZone);
      if (refParts && (refParts.year !== startParts.year || refParts.year !== endParts.year)) {
        includeYear = true;
      }
    }
  }
  const startStr = formatComparisonEndpoint(startDt, startParts, locale, includeYear, timeZone);
  const endStr = formatComparisonEndpoint(endDt, endParts, locale, includeYear, timeZone);
  return `${startStr} \u2013 ${endStr}`;
}

/**
 * Formats a `StatsSeriesPoint.t` string into a concise chart x-axis label:
 * `HH:MM` (e.g. `09:00` or `02:30` for 30-minute offsets) for `'hour'`
 * granularity, `MM-DD` for `'day'` granularity.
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

  const parts = extractHourPointParts(t, timeZone);
  if (parts) {
    return `${parts.hour}:${parts.minute}`;
  }
  return t;
}

/**
 * Formats a `StatsSeriesPoint.t` string for tooltips and data tables:
 * `YYYY-MM-DD` for `'day'` granularity, `MM-DD HH:MM` for `'hour'` granularity.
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

  const parts = extractHourPointParts(t, timeZone);
  if (parts) {
    return `${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
  }
  return t;
}

/**
 * Formats an entire series' axis and table/tooltip labels together so that
 * DST fall-back hours sharing the same local wall-clock timestamp are
 * disambiguated with their UTC offset (e.g. `01:00 (UTC−7)` vs `01:00 (UTC−8)`).
 */
export function formatSeriesLabels(
  timestamps: readonly string[],
  granularity: StatsGranularity,
  timeZone?: string,
): {axis: string[]; table: string[]} {
  if (granularity === 'day') {
    return {
      axis: timestamps.map((t) => formatSeriesAxisLabel(t, 'day', timeZone)),
      table: timestamps.map((t) => formatSeriesTableLabel(t, 'day', timeZone)),
    };
  }

  const resolved = timestamps.map((t) => ({
    raw: t,
    parts: extractHourPointParts(t, timeZone),
  }));

  const slotCounts = new Map<string, number>();
  for (const item of resolved) {
    if (!item.parts) {
      continue;
    }
    const key = `${item.parts.year}-${item.parts.month}-${item.parts.day} ${item.parts.hour}:${item.parts.minute}`;
    slotCounts.set(key, (slotCounts.get(key) ?? 0) + 1);
  }

  const axis: string[] = [];
  const table: string[] = [];
  for (const item of resolved) {
    const p = item.parts;
    if (!p) {
      axis.push(item.raw);
      table.push(item.raw);
      continue;
    }
    const key = `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
    const suffix = (slotCounts.get(key) ?? 0) > 1 && p.utcOffset ? ` (${p.utcOffset})` : '';
    axis.push(`${p.hour}:${p.minute}${suffix}`);
    table.push(`${p.month}-${p.day} ${p.hour}:${p.minute}${suffix}`);
  }
  return {axis, table};
}

/** Formats a local hour index `0..23` as `HH:00`. */
export function formatHourLabel(hour: number): string {
  if (!Number.isFinite(hour)) {
    return '00:00';
  }
  const normalized = ((Math.trunc(hour) % 24) + 24) % 24;
  return `${String(normalized).padStart(2, '0')}:00`;
}

/**
 * Formats an RFC 3339 timestamp strictly as `YYYY/MM/DD HH:mm` in `timeZone`.
 */
export function formatUpdatedYmdHm(
  iso: string | null | undefined,
  timeZone?: string,
): string {
  if (!iso || !iso.trim()) {
    return '';
  }
  const parts = extractHourPointParts(iso.trim(), timeZone);
  if (!parts || !parts.year) {
    return iso.trim();
  }
  return `${parts.year}/${parts.month}/${parts.day} ${parts.hour}:${parts.minute}`;
}

/**
 * Formats a calendar `YYYY-MM-DD` edition date in the page's language using UTC
 * so browser timezones never shift the day backward or forward.
 */
export function formatEditionDate(isoDate: string, locale: Locale): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) {
    return isoDate;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return isoDate;
  }
  let fmt = editionDateCache.get(locale);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(locale === 'zh-CN' ? 'zh-CN' : 'en-US', {
      timeZone: 'UTC',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
    editionDateCache.set(locale, fmt);
  }
  return fmt.format(dt);
}
