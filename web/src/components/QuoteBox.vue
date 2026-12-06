<template>
  <div class="quote-box">
    <p class="quote-en">“{{ quote.en }}”</p>
    <p class="quote-zh">{{ quote.zh }}</p>
    <div class="quote-meta-row">
      <span>— {{ quote.author }} · {{ quote.category }}</span>
      <span>{{ formatQuoteAttribution(quote) }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import type {BilingualQuote} from '../types';

defineProps<{
  quote: BilingualQuote;
}>();

function formatQuoteAttribution(quote: BilingualQuote): string {
  const base = `${quote.source} (${quote.license})`;
  const attr = quote.attribution?.trim();
  return attr ? `${base} · ${attr}` : base;
}
</script>
