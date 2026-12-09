<template>
  <article class="word-card">
    <header class="word-header">
      <div class="word-headline-row">
        <h2 class="headword">{{ word.word }}</h2>
        <span
          v-if="word.cefr"
          class="meta-badge"
          :class="isInferredCefr ? 'meta-badge-cefr-inferred' : 'meta-badge-cefr'"
          :data-cefr="word.cefr"
          :title="cefrTitle"
        >
          CEFR {{ word.cefr }}<template v-if="isInferredCefr">{{ t('word.cefrInferredSuffix') }}</template>
          <span v-if="isInferredCefr" class="sr-only">
            {{ cefrTitle }}
          </span>
        </span>
      </div>

      <div v-if="word.ipa?.uk || word.ipa?.us" class="ipa-row">
        <button
          v-if="word.ipa?.uk"
          type="button"
          class="ipa-btn"
          :class="{'is-speaking': speakingAccent === 'en-GB'}"
          :aria-label="t('word.pronounceUkAria', {word: word.word})"
          @click="speakWord(word.word, 'en-GB')"
        >
          <span class="ipa-region">UK</span>
          <span class="ipa-phonetic">{{ word.ipa.uk }}</span>
          <AppIcon name="volume" :size="14" />
        </button>
        <button
          v-if="word.ipa?.us"
          type="button"
          class="ipa-btn"
          :class="{'is-speaking': speakingAccent === 'en-US'}"
          :aria-label="t('word.pronounceUsAria', {word: word.word})"
          @click="speakWord(word.word, 'en-US')"
        >
          <span class="ipa-region">US</span>
          <span class="ipa-phonetic">{{ word.ipa.us }}</span>
          <AppIcon name="volume" :size="14" />
        </button>
      </div>

      <div v-if="secondaryMetaItems.length > 0" class="word-meta-stamps">
        <span v-for="item in secondaryMetaItems" :key="item" class="meta-stamp">{{ item }}</span>
      </div>
    </header>

    <div class="word-body">
      <ol v-if="word.senses?.length" class="sense-list">
        <li v-for="(sense, idx) in word.senses" :key="idx" class="sense-item">
          <span class="sense-index tabular-nums" aria-hidden="true">{{ String(idx + 1).padStart(2, '0') }}</span>
          <span class="sense-pos">{{ sense.pos }}</span>
          <div class="sense-body">
            <p v-if="sense.zh" class="sense-zh">{{ sense.zh }}</p>
            <p v-if="sense.en" class="sense-en">{{ sense.en }}</p>
          </div>
        </li>
      </ol>

      <details v-if="exchangeEntries.length > 0" class="exchange-disclosure">
        <summary class="exchange-summary">
          <span>{{ t('word.inflections', {count: exchangeEntries.length}) }}</span>
          <AppIcon name="chevron-down" :size="14" class="disclosure-chevron" />
        </summary>
        <div class="exchange-row">
          <span v-for="[key, val] in exchangeEntries" :key="key" class="exchange-chip">
            <span class="exchange-key">{{ formatExchangeLabel(key) }}</span>
            <span class="exchange-val">{{ val }}</span>
          </span>
        </div>
      </details>

      <section v-if="word.examples?.length" class="examples-section" :aria-label="t('word.examplesAria')">
        <h3 class="section-label">{{ t('word.examplesHeading') }}</h3>
        <ul class="example-list">
          <li
            v-for="(ex, idx) in word.examples"
            :key="idx"
            class="example-item"
          >
            <p class="example-en">
              <template v-for="(seg, sIdx) in splitHighlightedExample(ex.en)" :key="sIdx">
                <mark v-if="seg.match" class="example-highlight">{{ seg.text }}</mark>
                <template v-else>{{ seg.text }}</template>
              </template>
            </p>
            <p class="example-zh">{{ ex.zh }}</p>
            <p class="attribution-line" :title="formatFullAttribution(ex)">
              {{ ex.source }}
            </p>
          </li>
        </ul>
      </section>

      <slot />
    </div>
  </article>
</template>

<script setup lang="ts">
import {computed, onUnmounted, ref} from 'vue';
import {examTagLabel} from '../composables/exam_tags';
import {useI18n, type MessageKey} from '../composables/i18n';
import type {CefrSource, ExampleSentence, LexicalWord} from '../types';
import AppIcon from './AppIcon.vue';

const CEFR_SOURCE_KEYS: Record<CefrSource, MessageKey> = {
  cefrj: 'word.cefrSource.cefrj',
  octanove: 'word.cefrSource.octanove',
  curated: 'word.cefrSource.curated',
  inferred: 'word.cefrSource.inferred',
};

const EXCHANGE_KEYS: Record<string, MessageKey> = {
  p: 'word.exchange.p',
  d: 'word.exchange.d',
  i: 'word.exchange.i',
  '3': 'word.exchange.3',
  r: 'word.exchange.r',
  t: 'word.exchange.t',
  s: 'word.exchange.s',
  '0': 'word.exchange.0',
};

const props = defineProps<{
  word: LexicalWord;
}>();

const {t} = useI18n();
const speakingAccent = ref<'en-GB' | 'en-US' | null>(null);
let speakResetTimer: number | null = null;
/** The utterance whose events may still update `speakingAccent`. */
let activeUtterance: SpeechSynthesisUtterance | null = null;

const isInferredCefr = computed<boolean>(
  () => props.word.cefr_source === 'inferred',
);

const cefrTitle = computed<string | undefined>(() =>
  props.word.cefr_source ? t(CEFR_SOURCE_KEYS[props.word.cefr_source]) : undefined,
);

const displayTags = computed<string[]>(() => {
  const tags = props.word.tags ?? [];
  const ngslLower = props.word.ngsl_tier?.toLowerCase();
  if (!ngslLower) {
    return tags;
  }
  return tags.filter((tag) => tag.toLowerCase() !== ngslLower);
});

const secondaryMetaItems = computed<string[]>(() => {
  const items: string[] = [];
  if (props.word.oxford_3000) {
    items.push('Oxford 3000');
  }
  if (props.word.ngsl_tier) {
    items.push(props.word.ngsl_tier);
  }
  for (const tag of displayTags.value) {
    const label = examTagLabel(tag) ?? tag.toUpperCase();
    if (!items.includes(label)) {
      items.push(label);
    }
  }
  return items;
});

const exchangeEntries = computed<[string, string][]>(() => {
  if (!props.word.exchange) {
    return [];
  }
  return Object.entries(props.word.exchange).filter(
    ([, val]) => Boolean(val && val.trim().length > 0),
  );
});

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const highlightPattern = computed<RegExp | null>(() => {
  const candidates = new Set<string>();
  const base = props.word.word?.trim();
  if (base) {
    candidates.add(base);
  }
  if (props.word.exchange) {
    for (const val of Object.values(props.word.exchange)) {
      const cleaned = val?.trim();
      if (cleaned) {
        candidates.add(cleaned);
      }
    }
  }
  const sorted = [...candidates].sort((a, b) => b.length - a.length);
  if (sorted.length === 0) {
    return null;
  }
  return new RegExp(`\\b(${sorted.map(escapeRegExp).join('|')})\\b`, 'gi');
});

function splitHighlightedExample(
  sentence: string,
): Array<{text: string; match: boolean}> {
  const pattern = highlightPattern.value;
  if (!pattern || !sentence) {
    return [{text: sentence, match: false}];
  }
  const segments: Array<{text: string; match: boolean}> = [];
  let lastIdx = 0;
  for (const m of sentence.matchAll(pattern)) {
    const start = m.index ?? 0;
    if (start > lastIdx) {
      segments.push({text: sentence.slice(lastIdx, start), match: false});
    }
    segments.push({text: m[0], match: true});
    lastIdx = start + m[0].length;
  }
  if (lastIdx < sentence.length) {
    segments.push({text: sentence.slice(lastIdx), match: false});
  }
  return segments.length > 0 ? segments : [{text: sentence, match: false}];
}

function formatExchangeLabel(key: string): string {
  const msgKey = EXCHANGE_KEYS[key];
  return msgKey ? t(msgKey) : key;
}

function formatFullAttribution(ex: ExampleSentence): string {
  const parts = [ex.source, ex.license];
  if (ex.attribution && !ex.attribution.includes(ex.license)) {
    parts.push(ex.attribution);
  }
  return parts.join(' · ');
}

function clearSpeakTimer(): void {
  if (speakResetTimer !== null) {
    window.clearTimeout(speakResetTimer);
    speakResetTimer = null;
  }
}

function speakWord(text: string, lang: 'en-GB' | 'en-US'): void {
  if (
    typeof window === 'undefined' ||
    typeof window.speechSynthesis === 'undefined' ||
    typeof SpeechSynthesisUtterance === 'undefined'
  ) {
    return;
  }
  clearSpeakTimer();
  // cancel() fires `error`/`end` on the previous utterance asynchronously; the
  // identity check below keeps those late events from clearing the new state.
  activeUtterance = null;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = lang;
  utterance.rate = 0.92;
  activeUtterance = utterance;
  speakingAccent.value = lang;
  const finish = (): void => {
    if (activeUtterance !== utterance) {
      return;
    }
    activeUtterance = null;
    speakingAccent.value = null;
    clearSpeakTimer();
  };
  utterance.onend = finish;
  utterance.onerror = finish;
  speakResetTimer = window.setTimeout(() => {
    if (activeUtterance === utterance) {
      speakingAccent.value = null;
    }
    speakResetTimer = null;
  }, 2600);
  window.speechSynthesis.speak(utterance);
}

onUnmounted(() => {
  clearSpeakTimer();
  // Stop reading a word whose card is no longer on screen.
  if (activeUtterance !== null && typeof window !== 'undefined' && window.speechSynthesis) {
    activeUtterance = null;
    window.speechSynthesis.cancel();
  }
});
</script>
