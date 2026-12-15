/**
 * @fileoverview Local-only JSON backup export and import for quiz data
 * (`prefs`, `wrongBook`, `history`). In-progress sessions are intentionally
 * excluded, and import is Replace All only after strict validation.
 */

import type {QuizHistoryData, QuizPrefsData, QuizWrongBookData} from '../quiz_types';
import {
  formatLocalIsoDate,
  QUIZ_SCHEMA_VERSION,
  sanitizeQuizHistory,
  sanitizeQuizPrefs,
  sanitizeQuizWrongBook,
  type QuizBackupPayload,
} from './quiz_storage';

/** Application identifier stored in quiz backup envelopes. */
export const QUIZ_BACKUP_APP = 'open-daily-english';

/** Backup payload kind identifier stored in quiz backup envelopes. */
export const QUIZ_BACKUP_KIND = 'quiz-backup';

/** Supported backup envelope schema version (aligned with `QUIZ_SCHEMA_VERSION`). */
export const QUIZ_BACKUP_SCHEMA_VERSION = QUIZ_SCHEMA_VERSION;

/** Maximum allowed import file size (2 MiB), enforced before reading file contents. */
export const QUIZ_BACKUP_MAX_BYTES = 2 * 1024 * 1024;

/** Versioned JSON backup file envelope. */
export interface QuizBackupEnvelope {
  app: typeof QUIZ_BACKUP_APP;
  kind: typeof QUIZ_BACKUP_KIND;
  schemaVersion: number;
  exportedAt: string;
  datasetVersion: number | null;
  data: QuizBackupPayload;
}

/** Summary numbers computed from sanitized data for the pre-import preview. */
export interface QuizBackupPreview {
  exportedAt: string;
  datasetVersion: number | null;
  wrongBookTotal: number;
  wrongBookMastered: number;
  totalSessions: number;
  totalAnswered: number;
  totalCorrect: number;
}

/** Error codes returned by backup file / text validation. */
export type QuizBackupParseErrorCode =
  | 'file-too-large'
  | 'invalid-json'
  | 'wrong-format'
  | 'unsupported-version'
  | 'invalid-data';

/** Discriminated result of parsing and validating a quiz backup. */
export type QuizBackupParseResult =
  | {ok: true; envelope: QuizBackupEnvelope; preview: QuizBackupPreview}
  | {ok: false; code: QuizBackupParseErrorCode};

const DEFAULT_NOW = (): Date => new Date();

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidIsoTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !Number.isNaN(Date.parse(value));
}

function isValidDatasetVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function resolveDatasetVersion(
  explicit: number | null | undefined,
  wrongBook: QuizWrongBookData,
): number | null {
  if (isValidDatasetVersion(explicit)) {
    return explicit;
  }
  let maxVersion: number | null = null;
  for (const entry of Object.values(wrongBook.entries)) {
    if (isValidDatasetVersion(entry.datasetVersion)) {
      if (maxVersion === null || entry.datasetVersion > maxVersion) {
        maxVersion = entry.datasetVersion;
      }
    }
  }
  return maxVersion;
}

/** Builds the local-date backup filename (`open-daily-english-quiz-YYYY-MM-DD.json`). */
export function buildQuizBackupFilename(now: () => Date = DEFAULT_NOW): string {
  return `open-daily-english-quiz-${formatLocalIsoDate(now())}.json`;
}

/**
 * Builds a versioned backup envelope containing `prefs`, `wrongBook`, and
 * `history` (explicitly excluding any in-progress session).
 */
export function buildQuizBackupEnvelope(
  data: QuizBackupPayload,
  options: {datasetVersion?: number | null; now?: () => Date} = {},
): QuizBackupEnvelope {
  const now = options.now ?? DEFAULT_NOW;
  const cleanPrefs = sanitizeQuizPrefs(data.prefs);
  const cleanWrongBook = sanitizeQuizWrongBook(data.wrongBook);
  const cleanHistory = sanitizeQuizHistory(data.history, now);
  return {
    app: QUIZ_BACKUP_APP,
    kind: QUIZ_BACKUP_KIND,
    schemaVersion: QUIZ_BACKUP_SCHEMA_VERSION,
    exportedAt: now().toISOString(),
    datasetVersion: resolveDatasetVersion(options.datasetVersion, cleanWrongBook),
    data: {
      prefs: cleanPrefs,
      wrongBook: cleanWrongBook,
      history: cleanHistory,
    },
  };
}

/** Computes preview metrics from sanitized backup data so counts match what will be imported. */
export function buildQuizBackupPreview(envelope: QuizBackupEnvelope): QuizBackupPreview {
  const entries = Object.values(envelope.data.wrongBook.entries);
  let wrongBookMastered = 0;
  for (const entry of entries) {
    if (entry.status === 'mastered') {
      wrongBookMastered += 1;
    }
  }
  const {aggregates} = envelope.data.history;
  return {
    exportedAt: envelope.exportedAt,
    datasetVersion: envelope.datasetVersion,
    wrongBookTotal: entries.length,
    wrongBookMastered,
    totalSessions: aggregates.totalSessions,
    totalAnswered: aggregates.totalAnswered,
    totalCorrect: aggregates.totalCorrect,
  };
}

function hasValidPrefsStructure(raw: unknown): raw is Record<string, unknown> {
  if (!isPlainRecord(raw)) {
    return false;
  }
  if (typeof raw.mode !== 'string' || typeof raw.diff !== 'number' || typeof raw.roundSize !== 'number') {
    return false;
  }
  if (raw.decks !== undefined && !isPlainRecord(raw.decks)) {
    return false;
  }
  return true;
}

function hasValidWrongBookStructure(raw: unknown): raw is Record<string, unknown> {
  return isPlainRecord(raw) && isPlainRecord(raw.entries);
}

function hasValidHistoryStructure(raw: unknown): raw is Record<string, unknown> {
  if (!isPlainRecord(raw)) {
    return false;
  }
  if (
    !isPlainRecord(raw.aggregates) ||
    !Array.isArray(raw.dailyTrend) ||
    !Array.isArray(raw.recentSessions)
  ) {
    return false;
  }
  const {aggregates} = raw;
  if (
    typeof aggregates.totalSessions !== 'number' ||
    typeof aggregates.totalAnswered !== 'number' ||
    typeof aggregates.totalCorrect !== 'number' ||
    !isPlainRecord(aggregates.byDiff) ||
    !isPlainRecord(aggregates.byKind)
  ) {
    return false;
  }
  return true;
}

/**
 * Parses and validates raw JSON backup text.
 * Rejects structural defects instead of silently replacing broken sections with defaults,
 * then runs each valid section through the existing storage sanitizers.
 */
export function parseQuizBackupText(
  text: string,
  now: () => Date = DEFAULT_NOW,
): QuizBackupParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {ok: false, code: 'invalid-json'};
  }

  if (!isPlainRecord(parsed)) {
    return {ok: false, code: 'wrong-format'};
  }

  if (parsed.app !== QUIZ_BACKUP_APP || parsed.kind !== QUIZ_BACKUP_KIND) {
    return {ok: false, code: 'wrong-format'};
  }

  if (typeof parsed.schemaVersion !== 'number' || !Number.isInteger(parsed.schemaVersion)) {
    return {ok: false, code: 'wrong-format'};
  }
  if (parsed.schemaVersion !== QUIZ_BACKUP_SCHEMA_VERSION) {
    return {ok: false, code: 'unsupported-version'};
  }

  if (!isValidIsoTimestamp(parsed.exportedAt)) {
    return {ok: false, code: 'invalid-data'};
  }

  let datasetVersion: number | null = null;
  if (parsed.datasetVersion !== undefined && parsed.datasetVersion !== null) {
    if (!isValidDatasetVersion(parsed.datasetVersion)) {
      return {ok: false, code: 'invalid-data'};
    }
    datasetVersion = parsed.datasetVersion;
  }

  if (!isPlainRecord(parsed.data)) {
    return {ok: false, code: 'invalid-data'};
  }

  const rawPrefs = parsed.data.prefs;
  const rawWrongBook = parsed.data.wrongBook;
  const rawHistory = parsed.data.history;

  if (
    !hasValidPrefsStructure(rawPrefs) ||
    !hasValidWrongBookStructure(rawWrongBook) ||
    !hasValidHistoryStructure(rawHistory)
  ) {
    return {ok: false, code: 'invalid-data'};
  }

  const prefs: QuizPrefsData = sanitizeQuizPrefs(rawPrefs);
  const wrongBook: QuizWrongBookData = sanitizeQuizWrongBook(rawWrongBook);
  const history: QuizHistoryData = sanitizeQuizHistory(rawHistory, now);

  const envelope: QuizBackupEnvelope = {
    app: QUIZ_BACKUP_APP,
    kind: QUIZ_BACKUP_KIND,
    schemaVersion: QUIZ_BACKUP_SCHEMA_VERSION,
    exportedAt: parsed.exportedAt,
    datasetVersion,
    data: {prefs, wrongBook, history},
  };

  return {
    ok: true,
    envelope,
    preview: buildQuizBackupPreview(envelope),
  };
}

/**
 * Validates file size (≤ 2 MiB before reading), reads the text, and parses the backup.
 */
export async function parseQuizBackupFile(
  file: Pick<File, 'size' | 'text'>,
  now: () => Date = DEFAULT_NOW,
): Promise<QuizBackupParseResult> {
  if (!Number.isFinite(file.size) || file.size > QUIZ_BACKUP_MAX_BYTES) {
    return {ok: false, code: 'file-too-large'};
  }
  let text: string;
  try {
    text = await file.text();
  } catch {
    return {ok: false, code: 'invalid-json'};
  }
  return parseQuizBackupText(text, now);
}

/** Outcome returned by `downloadQuizBackup`. */
export type QuizBackupDownloadResult = 'ok' | 'too-large' | 'failed';

/**
 * Triggers a local-only browser download of the compactly serialized backup envelope
 * using `Blob` + `URL.createObjectURL`, refusing exports over the 2 MiB import limit
 * and revoking the object URL immediately afterwards.
 */
export function downloadQuizBackup(
  envelope: QuizBackupEnvelope,
  filename: string,
): QuizBackupDownloadResult {
  const blob = new Blob([JSON.stringify(envelope)], {type: 'application/json'});
  if (blob.size > QUIZ_BACKUP_MAX_BYTES) {
    return 'too-large';
  }
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return 'failed';
  }
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.className = 'sr-only';
  document.body.appendChild(anchor);
  try {
    anchor.click();
    return 'ok';
  } finally {
    anchor.remove();
    if (typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(objectUrl);
    }
  }
}
