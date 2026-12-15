<template>
  <div class="editorial-quote bookplate">
    <figure class="bookplate-frame">
      <!-- The decorative glyph is the only opening mark; the quote text carries none. -->
      <span class="bookplate-glyph" aria-hidden="true">“</span>
      <div class="quote-body">
        <blockquote class="quote-en">{{ normalizedEn }}</blockquote>
        <p class="quote-zh" lang="zh-CN">{{ quote.zh }}</p>
      </div>
      <figcaption class="quote-colophon">
        <div class="quote-meta-row">
          <span class="quote-author">— {{ quote.author }}</span>
          <span class="quote-source" :title="fullAttribution">{{ quote.source }}</span>
        </div>
        <div v-if="$slots.actions" class="quote-actions">
          <slot name="actions" />
        </div>
      </figcaption>
    </figure>
  </div>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import type {BilingualQuote} from '../types';

const props = defineProps<{
  quote: BilingualQuote;
}>();

/** Strips any leading/trailing quotation marks to avoid duplicating the displayed quote marks. */
const normalizedEn = computed<string>(() =>
  props.quote.en.trim().replace(/^[“”"']+|[“”"']+$/g, ''),
);

const fullAttribution = computed<string>(() => {
  const attribution = props.quote.attribution?.trim();
  if (attribution) {
    return attribution;
  }
  const parts = [props.quote.source, props.quote.license].filter(Boolean);
  return parts.join(' · ');
});
</script>
