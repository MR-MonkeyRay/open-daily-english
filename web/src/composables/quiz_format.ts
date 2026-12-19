/**
 * @fileoverview Pure formatting and prioritization helpers for quiz summary,
 * wrong-book, and history panels (browser-local dates, locale-aware numbers,
 * durations, and practice word selection).
 */

import type {QuizDiff, QuizExamTag, WrongBookEntry} from '../quiz_types';
import {examTagLabel} from './exam_tags';
import {formatInteger, formatPercent} from './format';
import type {Locale} from './i18n';
import {isWrongBookEntryActive} from './quiz_storage';

/** Formats a canonical quiz exam word-list tag using the shared localized exam tag labels. */
export function formatQuizTagLabel(tag: QuizExamTag): string {
  return examTagLabel(tag) ?? tag.toUpperCase();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * View-only masking: replaces case-insensitive whole-word occurrences of
 * `word` inside `label` with `"…"` so pre-reveal prompts/options never leak
 * the answer spelling (e.g. `"第一个字母 A"` for `"a"` or `"(计算机)BASIC语言"`
 * for `"basic"`).
 */
export function maskQuizPromptWord(label: string, word: string): string {
  const trimmed = word.trim();
  if (!label || !trimmed) {
    return label;
  }
  const pattern = new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(trimmed)}(?![A-Za-z0-9_])`, 'gi');
  return label.replace(pattern, '…');
}

/** Formats a quiz difficulty tier label (`0` = Mixed, `1..4` = A1..B2, `5` = C1–C2). */
export function formatQuizDiffLabel(diff: QuizDiff, locale: Locale): string {
  if (diff === 0) {
    return locale === 'zh-CN' ? '混合' : 'Mixed';
  }
  if (diff === 1) {
    return 'A1';
  }
  if (diff === 2) {
    return 'A2';
  }
  if (diff === 3) {
    return 'B1';
  }
  if (diff === 4) {
    return 'B2';
  }
  return 'C1–C2';
}

/** Formats an accuracy ratio using `formatPercent`, returning `'—'` when `answered <= 0`. */
export function formatQuizAccuracy(correct: number, answered: number, locale: Locale): string {
  if (!Number.isFinite(answered) || answered <= 0) {
    return '—';
  }
  const clamped = Math.max(0, Math.min(correct, answered));
  return formatPercent(clamped / answered, locale);
}

/** Formats a round duration in milliseconds using locale-aware integer grouping. */
export function formatQuizDuration(durationMs: number, locale: Locale): string {
  if (!Number.isFinite(durationMs) || durationMs < 0) {
    return locale === 'zh-CN' ? '0 秒' : '0s';
  }
  const totalSec = Math.round(durationMs / 1000);
  if (totalSec < 60) {
    const secStr = formatInteger(totalSec, locale);
    return locale === 'zh-CN' ? `${secStr} 秒` : `${secStr}s`;
  }
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  const minStr = formatInteger(minutes, locale);
  if (seconds === 0) {
    return locale === 'zh-CN' ? `${minStr} 分钟` : `${minStr}m`;
  }
  const secStr = formatInteger(seconds, locale);
  return locale === 'zh-CN' ? `${minStr} 分 ${secStr} 秒` : `${minStr}m ${secStr}s`;
}

/** Formats an ISO timestamp as a browser-local date and time (`YYYY/MM/DD HH:mm` / `MMM D, YYYY, HH:mm`). */
export function formatLocalDateTime(iso: string, locale: Locale): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) {
    return iso;
  }
  const yyyy = String(dt.getFullYear()).padStart(4, '0');
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  const hh = String(dt.getHours()).padStart(2, '0');
  const min = String(dt.getMinutes()).padStart(2, '0');
  if (locale === 'zh-CN') {
    return `${yyyy}/${mm}/${dd} ${hh}:${min}`;
  }
  try {
    const datePart = new Intl.DateTimeFormat('en', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(dt);
    return `${datePart}, ${hh}:${min}`;
  } catch {
    return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
  }
}

/** Formats a local `YYYY-MM-DD` calendar date concisely for trend labels. */
export function formatTrendAxisDate(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length === 3) {
    return `${parts[1]}-${parts[2]}`;
  }
  return isoDate;
}

function compareByLastSeenAsc(a: WrongBookEntry, b: WrongBookEntry): number {
  const seenDiff = Date.parse(a.lastSeenAt) - Date.parse(b.lastSeenAt);
  if (Number.isFinite(seenDiff) && seenDiff !== 0) {
    return seenDiff;
  }
  if (a.lastSeenAt !== b.lastSeenAt) {
    return a.lastSeenAt < b.lastSeenAt ? -1 : 1;
  }
  return a.word < b.word ? -1 : a.word > b.word ? 1 : 0;
}

function compareMissedPriority(a: WrongBookEntry, b: WrongBookEntry): number {
  if (a.wrongCount !== b.wrongCount) {
    return b.wrongCount - a.wrongCount;
  }
  return compareByLastSeenAsc(a, b);
}

/**
 * Selects up to `limit` active wrong-book headwords for practice.
 *
 * Groups active entries by ascending `correctStreak` so untested (0/2) words
 * precede partially mastered (1/2) words. Within each streak tier, missed words
 * (`wrongCount > 0`, ordered by highest `wrongCount` then oldest `lastSeenAt`)
 * and manually added words (`wrongCount === 0`, ordered by oldest `lastSeenAt`)
 * are interleaved 1:1 so manually added words get their turn behind long missed
 * lists without starving missed words.
 */
export function selectPracticeWords(
  entries: Readonly<Record<string, WrongBookEntry>>,
  limit: number,
): string[] {
  if (limit <= 0) {
    return [];
  }
  const byStreak = new Map<number, {missed: WrongBookEntry[]; manual: WrongBookEntry[]}>();
  for (const entry of Object.values(entries)) {
    if (!isWrongBookEntryActive(entry)) {
      continue;
    }
    let bucket = byStreak.get(entry.correctStreak);
    if (!bucket) {
      bucket = {missed: [], manual: []};
      byStreak.set(entry.correctStreak, bucket);
    }
    if (entry.wrongCount > 0) {
      bucket.missed.push(entry);
    } else {
      bucket.manual.push(entry);
    }
  }

  const result: string[] = [];
  const streaks = Array.from(byStreak.keys()).sort((a, b) => a - b);
  for (const streak of streaks) {
    const bucket = byStreak.get(streak)!;
    bucket.missed.sort(compareMissedPriority);
    bucket.manual.sort(compareByLastSeenAsc);
    const maxLen = Math.max(bucket.missed.length, bucket.manual.length);
    for (let i = 0; i < maxLen && result.length < limit; i += 1) {
      if (i < bucket.missed.length) {
        result.push(bucket.missed[i]!.word);
      }
      if (result.length < limit && i < bucket.manual.length) {
        result.push(bucket.manual[i]!.word);
      }
    }
    if (result.length >= limit) {
      break;
    }
  }
  return result;
}
