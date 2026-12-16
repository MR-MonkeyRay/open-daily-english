<template>
  <button
    type="button"
    class="copy-morph-btn"
    :class="{
      'is-copied': status === 'copied',
      'is-failed': status === 'failed',
    }"
    @click="emit('copy')"
  >
    <span class="grid-width-sizer" :data-sizer="sizerLabel" aria-hidden="true" />
    <span v-if="status === 'copied'" class="cm-layer cm-layer-ok">
      <svg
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
        <path class="cm-check-path" pathLength="1" d="M20 6 9 17l-5-5" />
      </svg>
      <span>{{ copiedText }}</span>
    </span>
    <span v-else-if="status === 'failed'" class="cm-layer cm-layer-err">
      <AppIcon name="alert" :size="13" />
      <span>{{ failedText }}</span>
    </span>
    <span v-else class="cm-layer cm-layer-idle">
      <AppIcon name="copy" :size="13" />
      <span>{{ idleText }}</span>
    </span>
  </button>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import AppIcon from './AppIcon.vue';

const props = defineProps<{
  status: 'idle' | 'copied' | 'failed';
  idleText: string;
  copiedText: string;
  failedText: string;
}>();

const emit = defineEmits<{
  copy: [];
}>();

const sizerLabel = computed<string>(() => {
  const candidates = [props.idleText, props.copiedText, props.failedText];
  return candidates.reduce((a, b) => (b.length >= a.length ? b : a), '');
});
</script>
