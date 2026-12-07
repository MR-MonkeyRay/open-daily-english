/**
 * @fileoverview Unit tests for Intl formatting helpers (`format.ts`) across `zh-CN` and `en`.
 */

import {describe, expect, it} from 'vitest';
import {
  computePercentChange,
  formatCompact,
  formatHourLabel,
  formatInteger,
  formatPercent,
  formatPercentChange,
  formatSeriesAxisLabel,
  formatSeriesTableLabel,
  formatTimestamp,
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

  it('formats timestamps with an explicit timeZone and falls back safely on invalid input', () => {
    const ts = '2026-12-06T02:05:00Z';
    const zhShanghai = formatTimestamp(ts, 'zh-CN', 'Asia/Shanghai');
    expect(zhShanghai).toContain('2026');
    expect(zhShanghai).toContain('10:05');

    const enShanghai = formatTimestamp(ts, 'en', 'Asia/Shanghai');
    expect(enShanghai).toContain('2026');
    expect(enShanghai).toContain('10:05');

    const enUtc = formatTimestamp(ts, 'en', 'UTC');
    expect(enUtc).toContain('02:05');

    // Invalid timezone does not throw and still produces a formatted timestamp.
    const fallbackTz = formatTimestamp(ts, 'en', 'Invalid/Timezone');
    expect(fallbackTz).toContain('2026');

    // Unparseable timestamp returns raw input; empty string stays empty.
    expect(formatTimestamp('not-a-date', 'en', 'UTC')).toBe('not-a-date');
    expect(formatTimestamp('   ', 'zh-CN', 'UTC')).toBe('');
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
});
