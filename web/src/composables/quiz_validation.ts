/**
 * @fileoverview Shared runtime validators for quiz domain entities, headword
 * policies, and revision ranges used by both `quiz_api.ts` and
 * `quiz_storage.ts` without circular dependencies.
 */

import {
  QUIZ_CEFR_LEVELS,
  type QuizCefrLevel,
  type QuizOption,
  type QuizPrompt,
  type QuizQuestion,
  type QuizWordDiff,
} from '../quiz_types';
import type {CefrSource, IpaTranscription, WordSense} from '../types';

export const QUIZ_SEED_RE = /^[0-9a-f]{32}$/;
export const QUIZ_MAX_OFFSET = 2_147_483_647;
export const QUIZ_MIN_REVIEW_WORDS = 1;
export const QUIZ_MAX_REVIEW_WORDS = 5;
export const QUIZ_MAX_WORD_CODE_POINTS = 128;

const QUIZ_REVISION_FORMAT_RE = /^q1\.(?:0|[1-9][0-9]{0,19})$/;
const MAX_QUIZ_REVISION_UINT64 = '18446744073709551615';

const VALID_CEFR_LEVELS: ReadonlySet<string> = new Set<string>(QUIZ_CEFR_LEVELS);
const VALID_CEFR_SOURCES: ReadonlySet<string> = new Set<string>([
  'cefrj',
  'octanove',
  'curated',
  'inferred',
]);

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

export function isQuizWordDiff(value: unknown): value is QuizWordDiff {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5;
}

export function isQuizCefrLevel(value: unknown): value is QuizCefrLevel {
  return typeof value === 'string' && VALID_CEFR_LEVELS.has(value);
}

export function isCefrSource(value: unknown): value is CefrSource {
  return typeof value === 'string' && VALID_CEFR_SOURCES.has(value);
}

export function isIpaTranscription(value: unknown): value is IpaTranscription {
  if (!isObjectRecord(value)) {
    return false;
  }
  if (value.uk !== undefined && typeof value.uk !== 'string') {
    return false;
  }
  if (value.us !== undefined && typeof value.us !== 'string') {
    return false;
  }
  return true;
}

export function isWordSense(value: unknown): value is WordSense {
  if (!isObjectRecord(value) || !isNonEmptyString(value.pos)) {
    return false;
  }
  if (value.zh !== undefined && typeof value.zh !== 'string') {
    return false;
  }
  if (value.en !== undefined && typeof value.en !== 'string') {
    return false;
  }
  if (value.source !== undefined && typeof value.source !== 'string') {
    return false;
  }
  return true;
}

/**
 * Validates quiz dataset revision format (`q1.<uint64>` with no leading zeros
 * except `0` itself, and numeric value `<= 18446744073709551615`).
 */
export function isValidQuizRevision(value: unknown): value is string {
  if (typeof value !== 'string' || !QUIZ_REVISION_FORMAT_RE.test(value)) {
    return false;
  }
  const digits = value.slice(3);
  if (digits.length < MAX_QUIZ_REVISION_UINT64.length) {
    return true;
  }
  return digits <= MAX_QUIZ_REVISION_UINT64;
}

/**
 * Validates a quiz review headword against the server contract:
 * 1–128 Unicode code points, well-formed UTF-16 (no lone surrogates),
 * and verbatim (whitespace-only words are allowed).
 */
export function isValidQuizHeadword(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) {
    return false;
  }
  let codePoints = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= value.length) {
        return false;
      }
      const next = value.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) {
        return false;
      }
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
    codePoints += 1;
    if (codePoints > QUIZ_MAX_WORD_CODE_POINTS) {
      return false;
    }
  }
  return codePoints >= 1;
}

/**
 * Filters and deduplicates a review-word list using the shared headword policy
 * without altering the spelling of valid words.
 */
export function sanitizeReviewWords(raw: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (isValidQuizHeadword(item) && !seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
  }
  return result;
}

/**
 * Sanitizes and chunks review headwords into batches of at most
 * `QUIZ_MAX_REVIEW_WORDS` (5) distinct valid words per request.
 */
export function buildQuizReviewBatches(
  raw: readonly unknown[],
  maxBatchSize = QUIZ_MAX_REVIEW_WORDS,
): string[][] {
  const clean = sanitizeReviewWords(raw);
  const clampedSize = Math.max(
    QUIZ_MIN_REVIEW_WORDS,
    Math.min(QUIZ_MAX_REVIEW_WORDS, Math.trunc(maxBatchSize)),
  );
  const batches: string[][] = [];
  for (let i = 0; i < clean.length; i += clampedSize) {
    batches.push(clean.slice(i, i + clampedSize));
  }
  return batches;
}

/** Validates `QuizPrompt`. */
export function isQuizPrompt(raw: unknown): raw is QuizPrompt {
  if (!isObjectRecord(raw)) {
    return false;
  }
  if (
    !isPositiveInt(raw.id) ||
    !isNonEmptyString(raw.word) ||
    !isNonEmptyString(raw.pos) ||
    !isQuizWordDiff(raw.diff)
  ) {
    return false;
  }
  if (raw.cefr !== undefined && !isQuizCefrLevel(raw.cefr)) {
    return false;
  }
  if (raw.cefr_source !== undefined && !isCefrSource(raw.cefr_source)) {
    return false;
  }
  if (raw.ipa !== undefined && !isIpaTranscription(raw.ipa)) {
    return false;
  }
  return true;
}

/** Validates `QuizOption`, including `label === senses[label_sense_index].zh`. */
export function isQuizOption(raw: unknown): raw is QuizOption {
  if (!isObjectRecord(raw)) {
    return false;
  }
  if (
    !isPositiveInt(raw.id) ||
    !isNonEmptyString(raw.word) ||
    !isNonEmptyString(raw.label) ||
    !isNonEmptyString(raw.label_pos) ||
    !isNonNegativeInt(raw.label_sense_index) ||
    !isQuizWordDiff(raw.diff) ||
    !Array.isArray(raw.senses) ||
    raw.senses.length === 0
  ) {
    return false;
  }
  if (raw.cefr !== undefined && !isQuizCefrLevel(raw.cefr)) {
    return false;
  }
  if (raw.cefr_source !== undefined && !isCefrSource(raw.cefr_source)) {
    return false;
  }
  if (raw.ipa !== undefined && !isIpaTranscription(raw.ipa)) {
    return false;
  }
  if (raw.label_sense_index >= raw.senses.length) {
    return false;
  }
  for (const sense of raw.senses) {
    if (!isWordSense(sense)) {
      return false;
    }
  }
  const labeledSense = raw.senses[raw.label_sense_index] as WordSense;
  if (labeledSense.zh !== raw.label || labeledSense.pos !== raw.label_pos) {
    return false;
  }
  return true;
}

/**
 * Validates `QuizQuestion`:
 * - 4 options with distinct IDs,
 * - `answer_id === prompt.id` matching exactly one option,
 * - every option satisfies `isQuizOption` and `option.diff === prompt.diff`,
 * - `prompt.pos === correctOption.label_pos`.
 */
export function isQuizQuestion(raw: unknown): raw is QuizQuestion {
  if (!isObjectRecord(raw)) {
    return false;
  }
  if (!isQuizPrompt(raw.prompt) || !isPositiveInt(raw.answer_id)) {
    return false;
  }
  if (raw.answer_id !== raw.prompt.id) {
    return false;
  }
  if (!Array.isArray(raw.options) || raw.options.length !== 4) {
    return false;
  }
  const seenIds = new Set<number>();
  let correctOption: QuizOption | null = null;
  for (const candidate of raw.options) {
    if (!isQuizOption(candidate)) {
      return false;
    }
    if (candidate.diff !== raw.prompt.diff) {
      return false;
    }
    if (seenIds.has(candidate.id)) {
      return false;
    }
    seenIds.add(candidate.id);
    if (candidate.id === raw.answer_id) {
      correctOption = candidate;
    }
  }
  if (correctOption === null) {
    return false;
  }
  if (raw.prompt.pos !== correctOption.label_pos) {
    return false;
  }
  return true;
}
