<template>
  <button
    type="button"
    class="btn btn-secondary btn-sm btn-queue-morph"
    :class="{'is-queued': isQueued}"
    :aria-pressed="isQueued"
    :aria-label="buttonAria"
    @click.stop="toggleQueue"
  >
    <span class="grid-width-sizer" :data-sizer="activeLabel" aria-hidden="true" />
    <span v-if="!isQueued" class="q-layer q-layer-idle">
      <svg
        class="q-plus-svg"
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.2"
        stroke-linecap="round"
        aria-hidden="true"
      >
        <path d="M12 5v14M5 12h14" />
      </svg>
      <span>{{ idleLabel }}</span>
    </span>
    <span v-else class="q-layer q-layer-active">
      <svg
        class="q-check-svg"
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.4"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path class="q-check-path" pathLength="1" d="M20 6 9 17l-5-5" />
      </svg>
      <span>{{ activeLabel }}</span>
    </span>
  </button>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import {useI18n} from '../composables/i18n';
import {useQuizStorage} from '../composables/quiz_storage';
import {isQuizCefrLevel} from '../composables/quiz_validation';
import type {QuizCefrLevel, QuizWordDiff} from '../quiz_types';
import type {LexicalWord} from '../types';

const props = withDefaults(
  defineProps<{
    word: LexicalWord;
    datasetVersion?: number | null;
  }>(),
  {
    datasetVersion: null,
  },
);

const i18n = useI18n();
const storage = useQuizStorage();

function resolveWordDiff(word: LexicalWord): QuizWordDiff {
  const cefr = word.cefr?.toUpperCase();
  if (cefr === 'A1') return 1;
  if (cefr === 'A2') return 2;
  if (cefr === 'B1') return 3;
  if (cefr === 'B2') return 4;
  if (cefr === 'C1' || cefr === 'C2') return 5;
  const collins = word.collins ?? 0;
  if (collins >= 4) return 2;
  if (collins === 3) return 3;
  return 4;
}

const isQueued = computed<boolean>(() => {
  const headword = props.word.word;
  if (!headword) {
    return false;
  }
  const entry = storage.wrongBook.value.entries[headword];
  return Boolean(entry && entry.status === 'active');
});

const idleLabel = computed<string>(() =>
  i18n.locale.value === 'en' ? 'Practice' : '待练',
);

const activeLabel = computed<string>(() =>
  i18n.locale.value === 'en' ? 'Queued' : '已待练',
);

const buttonAria = computed<string>(() => {
  const w = props.word.word;
  if (i18n.locale.value === 'en') {
    return isQueued.value
      ? `Remove ${w} from practice queue`
      : `Add ${w} to practice queue`;
  }
  return isQueued.value ? `将 ${w} 移出待练本` : `将 ${w} 加入待练本`;
});

function toggleQueue(): void {
  const headword = props.word.word?.trim();
  if (!headword) {
    return;
  }
  const existing = storage.wrongBook.value.entries[headword];
  if (existing && existing.status === 'active') {
    storage.deleteWrongWord(headword);
    return;
  }
  if (existing && existing.status === 'mastered') {
    storage.restoreActive(headword);
    return;
  }
  const rawCefr = props.word.cefr?.toUpperCase();
  const cefr: QuizCefrLevel | undefined =
    rawCefr && isQuizCefrLevel(rawCefr) ? rawCefr : undefined;
  storage.recordWrong({
    word: headword,
    id: props.word.id > 0 ? props.word.id : 1,
    datasetVersion:
      props.datasetVersion && props.datasetVersion > 0 ? props.datasetVersion : 1,
    diff: resolveWordDiff(props.word),
    ...(cefr ? {cefr} : {}),
    ...(props.word.ipa ? {ipa: props.word.ipa} : {}),
    senses: props.word.senses ?? [],
  });
}
</script>
