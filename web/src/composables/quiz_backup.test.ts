/**
 * @fileoverview Unit tests for `composables/quiz_backup.ts`: envelope building,
 * local-date filenames, Blob download + URL revocation, 2 MiB size rejection
 * before reading, strict structural validation, sanitization + preview counts,
 * legacy shape compatibility, and export/import round-tripping.
 */

import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  buildQuizBackupEnvelope,
  buildQuizBackupFilename,
  downloadQuizBackup,
  parseQuizBackupFile,
  parseQuizBackupText,
  QUIZ_BACKUP_APP,
  QUIZ_BACKUP_KIND,
  QUIZ_BACKUP_MAX_BYTES,
  QUIZ_BACKUP_SCHEMA_VERSION,
} from './quiz_backup';
import {createQuizStorage, type QuizBackupPayload} from './quiz_storage';

const FIXED_NOW = (): Date => new Date(2026, 11, 14, 15, 30, 0); // local 2026-12-14 15:30

function createSamplePayload(): QuizBackupPayload {
  const store = createQuizStorage({storage: null, now: FIXED_NOW});
  store.updatePrefs({mode: 'listen-zh', diff: 3, roundSize: 20, avoidMastered: false});
  store.saveDeckCursor(3, {
    seed: '00000000000000000000000000000007',
    revision: 'q1.42',
    nextOffset: 10,
    candidateTotal: 120,
    updatedAt: '2026-12-14T07:30:00.000Z',
  });
  store.recordWrong({
    word: 'harbor',
    id: 101,
    datasetVersion: 42,
    diff: 2,
    cefr: 'B1',
    senses: [{pos: 'n', zh: '港口', en: 'a sheltered port'}],
  });
  store.recordWrong({
    word: 'resilient',
    id: 102,
    datasetVersion: 42,
    diff: 4,
    cefr: 'B2',
    senses: [{pos: 'adj', zh: '坚韧的', en: 'able to recover quickly'}],
  });
  store.markMastered('resilient');
  store.completeSession({
    sessionId: 'sess-b1',
    source: 'random',
    mode: 'en-zh',
    diff: 3,
    durationMs: 45_000,
    completedAt: FIXED_NOW().toISOString(),
    outcomes: [
      {diff: 3, kind: 'en-zh', correct: true},
      {diff: 3, kind: 'en-zh', correct: true},
      {diff: 3, kind: 'listen-zh', correct: false},
    ],
    wrongWords: ['harbor'],
  });
  return store.exportSnapshot();
}

describe('composables/quiz_backup.ts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('builds local-date filenames and round-trips exported data without including session', () => {
    expect(buildQuizBackupFilename(FIXED_NOW)).toBe('open-daily-english-quiz-2026-12-14.json');

    const payload = createSamplePayload();
    const envelope = buildQuizBackupEnvelope(payload, {
      datasetVersion: 42,
      now: FIXED_NOW,
    });

    expect(envelope.app).toBe(QUIZ_BACKUP_APP);
    expect(envelope.kind).toBe(QUIZ_BACKUP_KIND);
    expect(envelope.schemaVersion).toBe(QUIZ_BACKUP_SCHEMA_VERSION);
    expect(envelope.datasetVersion).toBe(42);
    expect('session' in envelope.data).toBe(false);

    const parsed = parseQuizBackupText(JSON.stringify(envelope), FIXED_NOW);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.envelope.data).toEqual(payload);
    expect(parsed.preview).toEqual({
      exportedAt: envelope.exportedAt,
      datasetVersion: 42,
      wrongBookTotal: 2,
      wrongBookMastered: 1,
      totalSessions: 1,
      totalAnswered: 3,
      totalCorrect: 2,
    });
  });

  it('rejects files larger than 2 MiB without calling file.text()', async () => {
    const textSpy = vi.fn(async () => '{}');
    const oversizedFile = {
      size: QUIZ_BACKUP_MAX_BYTES + 1,
      text: textSpy,
    };

    const result = await parseQuizBackupFile(oversizedFile, FIXED_NOW);
    expect(result).toEqual({ok: false, code: 'file-too-large'});
    expect(textSpy).not.toHaveBeenCalled();

    // Exactly 2 MiB is allowed to be read.
    const boundaryEnvelope = buildQuizBackupEnvelope(createSamplePayload(), {now: FIXED_NOW});
    const boundaryTextSpy = vi.fn(async () => JSON.stringify(boundaryEnvelope));
    const boundaryResult = await parseQuizBackupFile(
      {size: QUIZ_BACKUP_MAX_BYTES, text: boundaryTextSpy},
      FIXED_NOW,
    );
    expect(boundaryTextSpy).toHaveBeenCalledTimes(1);
    expect(boundaryResult.ok).toBe(true);
  });

  it('rejects invalid JSON, wrong app/kind, unsupported version 2, and invalid structures', () => {
    const valid = buildQuizBackupEnvelope(createSamplePayload(), {now: FIXED_NOW});

    expect(parseQuizBackupText('{not-json', FIXED_NOW)).toEqual({
      ok: false,
      code: 'invalid-json',
    });

    expect(parseQuizBackupText(JSON.stringify({...valid, app: 'other-app'}), FIXED_NOW)).toEqual({
      ok: false,
      code: 'wrong-format',
    });

    expect(parseQuizBackupText(JSON.stringify({...valid, kind: 'wrong-kind'}), FIXED_NOW)).toEqual({
      ok: false,
      code: 'wrong-format',
    });

    expect(parseQuizBackupText(JSON.stringify({...valid, schemaVersion: 2}), FIXED_NOW)).toEqual({
      ok: false,
      code: 'unsupported-version',
    });

    // Invalid wrong-book structures must be rejected, not silently defaulted.
    expect(
      parseQuizBackupText(
        JSON.stringify({...valid, data: {...valid.data, wrongBook: {entries: []}}}),
        FIXED_NOW,
      ),
    ).toEqual({ok: false, code: 'invalid-data'});

    expect(
      parseQuizBackupText(
        JSON.stringify({...valid, data: {...valid.data, wrongBook: null}}),
        FIXED_NOW,
      ),
    ).toEqual({ok: false, code: 'invalid-data'});

    expect(
      parseQuizBackupText(
        JSON.stringify({...valid, data: {...valid.data, prefs: {decks: []}}}),
        FIXED_NOW,
      ),
    ).toEqual({ok: false, code: 'invalid-data'});

    expect(
      parseQuizBackupText(
        JSON.stringify({
          ...valid,
          data: {...valid.data, history: {...valid.data.history, dailyTrend: 'bad'}},
        }),
        FIXED_NOW,
      ),
    ).toEqual({ok: false, code: 'invalid-data'});
  });

  it('imports old-shape prefs without avoidMastered (and history without listen-zh) with defaults applied, and computes preview from sanitized entries', () => {
    const legacyEnvelope = {
      app: QUIZ_BACKUP_APP,
      kind: QUIZ_BACKUP_KIND,
      schemaVersion: 1,
      exportedAt: '2026-12-10T10:00:00.000Z',
      datasetVersion: 40,
      data: {
        prefs: {
          mode: 'zh-en',
          diff: 2,
          roundSize: 10,
          decks: {},
          // avoidMastered intentionally absent (Phase 2 shape)
        },
        wrongBook: {
          entries: {
            harbor: {
              word: 'harbor',
              id: 101,
              datasetVersion: 40,
              diff: 2,
              senses: [{pos: 'n', zh: '港口', en: 'port'}],
              wrongCount: 2,
              correctStreak: 2,
              status: 'mastered',
              firstWrongAt: '2026-12-01T00:00:00.000Z',
              lastWrongAt: '2026-12-02T00:00:00.000Z',
              lastSeenAt: '2026-12-03T00:00:00.000Z',
              updatedAt: '2026-12-03T00:00:00.000Z',
            },
            // Invalid individual entry cleaned out by sanitizer -> preview reflects only the 1 valid word.
            corrupt: {word: 'corrupt', id: 'bad-id'},
          },
        },
        history: {
          aggregates: {
            totalSessions: 4,
            totalAnswered: 40,
            totalCorrect: 30,
            byDiff: {
              1: {answered: 40, correct: 30},
              2: {answered: 0, correct: 0},
              3: {answered: 0, correct: 0},
              4: {answered: 0, correct: 0},
              5: {answered: 0, correct: 0},
            },
            byKind: {
              'en-zh': {answered: 20, correct: 15},
              'zh-en': {answered: 20, correct: 15},
              // listen-zh intentionally absent (Phase 2 shape)
            },
          },
          dailyTrend: [{date: '2026-12-10', sessions: 4, answered: 40, correct: 30}],
          recentSessions: [],
        },
      },
    };

    const parsed = parseQuizBackupText(JSON.stringify(legacyEnvelope), FIXED_NOW);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.envelope.data.prefs.avoidMastered).toBe(true);
    expect(parsed.envelope.data.prefs.mode).toBe('zh-en');
    expect(parsed.envelope.data.history.aggregates.byKind['listen-zh']).toEqual({
      answered: 0,
      correct: 0,
    });
    expect(Object.keys(parsed.envelope.data.wrongBook.entries)).toEqual(['harbor']);
    expect(parsed.preview).toEqual({
      exportedAt: '2026-12-10T10:00:00.000Z',
      datasetVersion: 40,
      wrongBookTotal: 1,
      wrongBookMastered: 1,
      totalSessions: 4,
      totalAnswered: 40,
      totalCorrect: 30,
    });
  });

  it('downloads compact JSON via Blob + URL.createObjectURL, revokes URL, and refuses exports over 2 MiB', async () => {
    let capturedBlob: Blob | null = null;
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((obj) => {
      capturedBlob = obj as Blob;
      return 'blob:mock-backup';
    });
    const revokeUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const envelope = buildQuizBackupEnvelope(createSamplePayload(), {now: FIXED_NOW});
    const result = downloadQuizBackup(envelope, 'open-daily-english-quiz-2026-12-14.json');

    expect(result).toBe('ok');
    expect(createUrlSpy).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeUrlSpy).toHaveBeenCalledWith('blob:mock-backup');
    expect(capturedBlob).not.toBeNull();
    // Serialized compactly without pretty-print newlines/indentation.
    const rawText = await (capturedBlob as unknown as Blob).text();
    expect(rawText).toBe(JSON.stringify(envelope));
    expect(rawText).not.toContain('\n  ');
    // Temporary anchor removed from DOM.
    expect(document.querySelector('a[download="open-daily-english-quiz-2026-12-14.json"]')).toBeNull();

    // Exports exceeding 2 MiB are rejected before creating a Blob URL or triggering download.
    createUrlSpy.mockClear();
    clickSpy.mockClear();
    const hugeEnvelope = buildQuizBackupEnvelope(createSamplePayload(), {now: FIXED_NOW});
    hugeEnvelope.data.wrongBook.entries['harbor']!.senses[0]!.en = 'x'.repeat(
      QUIZ_BACKUP_MAX_BYTES + 100,
    );
    expect(downloadQuizBackup(hugeEnvelope, 'too-big.json')).toBe('too-large');
    expect(createUrlSpy).not.toHaveBeenCalled();
    expect(clickSpy).not.toHaveBeenCalled();
  });

  it('round-trips manual 0-miss and paused entries, excludes paused from mastered preview, and cleans invalid mixtures on import', () => {
    const store = createQuizStorage({storage: null, now: FIXED_NOW});
    store.addToPractice({
      word: 'serendipity',
      id: 201,
      datasetVersion: 42,
      diff: 4,
      senses: [{pos: 'n', zh: '机缘巧合'}],
    });
    store.recordWrong({
      word: 'harbor',
      id: 202,
      datasetVersion: 42,
      diff: 3,
      senses: [{pos: 'n', zh: '港口'}],
    });
    store.recordCorrect('harbor');
    store.removeFromPractice('harbor'); // paused with wrongCount=1, correctStreak=1
    store.recordWrong({
      word: 'resilient',
      id: 203,
      datasetVersion: 42,
      diff: 4,
      senses: [{pos: 'adj', zh: '坚韧的'}],
    });
    store.markMastered('resilient');

    const envelope = buildQuizBackupEnvelope(store.exportSnapshot(), {
      datasetVersion: 42,
      now: FIXED_NOW,
    });
    expect(envelope.schemaVersion).toBe(1);
    expect(envelope.data.wrongBook.entries['serendipity']?.wrongCount).toBe(0);
    expect(envelope.data.wrongBook.entries['serendipity']?.firstWrongAt).toBeUndefined();
    expect(envelope.data.wrongBook.entries['harbor']?.paused).toBe(true);

    // Inject an invalid mixture into the raw backup text and verify parse cleans it out.
    const rawWithInvalid = JSON.parse(JSON.stringify(envelope)) as Record<string, unknown>;
    const rawEntries = (rawWithInvalid.data as {wrongBook: {entries: Record<string, unknown>}})
      .wrongBook.entries;
    rawEntries['corrupt'] = {
      word: 'corrupt',
      id: 204,
      datasetVersion: 42,
      diff: 3,
      senses: [],
      wrongCount: 0,
      correctStreak: 0,
      status: 'active',
      firstWrongAt: FIXED_NOW().toISOString(),
      lastWrongAt: FIXED_NOW().toISOString(),
      lastSeenAt: FIXED_NOW().toISOString(),
      updatedAt: FIXED_NOW().toISOString(),
    };

    const parsed = parseQuizBackupText(JSON.stringify(rawWithInvalid), FIXED_NOW);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(Object.keys(parsed.envelope.data.wrongBook.entries).sort()).toEqual([
      'harbor',
      'resilient',
      'serendipity',
    ]);
    expect(parsed.envelope.data.wrongBook.entries['harbor']?.paused).toBe(true);
    expect(parsed.envelope.data.wrongBook.entries['serendipity']?.wrongCount).toBe(0);
    // Preview counts all 3 entries in total, and only 'resilient' as mastered (not paused 'harbor').
    expect(parsed.preview.wrongBookTotal).toBe(3);
    expect(parsed.preview.wrongBookMastered).toBe(1);
  });

  it('round-trips answered flags on 0-miss paused and manually mastered entries', () => {
    const store = createQuizStorage({storage: null, now: FIXED_NOW});
    // Answered right twice -> mastered -> re-queued -> paused with streak 0 and answered: true.
    store.addToPractice({
      word: 'eloquent',
      id: 301,
      datasetVersion: 42,
      diff: 4,
      senses: [{pos: 'adj', zh: '雄辩的'}],
    });
    store.recordCorrect('eloquent');
    store.recordCorrect('eloquent');
    store.addToPractice({
      word: 'eloquent',
      id: 301,
      datasetVersion: 42,
      diff: 4,
      senses: [{pos: 'adj', zh: '雄辩的'}],
    });
    store.removeFromPractice('eloquent');

    // Manually added -> marked mastered by hand -> answered: false.
    store.addToPractice({
      word: 'candid',
      id: 302,
      datasetVersion: 42,
      diff: 3,
      senses: [{pos: 'adj', zh: '坦率的'}],
    });
    store.markMastered('candid');

    const envelope = buildQuizBackupEnvelope(store.exportSnapshot(), {
      datasetVersion: 42,
      now: FIXED_NOW,
    });
    const parsed = parseQuizBackupText(JSON.stringify(envelope), FIXED_NOW);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.envelope.data.wrongBook.entries['eloquent']?.paused).toBe(true);
    expect(parsed.envelope.data.wrongBook.entries['eloquent']?.answered).toBe(true);
    expect(parsed.envelope.data.wrongBook.entries['candid']?.status).toBe('mastered');
    expect(parsed.envelope.data.wrongBook.entries['candid']?.answered).toBe(false);
    expect(parsed.preview.wrongBookTotal).toBe(2);
    expect(parsed.preview.wrongBookMastered).toBe(1);
  });
});
