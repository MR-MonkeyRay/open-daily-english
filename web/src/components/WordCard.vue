<template>
  <article class="word-card">
    <div class="word-headline-row">
      <h3 class="headword">{{ word.word }}</h3>
      <div class="badge-row">
        <span v-if="word.cefr" class="meta-badge meta-badge-cefr">
          CEFR {{ word.cefr }}
        </span>
        <span v-if="word.oxford_3000" class="meta-badge meta-badge-oxford">
          Oxford 3000
        </span>
        <span v-if="word.collins" class="meta-badge">
          Collins {{ word.collins }}★
        </span>
        <span v-if="word.ngsl_tier" class="meta-badge">
          {{ word.ngsl_tier }}
        </span>
        <span v-for="tag in displayTags" :key="tag" class="meta-badge">
          {{ tag }}
        </span>
      </div>
    </div>

    <div v-if="word.ipa?.uk || word.ipa?.us" class="ipa-row">
      <button
        v-if="word.ipa?.uk"
        type="button"
        class="ipa-btn"
        @click="speakWord(word.word, 'en-GB')"
      >
        <span>UK {{ word.ipa.uk }}</span>
        <span aria-hidden="true">🔊</span>
      </button>
      <button
        v-if="word.ipa?.us"
        type="button"
        class="ipa-btn"
        @click="speakWord(word.word, 'en-US')"
      >
        <span>US {{ word.ipa.us }}</span>
        <span aria-hidden="true">🔊</span>
      </button>
    </div>

    <ul v-if="word.senses?.length" class="sense-list">
      <li v-for="(sense, idx) in word.senses" :key="idx" class="sense-item">
        <span class="sense-pos">{{ sense.pos }}</span>
        <span v-if="sense.zh" class="sense-zh">{{ sense.zh }}</span>
        <span v-if="sense.en" class="sense-en">{{ sense.en }}</span>
      </li>
    </ul>

    <div v-if="exchangeEntries.length > 0" class="exchange-row">
      <span>词形变化:</span>
      <span v-for="[key, val] in exchangeEntries" :key="key">
        {{ formatExchangeLabel(key) }}: {{ val }}
      </span>
    </div>

    <template v-if="word.examples?.length">
      <p class="section-subhead">双语例句 · Attributed Examples</p>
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
    </template>

    <slot />
  </article>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import type {ExampleSentence, LexicalWord} from '../types';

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

const displayTags = computed<string[]>(() => {
  const tags = props.word.tags ?? [];
  const ngslLower = props.word.ngsl_tier?.toLowerCase();
  if (!ngslLower) {
    return tags;
  }
  return tags.filter((tag) => tag.toLowerCase() !== ngslLower);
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
  const base = `来源: ${ex.source} · ${ex.license}`;
  const attr = ex.attribution?.trim();
  return attr ? `${base} (${attr})` : base;
}

function speakWord(text: string, lang: 'en-GB' | 'en-US'): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return;
  }
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = lang;
  utterance.rate = 0.94;
  window.speechSynthesis.speak(utterance);
}
</script>
