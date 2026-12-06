<template>
  <figure class="editorial-quote bookplate">
    <div class="bookplate-frame">
      <span class="bookplate-glyph" aria-hidden="true">“</span>
      <div class="quote-body">
        <blockquote class="quote-en">“{{ normalizedEn }}”</blockquote>
        <p class="quote-zh">{{ quote.zh }}</p>
      </div>
      <div class="quote-colophon">
        <div class="quote-meta-row">
          <span class="quote-author">— {{ quote.author }}</span>
          <span class="quote-source" :title="fullAttribution">{{ quote.source }}</span>
        </div>
        <div v-if="$slots.actions" class="quote-actions">
          <slot name="actions" />
        </div>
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

/** Strips any leading/trailing quotation marks so the editorial quotes never double up. */
const normalizedEn = computed<string>(() =>
  props.quote.en.trim().replace(/^[“”"']+|[“”"']+$/g, ''),
);

const fullAttribution = computed<string>(() => {
  const parts = [props.quote.source, props.quote.license].filter(Boolean);
  return parts.join(' · ');
});
</script>
