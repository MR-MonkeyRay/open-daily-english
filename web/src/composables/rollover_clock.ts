/**
 * @fileoverview Pure midnight rollover delay calculator that combines the
 * absolute server rollover timestamp (`next_rollover_at`) with the legacy
 * countdown (`next_rollover_in_sec`) while tolerating CDN caching and client
 * clock skew.
 */

import type {ResponseMeta} from '../types';

/** Upper bound on any scheduled rollover delay (handles fall-back DST days). */
export const MAX_ROLLOVER_DELAY_MS = 25 * 3600 * 1000;
/** Minimum retry delay when the local clock appears past server midnight. */
export const SKEW_RETRY_MIN_MS = 15_000;
/** Maximum retry delay when the local clock appears past server midnight. */
export const SKEW_RETRY_MAX_MS = 60_000;

/**
 * Computes milliseconds until the next rollover check, or `null` when neither
 * field is usable.
 */
export function computeRolloverDelayMs(
  meta: Pick<ResponseMeta, 'next_rollover_at' | 'next_rollover_in_sec'>,
  nowMs: number,
): number | null {
  const inSec = meta.next_rollover_in_sec;
  const inSecMs =
    typeof inSec === 'number' && Number.isFinite(inSec)
      ? Math.max(1, Math.floor(inSec)) * 1000
      : null;
  const atMs = meta.next_rollover_at ? Date.parse(meta.next_rollover_at) : NaN;
  if (!Number.isFinite(atMs)) {
    return inSecMs === null ? null : Math.min(inSecMs, MAX_ROLLOVER_DELAY_MS);
  }
  const absRemaining = atMs - nowMs;
  if (absRemaining > 0) {
    // Both signals can only err on the late side: stale CDN caches inflate
    // next_rollover_in_sec, while a slow device clock inflates absRemaining.
    return Math.max(1000, Math.min(inSecMs ?? absRemaining, absRemaining, MAX_ROLLOVER_DELAY_MS));
  }
  // Local clock is ahead of server midnight while server still serves today:
  // retry every 15-60s until server_date advances.
  return Math.min(Math.max(inSecMs ?? 0, SKEW_RETRY_MIN_MS), SKEW_RETRY_MAX_MS);
}
