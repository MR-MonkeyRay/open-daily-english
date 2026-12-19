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
          <span v-if="quote.source || fullAttribution" class="quote-source-group">
            <span class="quote-source" :title="fullAttribution">{{ quote.source }}</span>
            <HelpTip
              v-if="fullAttribution"
              :label="t('quote.provenanceAria')"
              :text="fullAttribution"
              align="end"
            />
          </span>
        </div>
        <div class="quote-actions">
          <button
            type="button"
            class="btn btn-ghost btn-sm quote-speak-btn"
            :class="{'is-speaking': speakingAccent !== null}"
            :aria-label="t('quote.listenAria')"
            @click="speakQuote(normalizedEn, 'en-US')"
          >
            <span class="wave-bars" aria-hidden="true"><i /><i /><i /><i /></span>
            <span>{{ t('quote.listen') }}</span>
          </button>
          <slot name="actions" />
        </div>
      </figcaption>
    </figure>
  </div>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import {useI18n} from '../composables/i18n';
import {useSpeech} from '../composables/speech';
import type {BilingualQuote} from '../types';
import HelpTip from './HelpTip.vue';

const props = defineProps<{
  quote: BilingualQuote;
}>();

const {t} = useI18n();
const {speakingAccent, speak: speakQuote} = useSpeech();

const OUTER_QUOTE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['"', '"'],
  ["'", "'"],
  ['\u201c', '\u201d'],
  ['\u2018', '\u2019'],
];

/**
 * Strips matching outer quotation marks only when they wrap the entire quote
 * without closing mid-sentence, preserving leading/trailing quoted sub-phrases.
 */
function stripWrappingQuotes(raw: string): string {
  let text = raw.trim();
  while (text.length >= 2) {
    const pair = OUTER_QUOTE_PAIRS.find(
      ([open, close]) => text.startsWith(open) && text.endsWith(close),
    );
    if (!pair) {
      break;
    }
    const [open, close] = pair;
    const inner = text.slice(open.length, text.length - close.length);
    if (open === close) {
      if (open === '"' && inner.includes('"')) {
        break;
      }
      if (open === "'" && /(^|[^A-Za-z])'|'([^A-Za-z]|$)/.test(inner)) {
        break;
      }
    } else {
      let depth = 1;
      let closedEarly = false;
      for (let i = 0; i < inner.length; i += 1) {
        const ch = inner[i]!;
        // Ignore intraword typographic apostrophes (e.g. ‘Don’t give up.’)
        if (
          ch === '\u2019' &&
          i > 0 &&
          i + 1 < inner.length &&
          /[A-Za-z]/.test(inner[i - 1]!) &&
          /[A-Za-z]/.test(inner[i + 1]!)
        ) {
          continue;
        }
        if (ch === open) {
          depth += 1;
        } else if (ch === close) {
          depth -= 1;
          if (depth === 0) {
            closedEarly = true;
            break;
          }
        }
      }
      if (closedEarly || depth !== 1) {
        break;
      }
    }
    text = inner.trim();
  }
  return text;
}

const normalizedEn = computed<string>(() => stripWrappingQuotes(props.quote.en));

const fullAttribution = computed<string>(() => {
  const attribution = props.quote.attribution?.trim();
  if (attribution) {
    return attribution;
  }
  const parts = [props.quote.source, props.quote.license].filter(Boolean);
  return parts.join(' · ');
});
</script>
