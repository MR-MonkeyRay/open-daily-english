/**
 * @fileoverview Unit tests for Intl formatting helpers (`format.ts`) across `zh-CN` and `en`.
 */

import {describe, expect, it} from 'vitest';
import {
  computePercentChange,
  extractLocalHour,
  formatCompact,
  formatComparisonWindow,
  formatEditionDate,
  formatHonestPercent,
  formatHourLabel,
  formatInteger,
  formatPercent,
  formatPercentChange,
  formatSeriesAxisLabel,
  formatSeriesLabels,
  formatSeriesTableLabel,
} from './format';

describe('format composable', () => {
  it('formats compact numbers in both zh-CN and en', () => {
    expect(formatCompact(0, 'zh-CN')).toBe('0');
    expect(formatCompact(950, 'zh-CN')).toBe('950');
    expect(formatCompact(12000, 'zh-CN')).toBe('1.2万');
    expect(formatCompact(770609, 'zh-CN')).toBe('77.1万');

    expect(formatCompact(0, 'en')).toBe('0');
    expect(formatCompact(12000, 'en')).toBe('12K');
    expect(formatCompact(12345, 'en')).toBe('12.3K');
    expect(formatCompact(1500000, 'en')).toBe('1.5M');

    expect(formatCompact(Number.NaN, 'en')).toBe('—');
    expect(formatCompact(Number.POSITIVE_INFINITY, 'zh-CN')).toBe('—');
  });

  it('formats exact grouped integers in both locales', () => {
    expect(formatInteger(0, 'zh-CN')).toBe('0');
    expect(formatInteger(12840, 'zh-CN')).toBe('12,840');
    expect(formatInteger(770609, 'en')).toBe('770,609');
    expect(formatInteger(42.6, 'en')).toBe('43');
    expect(formatInteger(Number.NaN, 'zh-CN')).toBe('—');
  });

  it('formats percentages in both locales', () => {
    expect(formatPercent(0, 'zh-CN')).toBe('0%');
    expect(formatPercent(0.1234, 'zh-CN')).toBe('12.3%');
    expect(formatPercent(0.5, 'en')).toBe('50%');
    expect(formatPercent(1, 'en')).toBe('100%');
    expect(formatPercent(0.1234, 'en', 2)).toBe('12.34%');
    expect(formatPercent(Number.NaN, 'en')).toBe('—');
  });

  it('formats honest percentages with <0.1% floor for tiny positive shares', () => {
    expect(formatHonestPercent(0, 'en')).toBe('0%');
    expect(formatHonestPercent(-0.05, 'zh-CN')).toBe('0%');
    expect(formatHonestPercent(0.0004, 'en')).toBe('<0.1%');
    expect(formatHonestPercent(0.0009, 'zh-CN')).toBe('<0.1%');
    expect(formatHonestPercent(0.001, 'en')).toBe('0.1%');
    expect(formatHonestPercent(0.254, 'zh-CN')).toBe('25.4%');
    expect(formatHonestPercent(Number.NaN, 'en')).toBe('—');
    expect(formatHonestPercent(Number.POSITIVE_INFINITY, 'zh-CN')).toBe('—');
  });

  it('computes and formats signed percent changes, returning null when previous is null or 0', () => {
    expect(computePercentChange(100, null)).toBeNull();
    expect(computePercentChange(100, undefined)).toBeNull();
    expect(computePercentChange(100, 0)).toBeNull();
    expect(computePercentChange(120, 100)).toBeCloseTo(0.2);

    expect(formatPercentChange(100, null, 'zh-CN')).toBeNull();
    expect(formatPercentChange(100, 0, 'en')).toBeNull();
    expect(formatPercentChange(12840, 11020, 'zh-CN')).toBe('+16.5%');
    expect(formatPercentChange(12840, 11020, 'en')).toBe('+16.5%');
    expect(formatPercentChange(958, 1000, 'en')).toBe('-4.2%');
    expect(formatPercentChange(500, 500, 'zh-CN')).toBe('0%');
  });

  it('formats axis and table labels for hour and day granularities', () => {
    expect(formatSeriesAxisLabel('2026-11-30', 'day')).toBe('11-30');
    expect(formatSeriesAxisLabel('2026-12-06T09:00:00+08:00', 'hour', 'Asia/Shanghai')).toBe('09:00');
    expect(formatSeriesAxisLabel('2026-12-06T00:00:00+08:00', 'hour', 'Asia/Shanghai')).toBe('00:00');
    expect(formatSeriesAxisLabel('2026-12-06T01:00:00Z', 'hour', 'Asia/Shanghai')).toBe('09:00');
    // Without timezone or with an invalid timezone, preserves RFC 3339 local hour.
    expect(formatSeriesAxisLabel('2026-12-06T15:00:00+08:00', 'hour')).toBe('15:00');
    expect(formatSeriesAxisLabel('2026-12-06T15:00:00+08:00', 'hour', 'Bad/Zone')).toBe('15:00');

    expect(formatSeriesTableLabel('2026-11-30', 'day')).toBe('2026-11-30');
    expect(formatSeriesTableLabel('2026-12-06T09:00:00+08:00', 'hour', 'Asia/Shanghai')).toBe('12-06 09:00');
    expect(formatSeriesTableLabel('2026-12-06T09:00:00+08:00', 'hour', 'Bad/Zone')).toBe('12-06 09:00');
  });

  it('formats 0..23 hour indices as HH:00', () => {
    expect(formatHourLabel(0)).toBe('00:00');
    expect(formatHourLabel(9)).toBe('09:00');
    expect(formatHourLabel(23)).toBe('23:00');
    expect(formatHourLabel(Number.NaN)).toBe('00:00');
  });

  it('disambiguates DST fall-back hours in America/Los_Angeles and preserves 30-min offsets in Australia/Lord_Howe without changing Asia/Shanghai', () => {
    // America/Los_Angeles fall-back on 2026-11-01: 01:00 occurs twice (UTC−7 then UTC−8).
    const laSeries = [
      '2026-11-01T00:00:00-07:00',
      '2026-11-01T01:00:00-07:00',
      '2026-11-01T01:00:00-08:00',
      '2026-11-01T02:00:00-08:00',
    ];
    const laLabels = formatSeriesLabels(laSeries, 'hour', 'America/Los_Angeles');
    expect(laLabels.axis).toEqual([
      '00:00',
      '01:00 (UTC\u22127)',
      '01:00 (UTC\u22128)',
      '02:00',
    ]);
    expect(laLabels.table).toEqual([
      '11-01 00:00',
      '11-01 01:00 (UTC\u22127)',
      '11-01 01:00 (UTC\u22128)',
      '11-01 02:00',
    ]);

    // UTC Z instants formatted in America/Los_Angeles produce the same disambiguation.
    const laUtcLabels = formatSeriesLabels(
      ['2026-11-01T08:00:00Z', '2026-11-01T09:00:00Z'],
      'hour',
      'America/Los_Angeles',
    );
    expect(laUtcLabels.axis).toEqual(['01:00 (UTC\u22127)', '01:00 (UTC\u22128)']);

    // Australia/Lord_Howe 30-minute DST transition preserves :30 minutes and disambiguates duplicates.
    expect(
      formatSeriesAxisLabel('2026-04-04T16:00:00Z', 'hour', 'Australia/Lord_Howe'),
    ).toBe('02:30');
    expect(
      formatSeriesTableLabel('2026-04-04T16:00:00Z', 'hour', 'Australia/Lord_Howe'),
    ).toBe('04-05 02:30');
    const lhLabels = formatSeriesLabels(
      [
        '2026-04-04T14:30:00Z', // 01:30 UTC+11
        '2026-04-04T15:00:00Z', // 01:30 UTC+10:30
        '2026-04-04T15:30:00Z', // 02:00 UTC+10:30
        '2026-04-04T16:00:00Z', // 02:30 UTC+10:30
      ],
      'hour',
      'Australia/Lord_Howe',
    );
    expect(lhLabels.axis).toEqual([
      '01:30 (UTC+11)',
      '01:30 (UTC+10:30)',
      '02:00',
      '02:30',
    ]);
    expect(lhLabels.table).toEqual([
      '04-05 01:30 (UTC+11)',
      '04-05 01:30 (UTC+10:30)',
      '04-05 02:00',
      '04-05 02:30',
    ]);

    // Asia/Shanghai across multiple days (e.g. 3d) repeats HH:00 on different dates: unchanged!
    const shanghaiLabels = formatSeriesLabels(
      [
        '2026-12-05T09:00:00+08:00',
        '2026-12-05T10:00:00+08:00',
        '2026-12-06T09:00:00+08:00',
      ],
      'hour',
      'Asia/Shanghai',
    );
    expect(shanghaiLabels.axis).toEqual(['09:00', '10:00', '09:00']);
    expect(shanghaiLabels.table).toEqual(['12-05 09:00', '12-05 10:00', '12-06 09:00']);
  });

  it('formats previous-period comparison windows in the server timezone and handles missing values', () => {
    expect(
      formatComparisonWindow(
        '2026-11-23T00:00:00+08:00',
        '2026-11-29T10:38:00+08:00',
        'zh-CN',
        'Asia/Shanghai',
        '2026-12-06T10:38:00+08:00',
      ),
    ).toBe('11/23 00:00 \u2013 11/29 10:38');

    expect(
      formatComparisonWindow(
        '2026-11-23T00:00:00+08:00',
        '2026-11-29T10:38:00+08:00',
        'en',
        'Asia/Shanghai',
        '2026-12-06T10:38:00+08:00',
      ),
    ).toBe('Nov 23 00:00 \u2013 Nov 29 10:38');

    // Prior-year comparison includes the year.
    expect(
      formatComparisonWindow(
        '2025-01-01T00:00:00+08:00',
        '2025-12-06T10:38:00+08:00',
        'zh-CN',
        'Asia/Shanghai',
        '2026-12-06T10:38:00+08:00',
      ),
    ).toBe('2025/01/01 00:00 \u2013 2025/12/06 10:38');
    expect(
      formatComparisonWindow(
        '2025-01-01T00:00:00+08:00',
        '2025-12-06T10:38:00+08:00',
        'en',
        'Asia/Shanghai',
        '2026-12-06T10:38:00+08:00',
      ),
    ).toBe('Jan 1, 2025 00:00 \u2013 Dec 6, 2025 10:38');

    // Missing or invalid bounds return empty string.
    expect(formatComparisonWindow(null, '2026-11-29T10:38:00+08:00', 'en', 'UTC')).toBe('');
    expect(formatComparisonWindow(undefined, undefined, 'zh-CN', 'UTC')).toBe('');
    expect(formatComparisonWindow('bad', '2026-11-29T10:38:00+08:00', 'en', 'UTC')).toBe('');
  });

  it('extracts local hour index 0..23 in the given timezone', () => {
    expect(extractLocalHour('2026-12-06T02:38:00Z', 'Asia/Shanghai')).toBe(10);
    expect(extractLocalHour('2026-12-06T10:38:00+08:00', 'Asia/Shanghai')).toBe(10);
    expect(extractLocalHour('2026-04-04T16:00:00Z', 'Australia/Lord_Howe')).toBe(2);
    expect(extractLocalHour('', 'Asia/Shanghai')).toBeNull();
    expect(extractLocalHour(null, 'Asia/Shanghai')).toBeNull();
  });

  it('formats calendar edition dates in the page language without timezone shift', () => {
    expect(formatEditionDate('2026-12-01', 'zh-CN')).toBe('2026年12月1日');
    expect(formatEditionDate('2026-12-01', 'en')).toBe('December 1, 2026');
    expect(formatEditionDate('2026-01-01', 'en')).toBe('January 1, 2026');
    expect(formatEditionDate('2026-12-31', 'zh-CN')).toBe('2026年12月31日');
    expect(formatEditionDate('2024-02-29', 'en')).toBe('February 29, 2024');
    // Invalid dates pass through unchanged instead of rolling over.
    expect(formatEditionDate('2026-02-30', 'en')).toBe('2026-02-30');
    expect(formatEditionDate('invalid', 'zh-CN')).toBe('invalid');
  });
});
