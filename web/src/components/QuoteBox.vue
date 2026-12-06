<template>
  <figure class="editorial-quote">
    <div class="quote-body">
      <blockquote class="quote-en">“{{ normalizedEn }}”</blockquote>
      <p class="quote-zh">{{ quote.zh }}</p>
      <div class="quote-meta-row">
        <span class="quote-author">— {{ quote.author }}</span>
        <span class="quote-source" :title="fullAttribution">
          {{ quote.source }}
        </span>
      </div>
    </div>
  </figure>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import type {BilingualQuote} from '../types';

const props = defineProps<{
  quote: BilingualQuote;
}>();

const normalizedEn = computed<string>(() =>
  props.quote.en.trim().replace(/^["“”'‘’]+|["“”'‘’]+$/g, ''),
);

const fullAttribution = computed<string>(() => {
  const base = `${props.quote.source} (${props.quote.license})`;
  const attr = props.quote.attribution?.trim();
  return attr ? `${base} · ${attr}` : base;
});
</script>
