/**
 * @fileoverview Persistent Today edition state, history fetching, abort/sequence
 * coordination, and midnight rollover countdown clock shared across view switches.
 */

import {
  computed,
  onScopeDispose,
  ref,
  type ComputedRef,
  type Ref,
} from 'vue';
import type {
  ApiEnvelope,
  DailyEdition,
  ResponseMeta,
  ServiceMeta,
} from '../types';
import {computeRolloverDelayMs} from './rollover_clock';
import {
  keyedMessage,
  rawMessage,
  renderUiMessage,
  type UiMessage,
} from './ui_message';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const JSON_HEADERS = {Accept: 'application/json'} as const;

/** Returns true when `raw` is a valid calendar `YYYY-MM-DD` ISO date. */
export function isValidIsoDate(raw: string): boolean {
  if (!ISO_DATE_RE.test(raw)) {
    return false;
  }
  const [yearStr, monthStr, dayStr] = raw.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function addDaysIso(isoDate: string, delta: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  const yy = String(dt.getUTCFullYear()).padStart(4, '0');
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export interface HistoryEditionItem {
  date: string;
  word: string;
}

interface DailyLoadOptions {
  /** The date came from the page URL; invalid or future dates fall back to today. */
  fromInitialUrl?: boolean;
  /** Keep the shown card on failure (the date label is not moving). */
  keepEditionOnFailure?: boolean;
}

export interface UseTodayEditionOptions {
  initialSelectedDate: string;
  serviceMeta: Readonly<Ref<ServiceMeta | null>>;
  syncDateQueryParam: (dateStr: string | null, mode?: 'push' | 'replace') => void;
}

export interface TodayEditionController {
  dailyEdition: Ref<DailyEdition | null>;
  dailyFallbackFrom: Ref<string>;
  dailyError: Ref<UiMessage | null>;
  dailyErrorText: ComputedRef<string>;
  selectedDate: Ref<string>;
  historyEditions: Ref<HistoryEditionItem[]>;
  rolloverRemainingSec: Ref<number>;
  dailyTransitionName: Ref<'card-fade' | 'word-next' | 'word-prev'>;
  serverTimezoneLabel: ComputedRef<string>;
  maxSelectableDate: ComputedRef<string>;
  activeEditionDate: ComputedRef<string>;
  isViewingPastEdition: ComputedRef<boolean>;
  pastEditionDate: ComputedRef<string>;
  canReturnToToday: ComputedRef<boolean>;
  returnedToTodaySeq: Ref<number>;
  consumeReturnAnnouncement: () => boolean;
  getUrlDateParam: () => string | null;
  ensureLoaded: (options?: {
    skipEdition?: boolean;
    dateParam?: string;
    fromInitialUrl?: boolean;
  }) => void;
  handlePopState: (
    targetDate: string,
    activateToday: (skipTodayEdition: boolean) => void,
  ) => void;
  goToToday: (options?: {historyMode?: 'push' | 'none'}) => void;
  retryDailyEdition: () => Promise<void>;
  stepEditionDate: (delta: number, onValidStep?: () => void) => void;
  startClock: () => void;
}

/**
 * Creates persistent Today edition state owned by the app shell so in-flight
 * daily requests, edition selection, and the midnight rollover timer survive
 * tab switches while `TodayView` mounts and unmounts cleanly.
 */
export function useTodayEdition(
  options: UseTodayEditionOptions,
): TodayEditionController {
  const {serviceMeta, syncDateQueryParam} = options;

  const dailyEdition = ref<DailyEdition | null>(null);
  const dailyFallbackFrom = ref<string>('');
  const dailyError = ref<UiMessage | null>(null);
  const dailyServerDate = ref<string>('');
  const dailyServerTimezone = ref<string>('');
  /**
   * The edition date the reader asked for. It stays on the requested day even
   * when the server answers a gap with an earlier edition, so stepping forward
   * from a gap moves past it instead of looping back.
   */
  const selectedDate = ref<string>(options.initialSelectedDate);
  const requestedDate = ref<string>(options.initialSelectedDate);
  const returnedToTodaySeq = ref<number>(0);
  const historyEditions = ref<HistoryEditionItem[]>([]);
  const rolloverRemainingSec = ref<number>(0);
  const dailyTransitionName = ref<'card-fade' | 'word-next' | 'word-prev'>('card-fade');

  let countdownTimer: number | null = null;
  let clockStarted = false;
  let rolloverDeadlineMs: number | null = null;
  let rolloverRefreshInFlight = false;
  let rolloverRefreshPending = false;
  let clockRefreshInFlight = false;
  let dailySeq = 0;
  let dailyAbort: AbortController | null = null;
  let pendingDailyDate: string | null = null;
  let dailyHistorySeq = 0;
  let pendingReturnAnnouncement = false;
  let lastAnnouncedReturnSeq = 0;
  /** Arguments of the latest daily load, so "retry" repeats exactly that request. */
  let lastDailyRequest: {dateParam: string; options: DailyLoadOptions} = {
    dateParam: '',
    options: {},
  };
  let todayInitialized = false;

  const serverTimezoneLabel = computed<string>(
    () =>
      dailyServerTimezone.value ||
      serviceMeta.value?.server_timezone ||
      'Local',
  );

  /** The newest server-local date seen from any endpoint (ISO dates sort lexically). */
  const maxSelectableDate = computed<string>(() => {
    const candidates = [dailyServerDate.value, serviceMeta.value?.server_date ?? ''];
    return candidates.filter(Boolean).sort().pop() ?? '';
  });

  const activeEditionDate = computed<string>(
    () => selectedDate.value || maxSelectableDate.value,
  );

  // Compare against the server's local date so browser timezones never disagree,
  // and undated requests stay "today" while a midnight rollover is in flight.
  const isViewingPastEdition = computed<boolean>(
    () =>
      Boolean(requestedDate.value && maxSelectableDate.value) &&
      requestedDate.value < maxSelectableDate.value,
  );

  const pastEditionDate = computed<string>(() => {
    if (!isViewingPastEdition.value || !dailyEdition.value) {
      return '';
    }
    // Wait until the displayed card itself is a past date so navigating back
    // from today never flashes today's date while the past edition is loading.
    return dailyEdition.value.date < maxSelectableDate.value ? dailyEdition.value.date : '';
  });

  // Include dated loads that failed before the server date was known so the reader still has a way back.
  const canReturnToToday = computed<boolean>(() => {
    if (!requestedDate.value) {
      return false;
    }
    return isViewingPastEdition.value || (dailyError.value !== null && !maxSelectableDate.value);
  });

  const dailyErrorText = computed<string>(() => renderUiMessage(dailyError.value));

  function consumeReturnAnnouncement(): boolean {
    if (returnedToTodaySeq.value <= lastAnnouncedReturnSeq) {
      return false;
    }
    lastAnnouncedReturnSeq = returnedToTodaySeq.value;
    return true;
  }

  // A cached edition can report its own date as today until the live clock arrives.
  function isConfirmedToday(date: string): boolean {
    return rolloverDeadlineMs !== null && date === maxSelectableDate.value;
  }

  function getUrlDateParam(): string | null {
    const date = lastDailyRequest.dateParam;
    return date && !isConfirmedToday(date) ? date : null;
  }

  async function loadDailyHistory(
    fetchOptions: {revalidate?: boolean} = {},
  ): Promise<void> {
    const reqSeq = ++dailyHistorySeq;
    try {
      const resp = await fetch('/api/v1/daily/history.json?days=5', {
        headers: JSON_HEADERS,
        ...(fetchOptions.revalidate ? {cache: 'no-cache' as RequestCache} : {}),
      });
      if (reqSeq !== dailyHistorySeq || !resp.ok) {
        return;
      }
      const env = (await resp.json()) as ApiEnvelope<DailyEdition[]>;
      if (reqSeq !== dailyHistorySeq) {
        return;
      }
      if (Array.isArray(env.data)) {
        applyServerClock(env.meta);
        historyEditions.value = env.data.map((item) => ({
          date: item.date,
          word: item.word?.word ?? '',
        }));
      }
    } catch {
      // Ignore history load errors.
    }
  }

  /**
   * Records the server-local date and timezone from a daily response, and the
   * next midnight when `countdown` is set. Only an undated `/api/v1/daily.json`
   * response may set the countdown: past editions are cached for a day
   * (`immutable`), so both rollover fields they carry can be hours stale.
   */
  function applyServerClock(
    meta: ResponseMeta,
    clockOptions: {countdown?: boolean} = {},
  ): void {
    if (meta.server_date && (!dailyServerDate.value || meta.server_date >= dailyServerDate.value)) {
      dailyServerDate.value = meta.server_date;
    }
    if (meta.server_timezone) {
      dailyServerTimezone.value = meta.server_timezone;
    }
    if (clockOptions.countdown) {
      const nowMs = Date.now();
      const delayMs = computeRolloverDelayMs(meta, nowMs);
      if (delayMs !== null) {
        rolloverDeadlineMs = nowMs + delayMs;
        rolloverRemainingSec.value = Math.max(1, Math.ceil(delayMs / 1000));
        rolloverRefreshPending = false;
      }
    }
  }

  /**
   * Shows a load failure. By default the card is cleared so another date's card is
   * never left under the requested date; `keepEdition` keeps it when the date
   * label is not moving (a failed midnight refresh of today's edition).
   */
  function showDailyFailure(message: UiMessage, keepEdition = false): void {
    dailyError.value = message;
    if (!keepEdition) {
      dailyEdition.value = null;
      dailyFallbackFrom.value = '';
    }
  }

  function abortDailyRequest(): void {
    dailySeq += 1;
    dailyAbort?.abort();
    dailyAbort = null;
    pendingDailyDate = null;
  }

  async function reloadTodayFromInitialUrl(): Promise<void> {
    syncDateQueryParam(null);
    selectedDate.value = '';
    await loadDailyEdition('');
  }

  /** Refreshes only the server clock (date, timezone, next midnight), not the shown edition. */
  async function refreshServerClock(): Promise<void> {
    try {
      const resp = await fetch('/api/v1/daily.json', {headers: JSON_HEADERS, cache: 'no-cache'});
      if (!resp.ok) {
        return;
      }
      const env = (await resp.json()) as ApiEnvelope<DailyEdition>;
      applyServerClock(env.meta, {countdown: true});
      if (isConfirmedToday(lastDailyRequest.dateParam)) {
        if (pendingDailyDate === null) {
          lastDailyRequest = {dateParam: '', options: {}};
          requestedDate.value = '';
        }
        syncDateQueryParam(null);
      }
    } catch {
      // Retried on the next visibilitychange via rolloverRefreshPending.
    }
  }

  /** Starts the countdown when only past editions have been loaded (e.g. a `?date=` link). */
  function ensureServerClock(): void {
    if (rolloverDeadlineMs !== null || rolloverRefreshInFlight || clockRefreshInFlight) {
      return;
    }
    clockRefreshInFlight = true;
    void refreshServerClock().finally(() => {
      clockRefreshInFlight = false;
      if (rolloverDeadlineMs === null) {
        rolloverRefreshPending = true;
      }
    });
  }

  async function loadDailyEdition(
    dateParam = '',
    loadOptions: DailyLoadOptions = {},
  ): Promise<void> {
    const reqSeq = ++dailySeq;
    dailyAbort?.abort();
    const controller = new AbortController();
    dailyAbort = controller;
    pendingDailyDate = dateParam;
    lastDailyRequest = {dateParam, options: loadOptions};
    requestedDate.value = dateParam;
    if (dateParam) {
      pendingReturnAnnouncement = false;
    }
    if (!loadOptions.keepEditionOnFailure) {
      dailyFallbackFrom.value = '';
    }
    dailyError.value = null;
    if (
      loadOptions.fromInitialUrl &&
      dateParam &&
      maxSelectableDate.value &&
      dateParam > maxSelectableDate.value
    ) {
      await reloadTodayFromInitialUrl();
      return;
    }
    // Point the URL at the requested date now, so a failed load still links to it.
    syncDateQueryParam(getUrlDateParam());
    const query = dateParam ? `?date=${encodeURIComponent(dateParam)}` : '';
    try {
      const resp = await fetch(`/api/v1/daily.json${query}`, {
        headers: JSON_HEADERS,
        signal: controller.signal,
        // Today's response carries the live countdown; revalidate rather than reuse a cached copy.
        ...(dateParam ? {} : {cache: 'no-cache' as RequestCache}),
      });
      if (reqSeq !== dailySeq) {
        return;
      }
      if (!resp.ok) {
        if (loadOptions.fromInitialUrl && dateParam && resp.status === 400) {
          await reloadTodayFromInitialUrl();
          return;
        }
        const errBody = (await resp.json().catch(() => null)) as {detail?: string} | null;
        if (reqSeq !== dailySeq) {
          return;
        }
        if (!dateParam) {
          pendingReturnAnnouncement = false;
        }
        showDailyFailure(
          errBody?.detail
            ? rawMessage(errBody.detail)
            : keyedMessage('today.loadFailed', {status: resp.status}),
          loadOptions.keepEditionOnFailure,
        );
        return;
      }
      const env = (await resp.json()) as ApiEnvelope<DailyEdition>;
      if (reqSeq !== dailySeq) {
        return;
      }
      applyServerClock(env.meta, {countdown: !dateParam});
      if (
        loadOptions.fromInitialUrl &&
        dateParam &&
        maxSelectableDate.value &&
        dateParam > maxSelectableDate.value
      ) {
        await reloadTodayFromInitialUrl();
        return;
      }
      dailyEdition.value = env.data;
      dailyFallbackFrom.value = env.meta.fallback_from_date ?? '';
      selectedDate.value = dateParam || env.data.date;
      syncDateQueryParam(getUrlDateParam());
      if (!dateParam && pendingReturnAnnouncement) {
        pendingReturnAnnouncement = false;
        returnedToTodaySeq.value += 1;
      }
      if (dateParam) {
        ensureServerClock();
      }
    } catch {
      if (reqSeq === dailySeq) {
        if (!dateParam) {
          pendingReturnAnnouncement = false;
        }
        showDailyFailure(keyedMessage('today.networkError'), loadOptions.keepEditionOnFailure);
      }
    } finally {
      if (reqSeq === dailySeq) {
        dailyAbort = null;
        pendingDailyDate = null;
      }
    }
  }

  function ensureLoaded(
    initOptions: {skipEdition?: boolean; dateParam?: string; fromInitialUrl?: boolean} = {},
  ): void {
    if (todayInitialized) {
      return;
    }
    todayInitialized = true;
    const tasks: Array<Promise<void>> = [loadDailyHistory()];
    if (!initOptions.skipEdition) {
      const date = initOptions.dateParam ?? selectedDate.value;
      tasks.unshift(
        loadDailyEdition(date, {
          fromInitialUrl: initOptions.fromInitialUrl ?? date.length > 0,
        }),
      );
    }
    void Promise.all(tasks);
  }

  function handlePopState(
    targetDate: string,
    activateToday: (skipTodayEdition: boolean) => void,
  ): void {
    if (!todayInitialized) {
      selectedDate.value = targetDate;
      activateToday(true);
      void loadDailyEdition(targetDate, {fromInitialUrl: targetDate.length > 0});
      return;
    }
    activateToday(false);
    const targetIsToday = !targetDate || isConfirmedToday(targetDate);
    const currentIsToday =
      getUrlDateParam() === null &&
      dailyEdition.value !== null &&
      !dailyError.value &&
      pendingDailyDate === null;
    if (targetIsToday) {
      if (targetDate) {
        syncDateQueryParam(null);
      }
      if (pendingDailyDate === '') {
        selectedDate.value = maxSelectableDate.value;
      } else if (!currentIsToday) {
        dailyTransitionName.value = 'card-fade';
        dailyEdition.value = null;
        dailyFallbackFrom.value = '';
        selectedDate.value = maxSelectableDate.value;
        pendingReturnAnnouncement = Boolean(requestedDate.value);
        void loadDailyEdition('');
      }
    } else if (pendingDailyDate === targetDate) {
      selectedDate.value = targetDate;
    } else if (
      selectedDate.value !== targetDate ||
      dailyError.value !== null ||
      dailyEdition.value === null ||
      pendingDailyDate !== null
    ) {
      dailyTransitionName.value = 'card-fade';
      selectedDate.value = targetDate;
      void loadDailyEdition(targetDate, {fromInitialUrl: true});
    }
  }

  function goToToday(goOptions: {historyMode?: 'push' | 'none'} = {}): void {
    const historyMode = goOptions.historyMode ?? 'push';
    const wasDated = Boolean(requestedDate.value);
    if (historyMode === 'push') {
      syncDateQueryParam(null, 'push');
    }
    if (!todayInitialized) {
      todayInitialized = true;
      selectedDate.value = maxSelectableDate.value;
      requestedDate.value = '';
      pendingReturnAnnouncement = wasDated;
      void Promise.all([loadDailyEdition(''), loadDailyHistory()]);
      return;
    }
    const alreadyOnToday =
      !requestedDate.value &&
      dailyEdition.value !== null &&
      !dailyError.value &&
      pendingDailyDate === null;
    if (alreadyOnToday) {
      return;
    }
    if (pendingDailyDate === '') {
      selectedDate.value = maxSelectableDate.value;
      return;
    }
    dailyTransitionName.value = 'card-fade';
    dailyEdition.value = null;
    dailyFallbackFrom.value = '';
    selectedDate.value = maxSelectableDate.value;
    pendingReturnAnnouncement = wasDated;
    void loadDailyEdition('');
  }

  function retryDailyEdition(): Promise<void> {
    return loadDailyEdition(lastDailyRequest.dateParam, lastDailyRequest.options);
  }

  function stepEditionDate(delta: number, onValidStep?: () => void): void {
    const current = activeEditionDate.value;
    if (!current || !isValidIsoDate(current)) {
      return;
    }
    const target = addDaysIso(current, delta);
    if (maxSelectableDate.value && target > maxSelectableDate.value) {
      return;
    }
    onValidStep?.();
    dailyTransitionName.value = delta < 0 ? 'word-prev' : 'word-next';
    selectedDate.value = target;
    void loadDailyEdition(isConfirmedToday(target) ? '' : target);
  }

  function triggerRolloverRefresh(): void {
    if (rolloverRefreshInFlight) {
      return;
    }
    // An undated request follows today even if the request or the clock check failed.
    const followToday = getUrlDateParam() === null;
    rolloverDeadlineMs = null;
    rolloverRemainingSec.value = 0;
    rolloverRefreshInFlight = true;
    rolloverRefreshPending = false;
    const editionTask = followToday
      ? loadDailyEdition('', {keepEditionOnFailure: true})
      : refreshServerClock();
    void Promise.all([editionTask, loadDailyHistory({revalidate: true})]).finally(() => {
      rolloverRefreshInFlight = false;
      if (rolloverDeadlineMs === null) {
        rolloverRefreshPending = true;
      }
    });
  }

  function syncRolloverCountdown(): void {
    if (rolloverDeadlineMs === null) {
      return;
    }
    const remaining = Math.ceil((rolloverDeadlineMs - Date.now()) / 1000);
    if (remaining > 0) {
      rolloverRemainingSec.value = remaining;
    } else {
      triggerRolloverRefresh();
    }
  }

  function handleVisibilityChange(): void {
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') {
      return;
    }
    if (rolloverDeadlineMs !== null) {
      syncRolloverCountdown();
    } else if (rolloverRefreshPending) {
      triggerRolloverRefresh();
    }
  }

  function startClock(): void {
    if (clockStarted || typeof window === 'undefined') {
      return;
    }
    clockStarted = true;
    countdownTimer = window.setInterval(syncRolloverCountdown, 1000);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
  }

  function stopClock(): void {
    if (!clockStarted) {
      return;
    }
    clockStarted = false;
    if (countdownTimer !== null) {
      window.clearInterval(countdownTimer);
      countdownTimer = null;
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
  }

  onScopeDispose(() => {
    abortDailyRequest();
    stopClock();
  });

  return {
    dailyEdition,
    dailyFallbackFrom,
    dailyError,
    dailyErrorText,
    selectedDate,
    historyEditions,
    rolloverRemainingSec,
    dailyTransitionName,
    serverTimezoneLabel,
    maxSelectableDate,
    activeEditionDate,
    isViewingPastEdition,
    pastEditionDate,
    canReturnToToday,
    returnedToTodaySeq,
    consumeReturnAnnouncement,
    getUrlDateParam,
    ensureLoaded,
    handlePopState,
    goToToday,
    retryDailyEdition,
    stepEditionDate,
    startClock,
  };
}
