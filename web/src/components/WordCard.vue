<template>
  <article class="word-card">
    <header class="word-header">
      <div class="word-headline-row">
        <h2 class="headword">{{ word.word }}</h2>
        <span
          v-if="word.cefr"
          class="meta-badge"
          :class="isInferredCefr ? 'meta-badge-cefr-inferred' : 'meta-badge-cefr'"
          :title="cefrTitle"
        >
          CEFR {{ word.cefr }}<template v-if="isInferredCefr"> · 推断</template>
          <span v-if="isInferredCefr" class="sr-only">
            （{{ cefrTitle }}）
          </span>
        </span>
      </div>

      <p v-if="secondaryMetaItems.length > 0" class="word-meta-line">
        <template v-for="(item, idx) in secondaryMetaItems" :key="item">
          <span v-if="idx > 0" class="meta-dot" aria-hidden="true">·</span>
          <span>{{ item }}</span>
        </template>
      </p>

      <div v-if="word.ipa?.uk || word.ipa?.us" class="ipa-row">
        <button
          v-if="word.ipa?.uk"
          type="button"
          class="ipa-btn"
          :class="{'is-speaking': speakingAccent === 'en-GB'}"
          :aria-label="`朗读 ${word.word} 英式发音`"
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
          :aria-label="`朗读 ${word.word} 美式发音`"
          @click="speakWord(word.word, 'en-US')"
        >
          <span class="ipa-region">US</span>
          <span class="ipa-phonetic">{{ word.ipa.us }}</span>
          <AppIcon name="volume" :size="14" />
        </button>
      </div>
    </header>

    <ul v-if="word.senses?.length" class="sense-list">
      <li v-for="(sense, idx) in word.senses" :key="idx" class="sense-item">
        <span class="sense-pos">{{ sense.pos }}</span>
        <div class="sense-body">
          <p v-if="sense.zh" class="sense-zh">{{ sense.zh }}</p>
          <p v-if="sense.en" class="sense-en">{{ sense.en }}</p>
        </div>
      </li>
    </ul>

    <details v-if="exchangeEntries.length > 0" class="exchange-disclosure">
      <summary class="exchange-summary">
        <span>词形变化（{{ exchangeEntries.length }}）</span>
        <AppIcon name="chevron-down" :size="14" class="disclosure-chevron" />
      </summary>
      <div class="exchange-row">
        <span v-for="[key, val] in exchangeEntries" :key="key" class="exchange-chip">
          <span class="exchange-key">{{ formatExchangeLabel(key) }}</span>
          <span class="exchange-val">{{ val }}</span>
        </span>
      </div>
    </details>

    <section v-if="word.examples?.length" class="examples-section" aria-label="双语例句">
      <h3 class="section-label">例句</h3>
      <ul class="example-list">
        <li
          v-for="(ex, idx) in word.examples"
          :key="idx"
          class="example-item"
        >
          <p class="example-en">{{ ex.en }}</p>
          <p class="example-zh">{{ ex.zh }}</p>
          <p class="attribution-line">
            {{ formatExampleAttribution(ex) }}
          </p>
        </li>
      </ul>
    </section>

    <slot />
  </article>
</template>

<script setup lang="ts">
import {computed, onUnmounted, ref} from 'vue';
import type {CefrSource, ExampleSentence, LexicalWord} from '../types';
import AppIcon from './AppIcon.vue';

const CEFR_SOURCE_TITLES: Record<CefrSource, string> = {
  cefrj: 'CEFR-J 词表',
  octanove: 'Octanove C1/C2 词表',
  curated: '人工标注',
  inferred: '等级根据词频、柯林斯星级和考试标签推断，非官方标注',
};

const EXCHANGE_LABELS: Record<string, string> = {
  p: '过去式',
  d: '过去分词',
  i: '现在分词',
  '3': '三单',
  r: '比较级',
  t: '最高级',
  s: '复数',
  '0': '词干',
};

const props = defineProps<{
  word: LexicalWord;
}>();

const speakingAccent = ref<'en-GB' | 'en-US' | null>(null);
let speakResetTimer: number | null = null;

const isInferredCefr = computed<boolean>(
  () => props.word.cefr_source === 'inferred',
);

const cefrTitle = computed<string | undefined>(() =>
  props.word.cefr_source ? CEFR_SOURCE_TITLES[props.word.cefr_source] : undefined,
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
  if (props.word.collins) {
    items.push(`Collins ${props.word.collins}/5`);
  }
  if (props.word.ngsl_tier) {
    items.push(props.word.ngsl_tier);
  }
  for (const tag of displayTags.value) {
    items.push(tag);
  }
  return items;
});

const exchangeEntries = computed<[string, string][]>(() => {
  if (!props.word.exchange) {
    return [];
  }
  return Object.entries(props.word.exchange).filter(
    ([, val]) => val.trim().length > 0,
  );
});

function formatExchangeLabel(code: string): string {
  return EXCHANGE_LABELS[code] ?? code;
}

function formatExampleAttribution(ex: ExampleSentence): string {
  const parts = [ex.source, ex.license];
  const attr = ex.attribution?.trim();
  if (attr) {
    parts.push(attr);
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
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return;
  }
  clearSpeakTimer();
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = lang;
  utterance.rate = 0.94;
  speakingAccent.value = lang;
  utterance.onend = () => {
    if (speakingAccent.value === lang) {
      speakingAccent.value = null;
    }
    clearSpeakTimer();
  };
  utterance.onerror = () => {
    if (speakingAccent.value === lang) {
      speakingAccent.value = null;
    }
    clearSpeakTimer();
  };
  window.speechSynthesis.speak(utterance);
  speakResetTimer = window.setTimeout(() => {
    if (speakingAccent.value === lang) {
      speakingAccent.value = null;
    }
    speakResetTimer = null;
  }, 2400);
}

onUnmounted(() => {
  clearSpeakTimer();
});
</script>
