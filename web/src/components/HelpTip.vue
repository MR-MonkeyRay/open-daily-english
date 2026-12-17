<template>
  <span ref="wrapRef" class="help-tip-wrap" @focusout="onFocusOut">
    <button
      ref="triggerRef"
      type="button"
      class="help-tip-btn"
      :class="{'is-open': isOpen}"
      :aria-label="label"
      :aria-expanded="isOpen"
      :aria-controls="popoverId"
      @click.stop="toggle"
    >
      <span aria-hidden="true">?</span>
    </button>
    <Transition name="help-pop">
      <div
        v-if="isOpen"
        :id="popoverId"
        ref="panelRef"
        class="help-tip-popover"
        :class="`is-align-${align}`"
        role="tooltip"
      >
        <p v-if="heading" class="help-tip-heading">{{ heading }}</p>
        <p class="help-tip-body">
          <slot>{{ text }}</slot>
        </p>
      </div>
    </Transition>
  </span>
</template>

<script lang="ts">
let nextHelpTipSeq = 0;
</script>

<script setup lang="ts">
import {nextTick, onMounted, onUnmounted, ref} from 'vue';

withDefaults(
  defineProps<{
    label: string;
    heading?: string;
    text?: string;
    align?: 'start' | 'end';
  }>(),
  {
    heading: '',
    text: '',
    align: 'start',
  },
);

nextHelpTipSeq += 1;
const popoverId = `ode-help-tip-${nextHelpTipSeq}`;

const isOpen = ref<boolean>(false);
const wrapRef = ref<HTMLElement | null>(null);
const triggerRef = ref<HTMLButtonElement | null>(null);
const panelRef = ref<HTMLElement | null>(null);

function syncDynamicOrigin(): void {
  const trigger = triggerRef.value;
  const panel = panelRef.value;
  if (!trigger || !panel || typeof trigger.getBoundingClientRect !== 'function') {
    return;
  }
  const tRect = trigger.getBoundingClientRect();
  const pRect = panel.getBoundingClientRect();
  if (pRect.width > 0) {
    const ox = Math.max(8, Math.min(pRect.width - 8, tRect.left + tRect.width / 2 - pRect.left));
    panel.style.transformOrigin = `${Math.round(ox)}px top`;
  }
}

function close(restoreFocus = false): void {
  if (!isOpen.value) {
    return;
  }
  isOpen.value = false;
  if (restoreFocus) {
    void nextTick(() => triggerRef.value?.focus());
  }
}

function toggle(): void {
  if (isOpen.value) {
    close();
  } else {
    isOpen.value = true;
    void nextTick(syncDynamicOrigin);
  }
}

function onFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget as Node | null;
  if (next && wrapRef.value && !wrapRef.value.contains(next)) {
    close();
  }
}

function onOutsidePointerDown(event: PointerEvent): void {
  const target = event.target as Node | null;
  if (isOpen.value && wrapRef.value && target && !wrapRef.value.contains(target)) {
    close();
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && isOpen.value) {
    event.stopPropagation();
    close(true);
  }
}

onMounted(() => {
  document.addEventListener('pointerdown', onOutsidePointerDown);
  window.addEventListener('keydown', onKeydown);
});

onUnmounted(() => {
  document.removeEventListener('pointerdown', onOutsidePointerDown);
  window.removeEventListener('keydown', onKeydown);
});
</script>
