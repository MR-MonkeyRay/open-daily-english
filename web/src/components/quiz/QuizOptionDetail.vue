<template>
  <div :id="id" class="quiz-option-detail">
    <div class="quiz-option-detail-head">
      <div class="quiz-option-detail-word-group">
        <span class="quiz-option-detail-word">{{ option.word }}</span>
        <span
          v-if="option.cefr"
          class="meta-badge"
          :class="isInferredCefr ? 'meta-badge-cefr-inferred' : 'meta-badge-cefr'"
          :data-cefr="option.cefr"
        >
          {{ option.cefr }}
        </span>
      </div>
      <a
        :href="entryHref"
        class="quiz-option-entry-link"
        @click="onEntryClick"
      >
        <span>{{ t('quiz.option.viewFullEntry') }}</span>
        <AppIcon name="arrow-right" :size="13" />
      </a>
    </div>

    <div v-if="option.ipa?.us || option.ipa?.uk" class="ipa-row quiz-ipa-row">
      <span v-if="option.ipa?.us" class="quiz-ipa-pill">
        <span class="ipa-region">US</span>
        <span class="ipa-phonetic">{{ option.ipa.us }}</span>
      </span>
      <span v-if="option.ipa?.uk" class="quiz-ipa-pill">
        <span class="ipa-region">UK</span>
        <span class="ipa-phonetic">{{ option.ipa.uk }}</span>
      </span>
    </div>

    <ol class="sense-list quiz-option-senses">
      <li
        v-for="(sense, idx) in option.senses"
        :key="idx"
        class="sense-item quiz-option-sense-item"
        :class="{'is-tested-sense': idx === option.label_sense_index}"
      >
        <span class="sense-index tabular-nums" aria-hidden="true">
          {{ String(idx + 1).padStart(2, '0') }}
        </span>
        <span class="sense-pos">{{ sense.pos }}</span>
        <div class="sense-body">
          <span
            v-if="idx === option.label_sense_index"
            class="quiz-tested-sense-tag"
          >
            {{ t('quiz.option.testedSense') }}
          </span>
          <p v-if="sense.zh" class="sense-zh">{{ sense.zh }}</p>
          <p v-if="sense.en" class="sense-en">{{ sense.en }}</p>
        </div>
      </li>
    </ol>
  </div>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import {buildExploreWordHref, isPlainPrimaryClick} from '../../composables/explore_link';
import {useI18n} from '../../composables/i18n';
import type {QuizOption} from '../../quiz_types';
import AppIcon from '../AppIcon.vue';

const props = defineProps<{
  id: string;
  option: QuizOption;
}>();

const emit = defineEmits<{
  'open-word': [word: string];
}>();

const {t} = useI18n();

const entryHref = computed<string>(() => buildExploreWordHref(props.option.word));
const isInferredCefr = computed<boolean>(() => props.option.cefr_source === 'inferred');

function onEntryClick(event: MouseEvent): void {
  if (!isPlainPrimaryClick(event)) {
    return;
  }
  event.preventDefault();
  emit('open-word', props.option.word);
}
</script>
