<template>
  <figure class="editorial-quote">
    <blockquote class="quote-en">“{{ quote.en }}”</blockquote>
    <p class="quote-zh">{{ quote.zh }}</p>
    <figcaption class="quote-meta-row">
      <span class="quote-author">— {{ quote.author }}</span>
      <span class="quote-source" :title="fullAttribution">
        {{ compactAttribution }}
      </span>
    </figcaption>
  </figure>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import type {BilingualQuote} from '../types';

const props = defineProps<{
  quote: BilingualQuote;
}>();

const compactAttribution = computed<string>(
  () => `${props.quote.source} · ${props.quote.license}`,
);

const fullAttribution = computed<string>(() => {
  const base = `${props.quote.source} (${props.quote.license})`;
  const attr = props.quote.attribution?.trim();
  return attr ? `${base} · ${attr}` : base;
});
</script>
