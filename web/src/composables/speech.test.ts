/**
 * @fileoverview Unit tests for `composables/speech.ts` covering voice discovery,
 * the empty-voices Android WebView rule, accent voice selection, utterance
 * identity guards, safety reset timers, error classification, and cleanup.
 */

import {mount} from '@vue/test-utils';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {defineComponent, effectScope} from 'vue';
import {
  createSpeechController,
  SPEECH_DEFAULT_RATE,
  SPEECH_SAFETY_RESET_MS,
  SPEECH_VOICES_SETTLE_MS,
  useSpeech,
  type SpeechController,
  type SpeechSynthesisLike,
  type SpeechUtteranceCtor,
} from './speech';

interface MockUtterance {
  text: string;
  lang: string;
  rate: number;
  voice: SpeechSynthesisVoice | null;
  onend: ((ev?: Event) => void) | null;
  onerror: ((ev?: Partial<SpeechSynthesisErrorEvent>) => void) | null;
}

function createFakeUtteranceCtor(): {
  Ctor: SpeechUtteranceCtor;
  instances: MockUtterance[];
} {
  const instances: MockUtterance[] = [];
  class FakeUtterance implements MockUtterance {
    text: string;
    lang = '';
    rate = 1;
    voice: SpeechSynthesisVoice | null = null;
    onend: ((ev?: Event) => void) | null = null;
    onerror: ((ev?: Partial<SpeechSynthesisErrorEvent>) => void) | null = null;

    constructor(text: string) {
      this.text = text;
      instances.push(this);
    }
  }
  return {
    Ctor: FakeUtterance as unknown as SpeechUtteranceCtor,
    instances,
  };
}

function makeVoice(
  lang: string,
  name: string,
  opts: {localService?: boolean; default?: boolean} = {},
): SpeechSynthesisVoice {
  return {
    lang,
    name,
    voiceURI: name,
    localService: opts.localService ?? false,
    default: opts.default ?? false,
  };
}

interface FakeSynthesisHarness {
  synthesis: SpeechSynthesisLike;
  speakSpy: ReturnType<typeof vi.fn>;
  cancelSpy: ReturnType<typeof vi.fn>;
  addEventListenerSpy: ReturnType<typeof vi.fn>;
  removeEventListenerSpy: ReturnType<typeof vi.fn>;
  setVoices: (next: SpeechSynthesisVoice[]) => void;
  fireVoicesChanged: () => void;
  listenerCount: () => number;
}

function createFakeSynthesis(initialVoices: SpeechSynthesisVoice[] = []): FakeSynthesisHarness {
  let voices = [...initialVoices];
  const listeners = new Set<EventListenerOrEventListenerObject>();

  const speakSpy = vi.fn();
  const cancelSpy = vi.fn();
  const addEventListenerSpy = vi.fn(
    (type: string, listener: EventListenerOrEventListenerObject | null) => {
      if (type === 'voiceschanged' && listener) {
        listeners.add(listener);
      }
    },
  );
  const removeEventListenerSpy = vi.fn(
    (type: string, listener: EventListenerOrEventListenerObject | null) => {
      if (type === 'voiceschanged' && listener) {
        listeners.delete(listener);
      }
    },
  );

  const synthesis: SpeechSynthesisLike = {
    speak: speakSpy as unknown as SpeechSynthesis['speak'],
    cancel: cancelSpy as unknown as SpeechSynthesis['cancel'],
    getVoices: () => voices,
    addEventListener: addEventListenerSpy as unknown as SpeechSynthesis['addEventListener'],
    removeEventListener:
      removeEventListenerSpy as unknown as SpeechSynthesis['removeEventListener'],
  };

  return {
    synthesis,
    speakSpy,
    cancelSpy,
    addEventListenerSpy,
    removeEventListenerSpy,
    setVoices(next: SpeechSynthesisVoice[]) {
      voices = [...next];
    },
    fireVoicesChanged() {
      const ev = new Event('voiceschanged');
      for (const listener of [...listeners]) {
        if (typeof listener === 'function') {
          listener(ev);
        } else {
          listener.handleEvent(ev);
        }
      }
    },
    listenerCount: () => listeners.size,
  };
}

describe('composables/speech.ts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('support detection', () => {
    it('reports unsupported when speechSynthesis is absent', () => {
      const {Ctor} = createFakeUtteranceCtor();
      const ctrl = createSpeechController({synthesis: null, UtteranceCtor: Ctor});

      expect(ctrl.isSupported.value).toBe(false);
      expect(ctrl.availability.value).toBe('unsupported');
      expect(ctrl.voicesKnown.value).toBe(false);
      expect(ctrl.speaking.value).toBe(false);
      expect(ctrl.speakingAccent.value).toBeNull();
      expect(ctrl.lastError.value).toBeNull();

      expect(ctrl.speak('hello')).toBe(false);
      expect(ctrl.lastError.value).toBe('failed');
      ctrl.dispose();
    });

    it('reports unsupported when SpeechSynthesisUtterance is absent', () => {
      const harness = createFakeSynthesis([makeVoice('en-US', 'US')]);
      const ctrl = createSpeechController({
        synthesis: harness.synthesis,
        UtteranceCtor: null,
      });

      expect(ctrl.isSupported.value).toBe(false);
      expect(ctrl.availability.value).toBe('unsupported');
      expect(ctrl.voicesKnown.value).toBe(false);
      expect(harness.listenerCount()).toBe(0);
      expect(ctrl.speak('hello')).toBe(false);
      expect(ctrl.lastError.value).toBe('failed');
      ctrl.dispose();
    });

    it('supports minimal speechSynthesis stubs without getVoices', () => {
      const {Ctor, instances} = createFakeUtteranceCtor();
      const speakSpy = vi.fn();
      const cancelSpy = vi.fn();
      const ctrl = createSpeechController({
        synthesis: {
          speak: speakSpy as unknown as SpeechSynthesis['speak'],
          cancel: cancelSpy as unknown as SpeechSynthesis['cancel'],
        },
        UtteranceCtor: Ctor,
      });

      expect(ctrl.isSupported.value).toBe(true);
      expect(ctrl.availability.value).toBe('ready');
      expect(ctrl.voicesKnown.value).toBe(false);

      expect(ctrl.speak('resilient', 'en-GB')).toBe(true);
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(speakSpy).toHaveBeenCalledTimes(1);
      expect(instances[0]!.voice).toBeNull();
      expect(instances[0]!.lang).toBe('en-GB');
      expect(instances[0]!.rate).toBe(SPEECH_DEFAULT_RATE);
      ctrl.dispose();
    });
  });

  describe('voice availability and empty-voices rule', () => {
    it('reports ready immediately when initial voices include an English voice', () => {
      const harness = createFakeSynthesis([
        makeVoice('zh-CN', 'Chinese'),
        makeVoice('en_GB', 'British'),
      ]);
      const {Ctor} = createFakeUtteranceCtor();
      const ctrl = createSpeechController({synthesis: harness.synthesis, UtteranceCtor: Ctor});

      expect(ctrl.availability.value).toBe('ready');
      expect(ctrl.voicesKnown.value).toBe(true);
      ctrl.dispose();
    });

    it('hard-disables with no-english-voice when non-empty voices contain no en* voice', () => {
      const harness = createFakeSynthesis([
        makeVoice('zh-CN', 'Chinese'),
        makeVoice('ja-JP', 'Japanese'),
      ]);
      const {Ctor} = createFakeUtteranceCtor();
      const ctrl = createSpeechController({synthesis: harness.synthesis, UtteranceCtor: Ctor});

      expect(ctrl.availability.value).toBe('no-english-voice');
      expect(ctrl.voicesKnown.value).toBe(true);
      ctrl.dispose();
    });

    it('waits in loading until voiceschanged populates an English voice', () => {
      const harness = createFakeSynthesis([]);
      const {Ctor} = createFakeUtteranceCtor();
      const ctrl = createSpeechController({synthesis: harness.synthesis, UtteranceCtor: Ctor});

      expect(ctrl.availability.value).toBe('loading');
      expect(ctrl.voicesKnown.value).toBe(false);

      // Spurious empty voiceschanged before voices load keeps loading state.
      harness.fireVoicesChanged();
      expect(ctrl.availability.value).toBe('loading');
      expect(ctrl.voicesKnown.value).toBe(false);

      harness.setVoices([makeVoice('en-US', 'Samantha', {localService: true})]);
      harness.fireVoicesChanged();
      expect(ctrl.availability.value).toBe('ready');
      expect(ctrl.voicesKnown.value).toBe(true);
      ctrl.dispose();
    });

    it('transitions from loading to no-english-voice when voiceschanged supplies only non-English voices', () => {
      const harness = createFakeSynthesis([]);
      const {Ctor} = createFakeUtteranceCtor();
      const ctrl = createSpeechController({synthesis: harness.synthesis, UtteranceCtor: Ctor});

      expect(ctrl.availability.value).toBe('loading');
      harness.setVoices([makeVoice('fr-FR', 'French')]);
      harness.fireVoicesChanged();
      expect(ctrl.availability.value).toBe('no-english-voice');
      expect(ctrl.voicesKnown.value).toBe(true);
      ctrl.dispose();
    });

    it('reports ready with voicesKnown=false when voices remain empty after the settle timeout', () => {
      const harness = createFakeSynthesis([]);
      const {Ctor} = createFakeUtteranceCtor();
      const ctrl = createSpeechController({synthesis: harness.synthesis, UtteranceCtor: Ctor});

      expect(ctrl.availability.value).toBe('loading');
      expect(ctrl.voicesKnown.value).toBe(false);

      vi.advanceTimersByTime(SPEECH_VOICES_SETTLE_MS - 1);
      expect(ctrl.availability.value).toBe('loading');

      vi.advanceTimersByTime(1);
      expect(ctrl.availability.value).toBe('ready');
      expect(ctrl.voicesKnown.value).toBe(false);

      // Late voiceschanged after settle still updates capability live.
      harness.setVoices([makeVoice('de-DE', 'German')]);
      harness.fireVoicesChanged();
      expect(ctrl.voicesKnown.value).toBe(true);
      expect(ctrl.availability.value).toBe('no-english-voice');

      harness.setVoices([makeVoice('de-DE', 'German'), makeVoice('en', 'English')]);
      harness.fireVoicesChanged();
      expect(ctrl.voicesKnown.value).toBe(true);
      expect(ctrl.availability.value).toBe('ready');
      ctrl.dispose();
    });
  });

  describe('voice selection and playback safeguards', () => {
    it('selects a matching en-US or en-GB voice preferring local and default voices', () => {
      const zhVoice = makeVoice('zh-CN', 'Tingting', {localService: true, default: true});
      const usRemote = makeVoice('en-US', 'Google US', {localService: false, default: false});
      const usLocal = makeVoice('en-US', 'Samantha', {localService: true, default: false});
      const usLocalDefault = makeVoice('en-US', 'Alex', {localService: true, default: true});
      const gbLocal = makeVoice('en-GB', 'Daniel', {localService: true, default: false});
      const harness = createFakeSynthesis([zhVoice, usRemote, usLocal, usLocalDefault, gbLocal]);
      const {Ctor, instances} = createFakeUtteranceCtor();
      const ctrl = createSpeechController({synthesis: harness.synthesis, UtteranceCtor: Ctor});

      expect(ctrl.speak('eloquent')).toBe(true);
      expect(instances[0]!.lang).toBe('en-US');
      expect(instances[0]!.rate).toBe(0.92);
      expect(instances[0]!.voice).toBe(usLocalDefault);
      expect(ctrl.speaking.value).toBe(true);
      expect(ctrl.speakingAccent.value).toBe('en-US');

      expect(ctrl.speak('eloquent', 'en-GB')).toBe(true);
      expect(instances[1]!.lang).toBe('en-GB');
      expect(instances[1]!.voice).toBe(gbLocal);
      expect(ctrl.speakingAccent.value).toBe('en-GB');
      ctrl.dispose();
    });

    it('falls back to another English voice when the requested accent is missing and never picks non-English', () => {
      const zhVoice = makeVoice('zh-CN', 'Tingting', {localService: true, default: true});
      const usVoice = makeVoice('en-US', 'Samantha', {localService: true});
      const harness = createFakeSynthesis([zhVoice, usVoice]);
      const {Ctor, instances} = createFakeUtteranceCtor();
      const ctrl = createSpeechController({synthesis: harness.synthesis, UtteranceCtor: Ctor});

      expect(ctrl.speak('resilient', 'en-GB')).toBe(true);
      expect(instances[0]!.voice).toBe(usVoice);

      // When only non-English voices exist, leave utterance.voice untouched.
      harness.setVoices([zhVoice]);
      harness.fireVoicesChanged();
      expect(ctrl.speak('resilient', 'en-US')).toBe(true);
      expect(instances[1]!.voice).toBeNull();
      ctrl.dispose();
    });

    it('guards speaking state and lastError against stale interrupted/end events after cancel', () => {
      const harness = createFakeSynthesis([makeVoice('en-US', 'US'), makeVoice('en-GB', 'GB')]);
      const {Ctor, instances} = createFakeUtteranceCtor();
      const ctrl = createSpeechController({synthesis: harness.synthesis, UtteranceCtor: Ctor});

      ctrl.speak('alpha', 'en-GB');
      ctrl.speak('beta', 'en-US');
      expect(instances).toHaveLength(2);
      expect(harness.cancelSpy).toHaveBeenCalledTimes(2);

      // Late events from the superseded first utterance must be ignored.
      instances[0]!.onerror?.({error: 'interrupted'});
      instances[0]!.onerror?.({error: 'synthesis-failed'});
      instances[0]!.onend?.();
      expect(ctrl.speaking.value).toBe(true);
      expect(ctrl.speakingAccent.value).toBe('en-US');
      expect(ctrl.lastError.value).toBeNull();

      // Active utterance ending resets state cleanly.
      instances[1]!.onend?.();
      expect(ctrl.speaking.value).toBe(false);
      expect(ctrl.speakingAccent.value).toBeNull();
      ctrl.dispose();
    });

    it('clears the speaking indicator at 2600 ms but keeps utterance ownership so dispose() still cancels', () => {
      const harness = createFakeSynthesis([makeVoice('en-US', 'US')]);
      const {Ctor, instances} = createFakeUtteranceCtor();
      const ctrl = createSpeechController({synthesis: harness.synthesis, UtteranceCtor: Ctor});

      ctrl.speak('persistent', 'en-US');
      expect(ctrl.speaking.value).toBe(true);
      harness.cancelSpy.mockClear();

      vi.advanceTimersByTime(SPEECH_SAFETY_RESET_MS - 1);
      expect(ctrl.speaking.value).toBe(true);

      // Advance past 2600 ms (3 s total): highlight clears, but ownership stays until onend/cancel/dispose.
      vi.advanceTimersByTime(401);
      expect(ctrl.speaking.value).toBe(false);
      expect(ctrl.speakingAccent.value).toBeNull();

      ctrl.dispose();
      expect(harness.cancelSpy).toHaveBeenCalledTimes(1);

      // Separate controller: if onend fires after the 2600 ms timer, ownership clears and dispose does not cancel.
      const ctrl2 = createSpeechController({synthesis: harness.synthesis, UtteranceCtor: Ctor});
      ctrl2.speak('finishes-late', 'en-US');
      harness.cancelSpy.mockClear();
      vi.advanceTimersByTime(3000);
      expect(ctrl2.speaking.value).toBe(false);
      instances[1]!.onend?.();
      ctrl2.dispose();
      expect(harness.cancelSpy).not.toHaveBeenCalled();
    });

    it('classifies not-allowed, failed, and canceled/interrupted utterance errors', () => {
      const harness = createFakeSynthesis([makeVoice('en-US', 'US')]);
      const {Ctor, instances} = createFakeUtteranceCtor();
      const ctrl = createSpeechController({synthesis: harness.synthesis, UtteranceCtor: Ctor});

      ctrl.speak('blocked');
      instances[0]!.onerror?.({error: 'not-allowed'});
      expect(ctrl.speaking.value).toBe(false);
      expect(ctrl.lastError.value).toBe('not-allowed');

      // Next speak clears prior error.
      ctrl.speak('broken');
      expect(ctrl.lastError.value).toBeNull();
      instances[1]!.onerror?.({error: 'synthesis-failed'});
      expect(ctrl.lastError.value).toBe('failed');

      // Canceled / interrupted externally resets speaking without recording a failure.
      ctrl.speak('quiet');
      instances[2]!.onerror?.({error: 'interrupted'});
      expect(ctrl.speaking.value).toBe(false);
      expect(ctrl.lastError.value).toBeNull();

      // Explicit cancel clears state and error.
      ctrl.speak('fail-again');
      instances[3]!.onerror?.({error: 'audio-hardware'});
      expect(ctrl.lastError.value).toBe('failed');
      ctrl.cancel();
      expect(ctrl.lastError.value).toBeNull();
      ctrl.dispose();
    });

    it('handles synchronous throws from synthesis.speak and empty input safely', () => {
      const harness = createFakeSynthesis([makeVoice('en-US', 'US')]);
      const {Ctor} = createFakeUtteranceCtor();
      const ctrl = createSpeechController({synthesis: harness.synthesis, UtteranceCtor: Ctor});

      expect(ctrl.speak('   ')).toBe(false);
      expect(harness.speakSpy).not.toHaveBeenCalled();

      harness.speakSpy.mockImplementationOnce(() => {
        const err = new Error('gesture required');
        err.name = 'NotAllowedError';
        throw err;
      });
      expect(ctrl.speak('hello')).toBe(false);
      expect(ctrl.speaking.value).toBe(false);
      expect(ctrl.lastError.value).toBe('not-allowed');

      harness.speakSpy.mockImplementationOnce(() => {
        throw new Error('boom');
      });
      expect(ctrl.speak('hello')).toBe(false);
      expect(ctrl.speaking.value).toBe(false);
      expect(ctrl.lastError.value).toBe('failed');
      ctrl.dispose();
    });
  });

  describe('cleanup and Vue lifecycle integration', () => {
    it('detaches listeners and cancels only active speech on dispose', () => {
      const harness = createFakeSynthesis([]);
      const {Ctor} = createFakeUtteranceCtor();

      // Disposing while idle must not invoke synthesis.cancel().
      const idleCtrl = createSpeechController({synthesis: harness.synthesis, UtteranceCtor: Ctor});
      expect(harness.listenerCount()).toBe(1);
      idleCtrl.dispose();
      expect(harness.listenerCount()).toBe(0);
      expect(harness.cancelSpy).not.toHaveBeenCalled();
      expect(idleCtrl.speak('after-dispose')).toBe(false);

      // Disposing while actively speaking cancels the active utterance once.
      const activeCtrl = createSpeechController({
        synthesis: harness.synthesis,
        UtteranceCtor: Ctor,
      });
      activeCtrl.speak('mid-flight');
      harness.cancelSpy.mockClear();
      activeCtrl.dispose();
      expect(harness.cancelSpy).toHaveBeenCalledTimes(1);
      expect(activeCtrl.speaking.value).toBe(false);
      expect(harness.listenerCount()).toBe(0);
      // Idempotent second dispose.
      activeCtrl.dispose();
      expect(harness.cancelSpy).toHaveBeenCalledTimes(1);
    });

    it('cleans up automatically on Vue component unmount and effectScope stop', () => {
      const harness = createFakeSynthesis([makeVoice('en-US', 'US')]);
      const {Ctor} = createFakeUtteranceCtor();

      let compSpeech: SpeechController | null = null;
      const TestComp = defineComponent({
        setup() {
          compSpeech = useSpeech({synthesis: harness.synthesis, UtteranceCtor: Ctor});
          return {};
        },
        template: '<div />',
      });

      const wrapper = mount(TestComp);
      expect(harness.listenerCount()).toBe(1);
      compSpeech!.speak('unmount-me');
      harness.cancelSpy.mockClear();

      wrapper.unmount();
      expect(harness.cancelSpy).toHaveBeenCalledTimes(1);
      expect(harness.listenerCount()).toBe(0);

      // Effect scope cleanup outside a component.
      const scope = effectScope();
      let scopedSpeech: SpeechController | null = null;
      scope.run(() => {
        scopedSpeech = useSpeech({synthesis: harness.synthesis, UtteranceCtor: Ctor});
      });
      expect(harness.listenerCount()).toBe(1);
      scopedSpeech!.speak('scope-stop');
      harness.cancelSpy.mockClear();

      scope.stop();
      expect(harness.cancelSpy).toHaveBeenCalledTimes(1);
      expect(harness.listenerCount()).toBe(0);
    });

    it('falls back to utterance.lang when setting utterance.voice throws a TypeError', () => {
      const harness = createFakeSynthesis([makeVoice('en-GB', 'Stub GB')]);
      const spoken: Array<{text: string; lang: string}> = [];
      class StrictVoiceUtterance {
        text: string;
        lang = '';
        rate = 1;
        onend: (() => void) | null = null;
        onerror: ((e: SpeechSynthesisErrorEvent) => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
        set voice(_val: SpeechSynthesisVoice | null) {
          throw new TypeError('Failed to convert value to SpeechSynthesisVoice');
        }
      }
      harness.speakSpy.mockImplementation((u) => {
        spoken.push({text: u.text, lang: u.lang});
      });

      const ctrl = createSpeechController({
        synthesis: harness.synthesis,
        UtteranceCtor: StrictVoiceUtterance as unknown as typeof SpeechSynthesisUtterance,
      });
      try {
        expect(ctrl.speak('serendipity', 'en-GB')).toBe(true);
        expect(spoken).toEqual([{text: 'serendipity', lang: 'en-GB'}]);
        expect(ctrl.speaking.value).toBe(true);
        expect(ctrl.speakingAccent.value).toBe('en-GB');
      } finally {
        ctrl.dispose();
      }
    });
  });
});
