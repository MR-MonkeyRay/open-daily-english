<template>
  <section class="quiz-history" :aria-label="t('quiz.history.heading')">
    <!-- Empty history state -->
    <div v-if="isEmpty" class="empty-state-card quiz-history-empty">
      <span class="empty-state-medallion" aria-hidden="true">
        <AppIcon name="chart-column" :size="20" class="empty-state-icon" />
      </span>
      <h3 class="quiz-placeholder-title">{{ t('quiz.history.emptyTitle') }}</h3>
      <p class="empty-state-text">{{ t('quiz.history.emptyBody') }}</p>
      <button
        type="button"
        class="btn btn-primary quiz-history-empty-cta"
        @click="emit('go-to-start')"
      >
        {{ t('quiz.history.emptyCta') }}
      </button>
    </div>

    <template v-else>
      <!-- Lifetime totals -->
      <dl class="quiz-history-kpis tabular-nums">
        <div class="quiz-card quiz-kpi-card">
          <dt class="quiz-kpi-label">{{ t('quiz.history.totalSessions') }}</dt>
          <dd class="quiz-kpi-value" data-kpi="sessions">{{ formattedSessions }}</dd>
        </div>
        <div class="quiz-card quiz-kpi-card">
          <dt class="quiz-kpi-label">{{ t('quiz.history.totalAnswered') }}</dt>
          <dd class="quiz-kpi-value" data-kpi="answered">{{ formattedAnswered }}</dd>
        </div>
        <div class="quiz-card quiz-kpi-card">
          <dt class="quiz-kpi-label">{{ t('quiz.history.totalCorrect') }}</dt>
          <dd class="quiz-kpi-value" data-kpi="correct">{{ formattedCorrect }}</dd>
        </div>
        <div class="quiz-card quiz-kpi-card">
          <dt class="quiz-kpi-label">{{ t('quiz.history.overallAccuracy') }}</dt>
          <dd class="quiz-kpi-value is-accent" data-kpi="accuracy">{{ formattedAccuracy }}</dd>
        </div>
      </dl>

      <!-- Accuracy by difficulty & direction -->
      <div class="quiz-history-buckets-grid">
        <section class="quiz-card quiz-bucket-card" :aria-label="t('quiz.history.byDiffHeading')">
          <h3 class="quiz-card-heading">{{ t('quiz.history.byDiffHeading') }}</h3>
          <ul class="quiz-bucket-list tabular-nums">
            <li
              v-for="row in diffRows"
              :key="row.diff"
              class="quiz-bucket-row"
              :data-diff-bucket="row.diff"
            >
              <div class="quiz-bucket-row-head">
                <span class="quiz-bucket-name">{{ row.label }}</span>
                <span class="quiz-bucket-counts">
                  {{
                    t('quiz.history.bucketCount', {
                      correct: row.correctText,
                      answered: row.answeredText,
                    })
                  }}
                </span>
                <span class="quiz-bucket-pct">{{ row.accuracyText }}</span>
              </div>
              <progress
                class="quiz-meter"
                :value="row.answered > 0 ? row.correct : 0"
                :max="row.answered > 0 ? row.answered : 1"
                aria-hidden="true"
              />
            </li>
          </ul>
        </section>

        <section class="quiz-card quiz-bucket-card" :aria-label="t('quiz.history.byKindHeading')">
          <h3 class="quiz-card-heading">{{ t('quiz.history.byKindHeading') }}</h3>
          <ul class="quiz-bucket-list tabular-nums">
            <li
              v-for="row in kindRows"
              :key="row.kind"
              class="quiz-bucket-row"
              :data-kind-bucket="row.kind"
            >
              <div class="quiz-bucket-row-head">
                <span class="quiz-bucket-name">{{ row.label }}</span>
                <span class="quiz-bucket-counts">
                  {{
                    t('quiz.history.bucketCount', {
                      correct: row.correctText,
                      answered: row.answeredText,
                    })
                  }}
                </span>
                <span class="quiz-bucket-pct">{{ row.accuracyText }}</span>
              </div>
              <progress
                class="quiz-meter"
                :value="row.answered > 0 ? row.correct : 0"
                :max="row.answered > 0 ? row.answered : 1"
                aria-hidden="true"
              />
            </li>
          </ul>
        </section>
      </div>

      <!-- 90-day daily trend (plain SVG + accessible text alternative table) -->
      <section class="quiz-card quiz-trend-card" :aria-label="t('quiz.history.trendHeading')">
        <div class="quiz-trend-head">
          <h3 class="quiz-card-heading">{{ t('quiz.history.trendHeading') }}</h3>
          <div v-if="trendRows.length > 0" class="quiz-trend-legend" aria-hidden="true">
            <span class="quiz-trend-legend-item">
              <span class="quiz-trend-swatch is-answered" />
              <span>{{ t('quiz.history.trendLegendAnswered') }}</span>
            </span>
            <span class="quiz-trend-legend-item">
              <span class="quiz-trend-swatch is-accuracy" />
              <span>{{ t('quiz.history.trendLegendAccuracy') }}</span>
            </span>
          </div>
        </div>

        <p v-if="trendRows.length === 0" class="empty-state-text quiz-trend-empty">
          {{ t('quiz.history.trendEmpty') }}
        </p>

        <template v-else>
          <div ref="trendWrapRef" class="quiz-trend-chart-wrap">
            <svg
              class="quiz-trend-svg tabular-nums"
              :width="chartWidth"
              :height="CHART_HEIGHT"
              :viewBox="svgViewBox"
              role="img"
              :aria-label="trendAriaLabel"
            >
              <!-- Horizontal accuracy guides: 100%, 50%, 0% -->
              <line
                v-for="guide in TREND_GUIDES"
                :key="guide.pct"
                class="quiz-trend-grid"
                :x1="trendChart.plotLeft"
                :x2="trendChart.plotRight"
                :y1="guide.y"
                :y2="guide.y"
              />
              <text
                v-for="guide in TREND_GUIDES"
                :key="`acc-${guide.pct}`"
                class="quiz-trend-axis-label"
                :x="trendChart.rightLabelX"
                :y="guide.y + 4"
                text-anchor="end"
              >
                {{ guide.label }}
              </text>

              <!-- Left answered scale: max and 0 -->
              <text
                class="quiz-trend-axis-label"
                :x="trendChart.leftLabelX"
                y="20"
                text-anchor="end"
              >
                {{ formattedMaxTrendAnswered }}
              </text>
              <text
                class="quiz-trend-axis-label"
                :x="trendChart.leftLabelX"
                y="152"
                text-anchor="end"
              >
                0
              </text>

              <!-- Daily answered bars (active days only on 90-day local-calendar axis) -->
              <rect
                v-for="bar in trendChart.bars"
                :key="bar.date"
                class="quiz-trend-bar"
                :data-date="bar.date"
                :data-slot="bar.slotIndex"
                :x="bar.x"
                :y="bar.y"
                :width="bar.width"
                :height="bar.height"
                :rx="trendChart.barRx"
              >
                <title>{{ bar.tooltip }}</title>
              </rect>

              <!-- Daily accuracy segments (consecutive active days only; no lines across gaps) -->
              <polyline
                v-for="(pointsAttr, segIdx) in trendChart.lineSegments"
                :key="`seg-${segIdx}`"
                class="quiz-trend-line"
                :points="pointsAttr"
                fill="none"
              />
              <circle
                v-for="pt in trendChart.points"
                :key="`pt-${pt.date}`"
                class="quiz-trend-dot"
                :data-date="pt.date"
                :data-slot="pt.slotIndex"
                :cx="pt.cx"
                :cy="pt.cy"
                :r="trendChart.dotRadius"
              >
                <title>{{ pt.tooltip }}</title>
              </circle>

              <!-- X-axis date labels (first day, middle, today) -->
              <text
                v-for="tick in trendChart.xTicks"
                :key="`tick-${tick.date}`"
                class="quiz-trend-axis-label"
                :data-date="tick.date"
                :x="tick.x"
                y="170"
                :text-anchor="tick.anchor"
              >
                {{ tick.label }}
              </text>
            </svg>
          </div>

          <table class="sr-only quiz-trend-table">
            <caption>{{ t('quiz.history.trendHeading') }}</caption>
            <thead>
              <tr>
                <th scope="col">{{ t('quiz.history.trendColDate') }}</th>
                <th scope="col">{{ t('quiz.history.trendColSessions') }}</th>
                <th scope="col">{{ t('quiz.history.trendColAnswered') }}</th>
                <th scope="col">{{ t('quiz.history.trendColCorrect') }}</th>
                <th scope="col">{{ t('quiz.history.trendColAccuracy') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in trendRows" :key="row.date">
                <td>{{ row.date }}</td>
                <td>{{ row.sessionsText }}</td>
                <td>{{ row.answeredText }}</td>
                <td>{{ row.correctText }}</td>
                <td>{{ row.accuracyText }}</td>
              </tr>
            </tbody>
          </table>
        </template>
      </section>

      <!-- Recent rounds -->
      <section
        v-if="recentRows.length > 0"
        class="quiz-card quiz-recent-card"
        :aria-label="t('quiz.history.recentHeading')"
      >
        <h3 class="quiz-card-heading">{{ t('quiz.history.recentHeading') }}</h3>
        <ul class="quiz-recent-list tabular-nums">
          <li
            v-for="item in recentRows"
            :key="item.sessionId"
            class="quiz-recent-item"
          >
            <div class="quiz-recent-main">
              <span class="quiz-recent-date">{{ item.dateText }}</span>
              <div class="quiz-recent-tags">
                <span class="quiz-meta-chip" data-recent-chip="source">{{ item.sourceText }}</span>
                <span class="quiz-meta-chip" data-recent-chip="mode">{{ item.modeText }}</span>
                <span
                  v-if="item.diffText"
                  class="quiz-meta-chip"
                  data-recent-chip="diff"
                >
                  {{ item.diffText }}
                </span>
                <span
                  v-if="item.tagText"
                  class="quiz-meta-chip"
                  data-recent-chip="tag"
                >
                  {{ item.tagText }}
                </span>
              </div>
            </div>
            <div class="quiz-recent-result">
              <span class="quiz-recent-score">{{ item.scoreText }}</span>
              <span class="quiz-recent-accuracy">{{ item.accuracyText }}</span>
              <span class="quiz-recent-duration">{{ item.durationText }}</span>
            </div>
          </li>
        </ul>
      </section>
    </template>

    <!-- Local data management (always accessible so users can clear wrong book / prefs too) -->
    <section
      class="quiz-card quiz-manage-card"
      :aria-label="t('quiz.history.manageHeading')"
    >
      <h3 class="quiz-card-heading">{{ t('quiz.history.manageHeading') }}</h3>

      <div
        v-if="clearBannerText"
        ref="clearBannerRef"
        class="notice-banner quiz-clear-banner"
        :class="clearBannerClass"
        :role="clearOutcome?.result === 'failed' ? 'alert' : 'status'"
        tabindex="-1"
      >
        <AppIcon name="alert" :size="15" />
        <span>{{ clearBannerText }}</span>
      </div>

      <div
        v-if="backupBannerText"
        ref="backupBannerRef"
        class="notice-banner quiz-backup-banner"
        :class="backupBannerClass"
        :role="backupOutcome?.tone === 'error' ? 'alert' : 'status'"
        tabindex="-1"
      >
        <AppIcon name="alert" :size="15" />
        <span>{{ backupBannerText }}</span>
      </div>

      <div class="quiz-manage-actions">
        <button
          type="button"
          class="btn btn-secondary quiz-export-backup-btn"
          @click="handleExportBackup"
        >
          {{ t('quiz.backup.exportBtn') }}
        </button>
        <button
          ref="importBackupBtnRef"
          type="button"
          class="btn btn-secondary quiz-import-backup-btn"
          @click="triggerImportFilePicker"
        >
          {{ t('quiz.backup.importBtn') }}
        </button>
        <input
          ref="importFileInputRef"
          type="file"
          accept="application/json,.json"
          class="sr-only quiz-import-file-input"
          tabindex="-1"
          aria-hidden="true"
          @change="onImportFileSelected"
        >
        <button
          ref="clearHistoryBtnRef"
          type="button"
          class="btn btn-secondary quiz-clear-history-btn"
          :disabled="isEmpty"
          @click="openConfirm('history')"
        >
          {{ t('quiz.history.clearHistoryBtn') }}
        </button>
        <button
          ref="clearAllBtnRef"
          type="button"
          class="btn btn-danger quiz-clear-all-btn"
          @click="openConfirm('all')"
        >
          {{ t('quiz.history.clearAllBtn') }}
        </button>
      </div>

      <div
        v-if="pendingImport"
        class="quiz-confirm-box quiz-import-confirm-box"
        role="region"
        :aria-label="t('quiz.backup.confirmHeading')"
        @keydown.esc.stop.prevent="cancelImportConfirm"
      >
        <h4 class="quiz-import-confirm-title">{{ t('quiz.backup.confirmHeading') }}</h4>
        <dl class="quiz-import-preview tabular-nums">
          <div class="quiz-import-preview-row">
            <dt>{{ t('quiz.backup.previewExportedAt') }}</dt>
            <dd data-import-preview="exportedAt">{{ importPreviewExportedAt }}</dd>
          </div>
          <div class="quiz-import-preview-row">
            <dt>{{ t('quiz.backup.previewWrongBookLabel') }}</dt>
            <dd data-import-preview="wrongBook">{{ importPreviewWrongBook }}</dd>
          </div>
          <div class="quiz-import-preview-row">
            <dt>{{ t('quiz.backup.previewSessionsLabel') }}</dt>
            <dd data-import-preview="sessions">{{ importPreviewSessions }}</dd>
          </div>
          <div class="quiz-import-preview-row">
            <dt>{{ t('quiz.backup.previewAccuracyLabel') }}</dt>
            <dd data-import-preview="accuracy">{{ importPreviewAccuracy }}</dd>
          </div>
        </dl>
        <p class="quiz-confirm-prompt">{{ t('quiz.backup.confirmReplaceWarning') }}</p>
        <div class="quiz-confirm-actions">
          <button
            type="button"
            class="btn btn-danger quiz-import-confirm-submit-btn"
            @keydown="guardConfirmKeydown"
            @click="submitImportConfirm"
          >
            {{ t('quiz.backup.confirmImportBtn') }}
          </button>
          <button
            ref="importCancelBtnRef"
            type="button"
            class="btn btn-ghost quiz-import-confirm-cancel-btn"
            @click="cancelImportConfirm"
          >
            {{ t('quiz.backup.cancelBtn') }}
          </button>
        </div>
      </div>

      <div
        v-if="pendingConfirm"
        class="quiz-confirm-box"
        role="region"
        :aria-label="confirmPromptText"
        @keydown.esc.stop.prevent="cancelConfirm"
      >
        <p class="quiz-confirm-prompt">{{ confirmPromptText }}</p>
        <div class="quiz-confirm-actions">
          <button
            ref="confirmActionBtnRef"
            type="button"
            class="btn btn-danger quiz-confirm-submit-btn"
            @keydown="guardConfirmKeydown"
            @click="submitConfirm"
          >
            {{ confirmSubmitLabel }}
          </button>
          <button
            type="button"
            class="btn btn-ghost quiz-confirm-cancel-btn"
            @click="cancelConfirm"
          >
            {{ t('quiz.history.cancelBtn') }}
          </button>
        </div>
      </div>
    </section>
  </section>
</template>

<script setup lang="ts">
import {computed, nextTick, onBeforeUnmount, onMounted, ref, watch} from 'vue';
import {usePendingFocusRestore} from '../../composables/focus_restore';
import {formatInteger} from '../../composables/format';
import {useI18n, type MessageKey} from '../../composables/i18n';
import {
  parseQuizBackupFile,
  type QuizBackupDownloadResult,
  type QuizBackupEnvelope,
  type QuizBackupParseErrorCode,
  type QuizBackupPreview,
} from '../../composables/quiz_backup';
import {guardConfirmKeydown} from '../../composables/quiz_confirm';
import {
  formatLocalDateTime,
  formatQuizAccuracy,
  formatQuizDiffLabel,
  formatQuizDuration,
  formatQuizTagLabel,
  formatTrendAxisDate,
} from '../../composables/quiz_format';
import {
  formatLocalIsoDate,
  MAX_DAILY_TREND_DAYS,
  type QuizBackupPayload,
  type QuizImportResult,
} from '../../composables/quiz_storage';
import {
  QUESTION_KINDS,
  QUIZ_WORD_DIFFS,
  type QuestionKind,
  type QuizClearResult,
  type QuizHistoryData,
  type QuizMode,
  type QuizSource,
  type QuizWordDiff,
} from '../../quiz_types';
import AppIcon from '../AppIcon.vue';

type ClearScope = 'history' | 'all';

const DEFAULT_CHART_WIDTH = 640;
const MIN_CHART_WIDTH = 280;
const CHART_HEIGHT = 180;
const PLOT_TOP = 16;
const PLOT_BOTTOM = 148;
const PLOT_HEIGHT = PLOT_BOTTOM - PLOT_TOP;
const RIGHT_AXIS_PAD = 36;
const DEFAULT_NOW = (): Date => new Date();

const TREND_GUIDES = [
  {pct: 100, y: PLOT_TOP, label: '100%'},
  {pct: 50, y: PLOT_TOP + PLOT_HEIGHT / 2, label: '50%'},
  {pct: 0, y: PLOT_BOTTOM, label: '0%'},
] as const;

const SOURCE_KEYS: Record<QuizSource, MessageKey> = {
  random: 'quiz.source.random',
  review: 'quiz.source.review',
  retry: 'quiz.source.retry',
};

const MODE_KEYS: Record<QuizMode, MessageKey> = {
  'en-zh': 'quiz.setup.modeEnZh',
  'zh-en': 'quiz.setup.modeZhEn',
  'listen-zh': 'quiz.setup.modeListenZh',
  mixed: 'quiz.setup.modeMixed',
};

const KIND_KEYS: Record<QuestionKind, MessageKey> = {
  'en-zh': 'quiz.setup.modeEnZh',
  'zh-en': 'quiz.setup.modeZhEn',
  'listen-zh': 'quiz.setup.modeListenZh',
};

const CLEAR_MESSAGE_KEYS: Record<ClearScope, Record<QuizClearResult, MessageKey>> = {
  history: {
    ok: 'quiz.clear.history.ok',
    partial: 'quiz.clear.history.partial',
    failed: 'quiz.clear.history.failed',
  },
  all: {
    ok: 'quiz.clear.all.ok',
    partial: 'quiz.clear.all.partial',
    failed: 'quiz.clear.all.failed',
  },
};

const BACKUP_PARSE_ERROR_KEYS: Record<QuizBackupParseErrorCode, MessageKey> = {
  'file-too-large': 'quiz.backup.errorTooLarge',
  'invalid-json': 'quiz.backup.errorInvalidJson',
  'wrong-format': 'quiz.backup.errorWrongFormat',
  'unsupported-version': 'quiz.backup.errorUnsupportedVersion',
  'invalid-data': 'quiz.backup.errorInvalidData',
};

type BackupOutcomeCode =
  | 'export-ok'
  | 'export-too-large'
  | 'export-failed'
  | 'import-ok'
  | 'import-readonly'
  | 'import-partial'
  | 'import-write-failed'
  | QuizBackupParseErrorCode;

const BACKUP_OUTCOME_KEYS: Record<BackupOutcomeCode, MessageKey> = {
  'export-ok': 'quiz.backup.exportSuccess',
  'export-too-large': 'quiz.backup.exportTooLarge',
  'export-failed': 'quiz.backup.exportFailed',
  'import-ok': 'quiz.backup.importSuccess',
  'import-readonly': 'quiz.backup.errorReadonly',
  'import-partial': 'quiz.backup.errorPartialRollback',
  'import-write-failed': 'quiz.backup.errorWriteFailed',
  ...BACKUP_PARSE_ERROR_KEYS,
};

const props = defineProps<{
  history: QuizHistoryData;
  onClearHistory: () => QuizClearResult;
  onClearAllData: () => QuizClearResult;
  onExportBackup?: () => QuizBackupDownloadResult | boolean | void;
  onImportBackup?: (payload: QuizBackupPayload) => QuizImportResult;
  /** Optional clock injection for deterministic calendar tests (defaults to `new Date()`). */
  now?: () => Date;
}>();

const emit = defineEmits<{
  'go-to-start': [];
}>();

const {locale, t} = useI18n();

const trendWrapRef = ref<HTMLElement | null>(null);
const importBackupBtnRef = ref<HTMLButtonElement | null>(null);
const importFileInputRef = ref<HTMLInputElement | null>(null);
const importCancelBtnRef = ref<HTMLButtonElement | null>(null);
const backupBannerRef = ref<HTMLElement | null>(null);
const clearHistoryBtnRef = ref<HTMLButtonElement | null>(null);
const clearAllBtnRef = ref<HTMLButtonElement | null>(null);
const confirmActionBtnRef = ref<HTMLButtonElement | null>(null);
const clearBannerRef = ref<HTMLElement | null>(null);
const importFocus = usePendingFocusRestore();

const chartWidth = ref<number>(DEFAULT_CHART_WIDTH);
const pendingConfirm = ref<ClearScope | null>(null);
const clearOutcome = ref<{scope: ClearScope; result: QuizClearResult} | null>(null);
const pendingImport = ref<{envelope: QuizBackupEnvelope; preview: QuizBackupPreview} | null>(null);
const backupOutcome = ref<{tone: 'ok' | 'error'; code: BackupOutcomeCode} | null>(null);
/** Monotonic token ensuring stale async backup reads never overwrite a newer selection or action. */
let importReadToken = 0;

const svgViewBox = computed<string>(() => `0 0 ${chartWidth.value} ${CHART_HEIGHT}`);

function applyMeasuredWidth(rawWidth: number): void {
  if (!Number.isFinite(rawWidth) || rawWidth <= 0) {
    return;
  }
  chartWidth.value = Math.max(MIN_CHART_WIDTH, Math.round(rawWidth));
}

let resizeObserver: ResizeObserver | null = null;

function detachResizeObserver(): void {
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
}

watch(
  trendWrapRef,
  (el) => {
    detachResizeObserver();
    if (!el) {
      return;
    }
    if (typeof ResizeObserver === 'undefined') {
      chartWidth.value = DEFAULT_CHART_WIDTH;
      return;
    }
    const initialWidth = el.getBoundingClientRect?.().width ?? 0;
    if (initialWidth > 0) {
      applyMeasuredWidth(initialWidth);
    }
    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const width =
          entry.contentRect?.width ??
          (Array.isArray(entry.contentBoxSize)
            ? entry.contentBoxSize[0]?.inlineSize
            : undefined) ??
          el.getBoundingClientRect?.().width ??
          0;
        if (width > 0) {
          applyMeasuredWidth(width);
        }
      }
    });
    resizeObserver.observe(el);
  },
  {immediate: true, flush: 'post'},
);

const resolveNow = (): Date => (props.now ?? DEFAULT_NOW)();
const todayKey = ref<string>(formatLocalIsoDate(resolveNow()));

let midnightTimer: ReturnType<typeof setTimeout> | null = null;

function clearMidnightTimer(): void {
  if (midnightTimer !== null) {
    clearTimeout(midnightTimer);
    midnightTimer = null;
  }
}

function msUntilNextLocalMidnight(anchor: Date): number {
  const nextMidnight = new Date(
    anchor.getFullYear(),
    anchor.getMonth(),
    anchor.getDate() + 1,
    0,
    0,
    0,
    50,
  );
  return Math.max(1000, nextMidnight.getTime() - anchor.getTime());
}

function refreshToday(): void {
  const nextKey = formatLocalIsoDate(resolveNow());
  if (nextKey !== todayKey.value) {
    todayKey.value = nextKey;
  }
}

function scheduleMidnightRefresh(): void {
  clearMidnightTimer();
  if (typeof window === 'undefined') {
    return;
  }
  const delay = msUntilNextLocalMidnight(resolveNow());
  midnightTimer = setTimeout(() => {
    midnightTimer = null;
    refreshToday();
    scheduleMidnightRefresh();
  }, delay);
}

function handleVisibilityChange(): void {
  if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
    refreshToday();
    scheduleMidnightRefresh();
  }
}

watch(
  [() => props.history, () => props.history.dailyTrend],
  () => {
    refreshToday();
  },
);

onMounted(() => {
  scheduleMidnightRefresh();
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }
});

onBeforeUnmount(() => {
  detachResizeObserver();
  clearMidnightTimer();
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
  }
});

const isEmpty = computed<boolean>(
  () =>
    props.history.aggregates.totalSessions === 0 &&
    props.history.recentSessions.length === 0 &&
    props.history.dailyTrend.length === 0,
);

const formattedSessions = computed<string>(() =>
  formatInteger(props.history.aggregates.totalSessions, locale.value),
);
const formattedAnswered = computed<string>(() =>
  formatInteger(props.history.aggregates.totalAnswered, locale.value),
);
const formattedCorrect = computed<string>(() =>
  formatInteger(props.history.aggregates.totalCorrect, locale.value),
);
const formattedAccuracy = computed<string>(() =>
  formatQuizAccuracy(
    props.history.aggregates.totalCorrect,
    props.history.aggregates.totalAnswered,
    locale.value,
  ),
);

const diffRows = computed(() =>
  QUIZ_WORD_DIFFS.map((diff: QuizWordDiff) => {
    const bucket = props.history.aggregates.byDiff[diff];
    return {
      diff,
      label: formatQuizDiffLabel(diff, locale.value),
      answered: bucket.answered,
      correct: bucket.correct,
      answeredText: formatInteger(bucket.answered, locale.value),
      correctText: formatInteger(bucket.correct, locale.value),
      accuracyText: formatQuizAccuracy(bucket.correct, bucket.answered, locale.value),
    };
  }),
);

const kindRows = computed(() =>
  QUESTION_KINDS.map((kind: QuestionKind) => {
    const bucket = props.history.aggregates.byKind[kind] ?? {answered: 0, correct: 0};
    return {
      kind,
      label: t(KIND_KEYS[kind]),
      answered: bucket.answered,
      correct: bucket.correct,
      answeredText: formatInteger(bucket.answered, locale.value),
      correctText: formatInteger(bucket.correct, locale.value),
      accuracyText: formatQuizAccuracy(bucket.correct, bucket.answered, locale.value),
    };
  }),
);

const calendarDates = computed<string[]>(() => {
  const [yearStr, monthStr, dayStr] = todayKey.value.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr) - 1;
  const dayNum = Number(dayStr);
  const dates: string[] = [];
  for (let i = 0; i < MAX_DAILY_TREND_DAYS; i++) {
    const day = new Date(year, month, dayNum - (MAX_DAILY_TREND_DAYS - 1) + i);
    dates.push(formatLocalIsoDate(day));
  }
  return dates;
});

const sortedTrend = computed(() => {
  const dates = calendarDates.value;
  const startDate = dates[0]!;
  const endDate = dates[dates.length - 1]!;
  return [...props.history.dailyTrend]
    .filter((entry) => entry.date >= startDate && entry.date <= endDate && entry.answered > 0)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
});

const trendRows = computed(() =>
  sortedTrend.value.map((entry) => ({
    date: entry.date,
    sessions: entry.sessions,
    answered: entry.answered,
    correct: entry.correct,
    sessionsText: formatInteger(entry.sessions, locale.value),
    answeredText: formatInteger(entry.answered, locale.value),
    correctText: formatInteger(entry.correct, locale.value),
    accuracyText: formatQuizAccuracy(entry.correct, entry.answered, locale.value),
  })),
);

const maxTrendAnswered = computed<number>(() => {
  let peak = 0;
  for (const row of trendRows.value) {
    if (row.answered > peak) {
      peak = row.answered;
    }
  }
  return Math.max(1, peak);
});

const formattedMaxTrendAnswered = computed<string>(() =>
  formatInteger(maxTrendAnswered.value, locale.value),
);

const trendAriaLabel = computed<string>(() =>
  t('quiz.history.trendAria', {
    days: formatInteger(trendRows.value.length, locale.value),
  }),
);

const trendChart = computed(() => {
  const width = chartWidth.value;
  const leftChars = Math.max(2, formattedMaxTrendAnswered.value.length);
  const plotLeft = Math.max(28, Math.min(56, Math.round(leftChars * 7 + 12)));
  const plotRight = Math.max(plotLeft + 90, width - RIGHT_AXIS_PAD);
  const plotWidth = plotRight - plotLeft;
  const leftLabelX = plotLeft - 6;
  const rightLabelX = width - 2;

  const dates = calendarDates.value;
  const slotCount = dates.length;
  const rows = trendRows.value;
  if (rows.length === 0 || slotCount === 0) {
    return {
      plotLeft,
      plotRight,
      leftLabelX,
      rightLabelX,
      barRx: 1,
      dotRadius: 3,
      bars: [],
      points: [],
      lineSegments: [] as string[],
      xTicks: [],
    };
  }

  const rowByDate = new Map(rows.map((row) => [row.date, row]));
  const peak = maxTrendAnswered.value;
  const slotWidth = plotWidth / slotCount;
  const barWidth = Math.max(1.5, Math.min(6, slotWidth * 0.72));
  const barRx = barWidth >= 3 ? 1.5 : 0.75;
  const dotRadius = slotWidth < 3.5 ? 2.5 : 3;

  const bars: Array<{
    date: string;
    slotIndex: number;
    x: number;
    y: number;
    width: number;
    height: number;
    tooltip: string;
  }> = [];
  const points: Array<{
    date: string;
    slotIndex: number;
    cx: number;
    cy: number;
    tooltip: string;
  }> = [];
  const lineSegments: string[] = [];
  let currentRun: Array<{cx: number; cy: number}> = [];

  const flushRun = (): void => {
    if (currentRun.length >= 2) {
      lineSegments.push(currentRun.map((pt) => `${pt.cx},${pt.cy}`).join(' '));
    }
    currentRun = [];
  };

  for (let i = 0; i < slotCount; i++) {
    const date = dates[i]!;
    const row = rowByDate.get(date);
    if (!row || row.answered <= 0) {
      flushRun();
      continue;
    }

    const centerX = plotLeft + slotWidth * (i + 0.5);
    const ratio = row.answered / peak;
    const height = Math.max(2, ratio * PLOT_HEIGHT);
    const y = PLOT_BOTTOM - height;
    const tooltip = `${row.date}: ${row.correctText}/${row.answeredText} (${row.accuracyText})`;

    bars.push({
      date: row.date,
      slotIndex: i,
      x: Number((centerX - barWidth / 2).toFixed(2)),
      y: Number(y.toFixed(2)),
      width: Number(barWidth.toFixed(2)),
      height: Number(height.toFixed(2)),
      tooltip,
    });

    const acc = Math.max(0, Math.min(1, row.correct / row.answered));
    const cx = Number(centerX.toFixed(2));
    const cy = Number((PLOT_BOTTOM - acc * PLOT_HEIGHT).toFixed(2));
    points.push({
      date: row.date,
      slotIndex: i,
      cx,
      cy,
      tooltip,
    });
    currentRun.push({cx, cy});
  }
  flushRun();

  const midIdx = Math.floor((slotCount - 1) / 2);
  const xTicks = [
    {
      date: dates[0]!,
      x: Number(plotLeft.toFixed(2)),
      anchor: 'start' as const,
      label: formatTrendAxisDate(dates[0]!),
    },
    {
      date: dates[midIdx]!,
      x: Number((plotLeft + slotWidth * (midIdx + 0.5)).toFixed(2)),
      anchor: 'middle' as const,
      label: formatTrendAxisDate(dates[midIdx]!),
    },
    {
      date: dates[slotCount - 1]!,
      x: Number(plotRight.toFixed(2)),
      anchor: 'end' as const,
      label: formatTrendAxisDate(dates[slotCount - 1]!),
    },
  ];

  return {
    plotLeft,
    plotRight,
    leftLabelX,
    rightLabelX,
    barRx,
    dotRadius,
    bars,
    points,
    lineSegments,
    xTicks,
  };
});

const recentRows = computed(() =>
  props.history.recentSessions.map((session) => ({
    sessionId: session.sessionId,
    dateText: formatLocalDateTime(session.completedAt, locale.value),
    sourceText: t(SOURCE_KEYS[session.source]),
    // Difficulty and direction can both be "Mixed", so name each chip.
    modeText: t('quiz.history.labeledChip', {
      label: t('quiz.setup.modeLabel'),
      value: t(MODE_KEYS[session.mode]),
    }),
    // Wrong-book practice has no difficulty selector, so omit its difficulty chip.
    diffText:
      session.source === 'review'
        ? null
        : t('quiz.history.labeledChip', {
            label: t('quiz.setup.diffLabel'),
            value: formatQuizDiffLabel(session.diff, locale.value),
          }),
    tagText:
      session.source === 'random' && session.tag
        ? t('quiz.history.labeledChip', {
            label: t('quiz.setup.tagLabel'),
            value: formatQuizTagLabel(session.tag),
          })
        : null,
    scoreText: t('quiz.summary.score', {
      correct: formatInteger(session.correct, locale.value),
      total: formatInteger(session.total, locale.value),
    }),
    accuracyText: formatQuizAccuracy(session.correct, session.total, locale.value),
    durationText: formatQuizDuration(session.durationMs, locale.value),
  })),
);

const confirmPromptText = computed<string>(() => {
  if (pendingConfirm.value === 'history') {
    return t('quiz.history.confirmClearHistoryPrompt');
  }
  if (pendingConfirm.value === 'all') {
    return t('quiz.history.confirmClearAllPrompt');
  }
  return '';
});

const confirmSubmitLabel = computed<string>(() => {
  if (pendingConfirm.value === 'history') {
    return t('quiz.history.confirmClearHistoryBtn');
  }
  if (pendingConfirm.value === 'all') {
    return t('quiz.history.confirmClearAllBtn');
  }
  return '';
});

const clearBannerText = computed<string>(() => {
  if (!clearOutcome.value) {
    return '';
  }
  return t(CLEAR_MESSAGE_KEYS[clearOutcome.value.scope][clearOutcome.value.result]);
});

const clearBannerClass = computed<string>(() => {
  if (!clearOutcome.value) {
    return '';
  }
  if (clearOutcome.value.result === 'failed') {
    return 'is-failed';
  }
  if (clearOutcome.value.result === 'partial') {
    return 'is-partial';
  }
  return 'is-ok';
});

const backupBannerText = computed<string>(() =>
  backupOutcome.value ? t(BACKUP_OUTCOME_KEYS[backupOutcome.value.code]) : '',
);

const backupBannerClass = computed<string>(() => {
  if (!backupOutcome.value) {
    return '';
  }
  return backupOutcome.value.tone === 'error' ? 'is-failed' : 'is-ok';
});

const importPreviewExportedAt = computed<string>(() =>
  pendingImport.value
    ? formatLocalDateTime(pendingImport.value.preview.exportedAt, locale.value)
    : '',
);

const importPreviewWrongBook = computed<string>(() => {
  if (!pendingImport.value) {
    return '';
  }
  return t('quiz.backup.previewWrongBookValue', {
    total: formatInteger(pendingImport.value.preview.wrongBookTotal, locale.value),
    mastered: formatInteger(pendingImport.value.preview.wrongBookMastered, locale.value),
  });
});

const importPreviewSessions = computed<string>(() =>
  pendingImport.value
    ? formatInteger(pendingImport.value.preview.totalSessions, locale.value)
    : '',
);

const importPreviewAccuracy = computed<string>(() =>
  pendingImport.value
    ? formatQuizAccuracy(
        pendingImport.value.preview.totalCorrect,
        pendingImport.value.preview.totalAnswered,
        locale.value,
      )
    : '',
);

function handleExportBackup(): void {
  importReadToken += 1;
  importFocus.cancel();
  clearOutcome.value = null;
  pendingConfirm.value = null;
  pendingImport.value = null;
  const raw = props.onExportBackup ? props.onExportBackup() : 'failed';
  if (raw === 'too-large') {
    backupOutcome.value = {tone: 'error', code: 'export-too-large'};
  } else if (raw === false || raw === 'failed') {
    backupOutcome.value = {tone: 'error', code: 'export-failed'};
  } else {
    backupOutcome.value = {tone: 'ok', code: 'export-ok'};
  }
  void nextTick(() => {
    backupBannerRef.value?.focus();
  });
}

function triggerImportFilePicker(): void {
  clearOutcome.value = null;
  pendingConfirm.value = null;
  importFileInputRef.value?.click();
}

async function onImportFileSelected(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement | null;
  const file = input?.files?.[0] ?? null;
  if (input) {
    input.value = '';
  }
  if (!file) {
    return;
  }
  const token = ++importReadToken;
  const trigger =
    typeof document !== 'undefined' && document.activeElement === importFileInputRef.value
      ? importFileInputRef.value
      : importBackupBtnRef.value;
  const pending = importFocus.begin(trigger, {allowBody: true});
  try {
    // Clear any prior preview immediately while the newly chosen file is being read.
    pendingImport.value = null;
    backupOutcome.value = null;
    clearOutcome.value = null;
    pendingConfirm.value = null;
    const parsed = await parseQuizBackupFile(file, props.now ?? DEFAULT_NOW);
    if (token !== importReadToken) {
      return;
    }
    if (!parsed.ok) {
      pendingImport.value = null;
      backupOutcome.value = {tone: 'error', code: parsed.code};
      await nextTick();
      if (token === importReadToken) {
        pending.restore(backupBannerRef.value);
      }
      return;
    }
    backupOutcome.value = null;
    pendingImport.value = {envelope: parsed.envelope, preview: parsed.preview};
    await nextTick();
    if (token === importReadToken) {
      pending.restore(importCancelBtnRef.value);
    }
  } finally {
    pending.cancel();
  }
}

function cancelImportConfirm(): void {
  importReadToken += 1;
  importFocus.cancel();
  pendingImport.value = null;
  void nextTick(() => {
    importBackupBtnRef.value?.focus();
  });
}

function submitImportConfirm(): void {
  importReadToken += 1;
  importFocus.cancel();
  const candidate = pendingImport.value;
  if (!candidate) {
    return;
  }
  pendingImport.value = null;
  const result: QuizImportResult = props.onImportBackup
    ? props.onImportBackup(candidate.envelope.data)
    : 'failed';
  if (result === 'ok') {
    backupOutcome.value = {tone: 'ok', code: 'import-ok'};
  } else if (result === 'readonly') {
    backupOutcome.value = {tone: 'error', code: 'import-readonly'};
  } else if (result === 'partial') {
    backupOutcome.value = {tone: 'error', code: 'import-partial'};
  } else {
    backupOutcome.value = {tone: 'error', code: 'import-write-failed'};
  }
  void nextTick(() => {
    backupBannerRef.value?.focus();
  });
}

function openConfirm(scope: ClearScope): void {
  importReadToken += 1;
  importFocus.cancel();
  backupOutcome.value = null;
  pendingImport.value = null;
  pendingConfirm.value = scope;
  void nextTick(() => {
    confirmActionBtnRef.value?.focus();
  });
}

function cancelConfirm(): void {
  importReadToken += 1;
  importFocus.cancel();
  const scope = pendingConfirm.value;
  pendingConfirm.value = null;
  void nextTick(() => {
    if (scope === 'history') {
      clearHistoryBtnRef.value?.focus();
    } else if (scope === 'all') {
      clearAllBtnRef.value?.focus();
    }
  });
}

function submitConfirm(): void {
  importReadToken += 1;
  importFocus.cancel();
  const scope = pendingConfirm.value;
  if (!scope) {
    return;
  }
  pendingConfirm.value = null;
  const result = scope === 'history' ? props.onClearHistory() : props.onClearAllData();
  clearOutcome.value = {scope, result};
  void nextTick(() => {
    clearBannerRef.value?.focus();
  });
}
</script>
