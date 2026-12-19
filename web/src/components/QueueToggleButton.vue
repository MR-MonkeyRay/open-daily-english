<template>
  <button
    type="button"
    class="btn btn-secondary btn-sm btn-queue-morph"
    :class="{'is-queued': isQueued, 'is-unsaved': isQueued && isUnsavedMode}"
    :aria-pressed="isQueued"
    :aria-label="buttonAria"
    :title="buttonTitle"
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
import {
  getWrongBookEntry,
  isWrongBookEntryActive,
  useQuizStorage,
} from '../composables/quiz_storage';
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
  const headword = props.word.word?.trim();
  if (!headword) {
    return false;
  }
  const entry = getWrongBookEntry(storage.wrongBook.value, headword);
  return Boolean(entry && isWrongBookEntryActive(entry));
});

const isUnsavedMode = computed<boolean>(() => storage.storageMode.value !== 'persistent');

const idleLabel = computed<string>(() =>
  i18n.locale.value === 'en' ? 'Practice' : '待练',
);

const activeLabel = computed<string>(() => {
  if (isUnsavedMode.value) {
    return i18n.locale.value === 'en' ? 'Unsaved' : '未保存';
  }
  return i18n.locale.value === 'en' ? 'Queued' : '已待练';
});

const buttonTitle = computed<string | undefined>(() => {
  if (!isUnsavedMode.value) {
    return undefined;
  }
  if (storage.storageMode.value === 'readonly') {
    return i18n.locale.value === 'en'
      ? 'Quiz data from a newer version was detected. Practice changes are kept in memory only and will be lost on reload.'
      : '检测到更新版本的测验数据，待练更改仅暂存于内存，刷新页面后会丢失。';
  }
  return i18n.locale.value === 'en'
    ? 'Local storage is unavailable. Practice changes are kept in memory only and will be lost on reload.'
    : '本地存储不可用，待练更改仅暂存于内存，刷新页面后会丢失。';
});

const buttonAria = computed<string>(() => {
  const w = props.word.word;
  if (i18n.locale.value === 'en') {
    const base = isQueued.value
      ? `Remove ${w} from practice queue`
      : `Add ${w} to practice queue`;
    return isUnsavedMode.value ? `${base} (not saved locally; lost on reload)` : base;
  }
  const base = isQueued.value ? `将 ${w} 移出待练本` : `将 ${w} 加入待练本`;
  return isUnsavedMode.value ? `${base}（仅暂存于内存，刷新后会丢失）` : base;
});

function toggleQueue(): void {
  const headword = props.word.word?.trim();
  if (!headword) {
    return;
  }
  if (isQueued.value) {
    storage.removeFromPractice(headword);
    return;
  }
  const rawCefr = props.word.cefr?.toUpperCase();
  const cefr: QuizCefrLevel | undefined =
    rawCefr && isQuizCefrLevel(rawCefr) ? rawCefr : undefined;
  storage.addToPractice({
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
