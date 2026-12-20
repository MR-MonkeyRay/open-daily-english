import {describe, expect, it} from 'vitest';
import {
  computeRolloverDelayMs,
  MAX_ROLLOVER_DELAY_MS,
  SKEW_RETRY_MAX_MS,
  SKEW_RETRY_MIN_MS,
} from './rollover_clock';

describe('computeRolloverDelayMs', () => {
  const midnightUtc = Date.parse('2026-12-20T00:00:00Z');

  it('uses remaining time normally when local clock and server agree', () => {
    const now = midnightUtc - 3600 * 1000;
    expect(
      computeRolloverDelayMs(
        {next_rollover_at: '2026-12-20T00:00:00Z', next_rollover_in_sec: 3600},
        now,
      ),
    ).toBe(3600 * 1000);
  });

  it('prefers next_rollover_at when CDN served a stale next_rollover_in_sec', () => {
    // Response was cached 2 hours ago, so next_rollover_in_sec is 2h too large.
    const now = midnightUtc - 600 * 1000;
    expect(
      computeRolloverDelayMs(
        {
          next_rollover_at: '2026-12-20T00:00:00Z',
          next_rollover_in_sec: 2 * 3600 + 600,
        },
        now,
      ),
    ).toBe(600 * 1000);
  });

  it('prefers next_rollover_in_sec when device clock is 10 minutes slow', () => {
    // True remaining is 5 min, but slow device clock thinks 15 min remain.
    const now = midnightUtc - 15 * 60 * 1000;
    expect(
      computeRolloverDelayMs(
        {
          next_rollover_at: '2026-12-20T00:00:00Z',
          next_rollover_in_sec: 5 * 60,
        },
        now,
      ),
    ).toBe(5 * 60 * 1000);
  });

  it('retries within 15-60s when device clock is 10 minutes fast past midnight', () => {
    const now = midnightUtc + 10 * 60 * 1000;
    const delayLarge = computeRolloverDelayMs(
      {
        next_rollover_at: '2026-12-20T00:00:00Z',
        next_rollover_in_sec: 600,
      },
      now,
    );
    expect(delayLarge).toBe(SKEW_RETRY_MAX_MS);

    const delaySmall = computeRolloverDelayMs(
      {
        next_rollover_at: '2026-12-20T00:00:00Z',
        next_rollover_in_sec: 5,
      },
      now,
    );
    expect(delaySmall).toBe(SKEW_RETRY_MIN_MS);

    const delayMid = computeRolloverDelayMs(
      {
        next_rollover_at: '2026-12-20T00:00:00Z',
        next_rollover_in_sec: 30,
      },
      now,
    );
    expect(delayMid).toBe(30_000);
  });

  it('falls back to legacy next_rollover_in_sec when next_rollover_at is absent or invalid', () => {
    expect(computeRolloverDelayMs({next_rollover_in_sec: 120}, midnightUtc)).toBe(120_000);
    expect(
      computeRolloverDelayMs(
        {next_rollover_at: 'not-a-date', next_rollover_in_sec: 90},
        midnightUtc,
      ),
    ).toBe(90_000);
    expect(
      computeRolloverDelayMs({next_rollover_in_sec: 999_999}, midnightUtc),
    ).toBe(MAX_ROLLOVER_DELAY_MS);
  });

  it('returns null when neither field is valid', () => {
    expect(computeRolloverDelayMs({}, midnightUtc)).toBeNull();
    expect(
      computeRolloverDelayMs(
        {next_rollover_at: 'bad', next_rollover_in_sec: Number.NaN},
        midnightUtc,
      ),
    ).toBeNull();
  });

  it('supports next_rollover_at alone with 25h cap and past-midnight retry floor', () => {
    const nowFuture = midnightUtc - 1800 * 1000;
    expect(
      computeRolloverDelayMs({next_rollover_at: '2026-12-20T00:00:00Z'}, nowFuture),
    ).toBe(1800 * 1000);

    const nowVerySlow = midnightUtc - 30 * 3600 * 1000;
    expect(
      computeRolloverDelayMs({next_rollover_at: '2026-12-20T00:00:00Z'}, nowVerySlow),
    ).toBe(MAX_ROLLOVER_DELAY_MS);

    expect(
      computeRolloverDelayMs({next_rollover_at: '2026-12-20T00:00:00Z'}, midnightUtc + 60_000),
    ).toBe(SKEW_RETRY_MIN_MS);
  });

  it('handles non-UTC RFC 3339 offsets and sub-second pre-midnight boundary', () => {
    const shanghaiMidnight = Date.parse('2026-11-30T00:00:00+08:00');
    expect(
      computeRolloverDelayMs(
        {next_rollover_at: '2026-11-30T00:00:00+08:00', next_rollover_in_sec: 1200},
        shanghaiMidnight - 900 * 1000,
      ),
    ).toBe(900 * 1000);

    // 500ms before midnight should roll over in 1s, not back off for 15s.
    expect(
      computeRolloverDelayMs(
        {next_rollover_at: '2026-12-20T00:00:00Z', next_rollover_in_sec: 1},
        midnightUtc - 500,
      ),
    ).toBe(1000);

    // Exactly at midnight enters the skew retry window.
    expect(
      computeRolloverDelayMs(
        {next_rollover_at: '2026-12-20T00:00:00Z'},
        midnightUtc,
      ),
    ).toBe(SKEW_RETRY_MIN_MS);
  });
});
