/**
 * @fileoverview Shared Web Speech API composable for word pronunciation and
 * listening quizzes, with voice capability detection and safe cancellation.
 */

import {computed, getCurrentInstance, getCurrentScope, onScopeDispose, onUnmounted, ref, shallowRef, type ComputedRef} from 'vue';

/** Supported English pronunciation accents. */
export type SpeechAccent = 'en-US' | 'en-GB';

/** Capability state for English speech synthesis in the current browser. */
export type SpeechAvailability = 'unsupported' | 'loading' | 'ready' | 'no-english-voice';

/** Error classification reported when speech playback fails. */
export type SpeechErrorCode = 'not-allowed' | 'failed';

/** Default speaking rate matching the existing WordCard pronunciation pace. */
export const SPEECH_DEFAULT_RATE = 0.92;

/** Safety timer (ms) to clear the speaking highlight if `onend` never fires. */
export const SPEECH_SAFETY_RESET_MS = 2600;

/** Settle timeout (ms) while waiting for async `voiceschanged` population. */
export const SPEECH_VOICES_SETTLE_MS = 800;

/** Minimal `SpeechSynthesis` surface needed by the controller (supports test stubs). */
export type SpeechSynthesisLike = Pick<SpeechSynthesis, 'speak' | 'cancel'> &
  Partial<Pick<SpeechSynthesis, 'getVoices' | 'addEventListener' | 'removeEventListener'>>;

/** Constructor signature compatible with `SpeechSynthesisUtterance`. */
export type SpeechUtteranceCtor = new (text: string) => SpeechSynthesisUtterance;

/** Options for `createSpeechController` / `useSpeech`. */
export interface CreateSpeechControllerOptions {
  /** Override `window.speechSynthesis` (pass `null` to simulate unsupported browsers). */
  synthesis?: SpeechSynthesisLike | null;
  /** Override `SpeechSynthesisUtterance` (pass `null` to simulate unsupported browsers). */
  UtteranceCtor?: SpeechUtteranceCtor | null;
  /** Playback rate (defaults to `0.92`). */
  rate?: number;
  /** Safety reset timeout in milliseconds (defaults to `2600`). */
  safetyResetMs?: number;
  /** Settle wait in milliseconds when `getVoices()` is initially empty (defaults to `800`). */
  voicesSettleMs?: number;
}

/** Reactive state and controls exposed by `createSpeechController` / `useSpeech`. */
export interface SpeechController {
  /** Whether the browser exposes `speechSynthesis` and `SpeechSynthesisUtterance`. */
  isSupported: ComputedRef<boolean>;
  /** Voice availability state (`no-english-voice` only when a non-empty voice list has no `en*` voice). */
  availability: ComputedRef<SpeechAvailability>;
  /** True once `getVoices()` has returned a non-empty voice list. */
  voicesKnown: ComputedRef<boolean>;
  /** True while this controller has an active utterance in flight. */
  speaking: ComputedRef<boolean>;
  /** Accent currently being spoken by this controller, or `null` when idle. */
  speakingAccent: ComputedRef<SpeechAccent | null>;
  /** Most recent playback error (`'not-allowed'` or `'failed'`), cleared on next `speak()` / `cancel()`. */
  lastError: ComputedRef<SpeechErrorCode | null>;
  /** Speaks `text` in `accent` (default `'en-US'`), cancelling any prior utterance. */
  speak: (text: string, accent?: SpeechAccent) => boolean;
  /** Cancels speech and clears active playback state. */
  cancel: () => void;
  /** Clears timers, detaches listeners, and stops active speech owned by this controller. */
  dispose: () => void;
}

function normalizeLang(lang: string | undefined): string {
  return (lang ?? '').trim().replace(/_/g, '-').toLowerCase();
}

function isEnglishVoice(voice: SpeechSynthesisVoice): boolean {
  const lang = normalizeLang(voice.lang);
  return lang === 'en' || lang.startsWith('en-');
}

function selectVoiceForAccent(
  voices: readonly SpeechSynthesisVoice[],
  accent: SpeechAccent,
): SpeechSynthesisVoice | null {
  const target = accent.toLowerCase();
  let best: SpeechSynthesisVoice | null = null;
  let bestScore = -1;

  for (const voice of voices) {
    if (!isEnglishVoice(voice)) {
      continue;
    }
    const lang = normalizeLang(voice.lang);
    const exactAccent = lang === target || lang.startsWith(`${target}-`);
    const score =
      (exactAccent ? 4 : 0) +
      (voice.localService ? 2 : 0) +
      (voice.default ? 1 : 0);
    if (score > bestScore) {
      best = voice;
      bestScore = score;
    }
  }

  return best;
}

function extractSpeechErrorCode(event: unknown): SpeechErrorCode | null {
  if (event && typeof event === 'object' && 'error' in event) {
    const raw = (event as {error?: unknown}).error;
    if (raw === 'canceled' || raw === 'interrupted') {
      return null;
    }
    if (raw === 'not-allowed') {
      return 'not-allowed';
    }
    return 'failed';
  }
  return 'failed';
}

function isNotAllowedError(err: unknown): boolean {
  return (
    err !== null &&
    typeof err === 'object' &&
    'name' in err &&
    (err as {name?: unknown}).name === 'NotAllowedError'
  );
}

function resolveSynthesis(explicit?: SpeechSynthesisLike | null): SpeechSynthesisLike | null {
  if (explicit !== undefined) {
    return explicit;
  }
  if (typeof window === 'undefined' || typeof window.speechSynthesis === 'undefined') {
    return null;
  }
  return window.speechSynthesis;
}

function resolveUtteranceCtor(explicit?: SpeechUtteranceCtor | null): SpeechUtteranceCtor | null {
  if (explicit !== undefined) {
    return explicit;
  }
  if (typeof SpeechSynthesisUtterance === 'undefined') {
    return null;
  }
  return SpeechSynthesisUtterance;
}

function readVoicesSafe(synthesis: SpeechSynthesisLike): SpeechSynthesisVoice[] | null {
  if (typeof synthesis.getVoices !== 'function') {
    return null;
  }
  try {
    const raw = synthesis.getVoices();
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw.filter((v): v is SpeechSynthesisVoice => Boolean(v && typeof v === 'object'));
  } catch {
    return [];
  }
}

/**
 * Creates a standalone speech synthesis controller. Call `dispose()` when done,
 * or use `useSpeech()` inside a Vue component / effect scope for automatic cleanup.
 */
export function createSpeechController(
  options: CreateSpeechControllerOptions = {},
): SpeechController {
  const synthesis = resolveSynthesis(options.synthesis);
  const UtteranceCtor = resolveUtteranceCtor(options.UtteranceCtor);
  const rate =
    typeof options.rate === 'number' && Number.isFinite(options.rate) && options.rate > 0
      ? options.rate
      : SPEECH_DEFAULT_RATE;
  const safetyResetMs =
    typeof options.safetyResetMs === 'number' &&
    Number.isFinite(options.safetyResetMs) &&
    options.safetyResetMs >= 0
      ? options.safetyResetMs
      : SPEECH_SAFETY_RESET_MS;
  const voicesSettleMs =
    typeof options.voicesSettleMs === 'number' &&
    Number.isFinite(options.voicesSettleMs) &&
    options.voicesSettleMs >= 0
      ? options.voicesSettleMs
      : SPEECH_VOICES_SETTLE_MS;

  const supported =
    synthesis !== null &&
    typeof synthesis.speak === 'function' &&
    typeof synthesis.cancel === 'function' &&
    typeof UtteranceCtor === 'function';

  const voicesRef = shallowRef<readonly SpeechSynthesisVoice[]>([]);
  const settledRef = ref<boolean>(!supported);
  const speakingAccentRef = ref<SpeechAccent | null>(null);
  const lastErrorRef = ref<SpeechErrorCode | null>(null);

  /** The utterance whose events may still update speaking state. */
  let activeUtterance: SpeechSynthesisUtterance | null = null;
  let speakResetTimer: ReturnType<typeof setTimeout> | null = null;
  let voicesSettleTimer: ReturnType<typeof setTimeout> | null = null;
  let listeningVoicesChanged = false;
  let disposed = false;

  function clearSpeakTimer(): void {
    if (speakResetTimer !== null) {
      globalThis.clearTimeout(speakResetTimer);
      speakResetTimer = null;
    }
  }

  function clearVoicesSettleTimer(): void {
    if (voicesSettleTimer !== null) {
      globalThis.clearTimeout(voicesSettleTimer);
      voicesSettleTimer = null;
    }
  }

  function refreshVoices(): void {
    if (disposed || !supported || !synthesis) {
      return;
    }
    const list = readVoicesSafe(synthesis);
    if (list === null) {
      settledRef.value = true;
      clearVoicesSettleTimer();
      return;
    }
    if (list.length > 0) {
      voicesRef.value = list;
      settledRef.value = true;
      clearVoicesSettleTimer();
    }
  }

  const onVoicesChanged = (): void => {
    refreshVoices();
  };

  if (supported && synthesis) {
    const initial = readVoicesSafe(synthesis);
    if (initial === null) {
      // Minimal stub or platform without getVoices(): ready immediately, voicesKnown = false.
      settledRef.value = true;
    } else {
      if (typeof synthesis.addEventListener === 'function') {
        synthesis.addEventListener('voiceschanged', onVoicesChanged);
        listeningVoicesChanged = true;
      }
      if (initial.length > 0) {
        voicesRef.value = initial;
        settledRef.value = true;
      } else {
        voicesSettleTimer = globalThis.setTimeout(() => {
          voicesSettleTimer = null;
          if (!disposed) {
            refreshVoices();
            settledRef.value = true;
          }
        }, voicesSettleMs);
      }
    }
  }

  const isSupported = computed<boolean>(() => supported);
  const voicesKnown = computed<boolean>(() => voicesRef.value.length > 0);
  const availability = computed<SpeechAvailability>(() => {
    if (!supported) {
      return 'unsupported';
    }
    if (voicesRef.value.length > 0) {
      return voicesRef.value.some(isEnglishVoice) ? 'ready' : 'no-english-voice';
    }
    return settledRef.value ? 'ready' : 'loading';
  });
  const speakingAccent = computed<SpeechAccent | null>(() => speakingAccentRef.value);
  const speaking = computed<boolean>(() => speakingAccentRef.value !== null);
  const lastError = computed<SpeechErrorCode | null>(() => lastErrorRef.value);

  function speak(text: string, accent: SpeechAccent = 'en-US'): boolean {
    if (disposed) {
      return false;
    }
    if (!supported || !synthesis || !UtteranceCtor) {
      lastErrorRef.value = 'failed';
      return false;
    }
    if (!text.trim()) {
      return false;
    }
    refreshVoices();
    clearSpeakTimer();
    // cancel() fires `error`/`end` on the previous utterance asynchronously; the
    // identity check below keeps those late events from clearing the new state.
    activeUtterance = null;
    lastErrorRef.value = null;
    try {
      synthesis.cancel();
    } catch {
      // Ignore cancel errors from quirky browser implementations before speaking.
    }

    const utterance = new UtteranceCtor(text);
    utterance.lang = accent;
    utterance.rate = rate;
    const voice = selectVoiceForAccent(voicesRef.value, accent);
    if (voice) {
      try {
        utterance.voice = voice;
      } catch {
        // Fall back to utterance.lang if the runtime rejects a non-native voice object.
      }
    }

    activeUtterance = utterance;
    speakingAccentRef.value = accent;

    utterance.onend = () => {
      if (activeUtterance !== utterance) {
        return;
      }
      activeUtterance = null;
      speakingAccentRef.value = null;
      clearSpeakTimer();
    };

    utterance.onerror = (event: SpeechSynthesisErrorEvent) => {
      if (activeUtterance !== utterance) {
        return;
      }
      activeUtterance = null;
      speakingAccentRef.value = null;
      clearSpeakTimer();
      const code = extractSpeechErrorCode(event);
      if (code !== null) {
        lastErrorRef.value = code;
      }
    };

    speakResetTimer = globalThis.setTimeout(() => {
      if (activeUtterance === utterance) {
        // Clear only the speaking highlight; retain `activeUtterance` so
        // dispose()/cancel() can still stop playback that outlives the timer.
        speakingAccentRef.value = null;
      }
      speakResetTimer = null;
    }, safetyResetMs);

    try {
      synthesis.speak(utterance);
      return true;
    } catch (err) {
      if (activeUtterance === utterance) {
        activeUtterance = null;
        speakingAccentRef.value = null;
        clearSpeakTimer();
      }
      lastErrorRef.value = isNotAllowedError(err) ? 'not-allowed' : 'failed';
      return false;
    }
  }

  function cancel(): void {
    clearSpeakTimer();
    activeUtterance = null;
    speakingAccentRef.value = null;
    lastErrorRef.value = null;
    if (supported && synthesis) {
      try {
        synthesis.cancel();
      } catch {
        // Ignore cancel failures during teardown or browser quirks.
      }
    }
  }

  function dispose(): void {
    if (disposed) {
      return;
    }
    disposed = true;
    clearSpeakTimer();
    clearVoicesSettleTimer();
    if (
      listeningVoicesChanged &&
      synthesis &&
      typeof synthesis.removeEventListener === 'function'
    ) {
      synthesis.removeEventListener('voiceschanged', onVoicesChanged);
      listeningVoicesChanged = false;
    }
    // Stop reading only if this controller owns an active utterance.
    if (activeUtterance !== null && supported && synthesis) {
      activeUtterance = null;
      speakingAccentRef.value = null;
      try {
        synthesis.cancel();
      } catch {
        // Ignore cancel failures during teardown.
      }
    }
  }

  return {
    isSupported,
    availability,
    voicesKnown,
    speaking,
    speakingAccent,
    lastError,
    speak,
    cancel,
    dispose,
  };
}

/**
 * Component/scope-aware speech controller that disposes automatically on unmount
 * or when its enclosing Vue `effectScope` stops.
 */
export function useSpeech(options: CreateSpeechControllerOptions = {}): SpeechController {
  const controller = createSpeechController(options);
  if (getCurrentInstance()) {
    onUnmounted(() => {
      controller.dispose();
    });
  } else if (getCurrentScope()) {
    onScopeDispose(() => {
      controller.dispose();
    });
  }
  return controller;
}
