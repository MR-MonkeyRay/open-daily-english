<template>
  <span ref="wrapRef" class="help-tip-wrap" @focusout="onFocusOut">
    <button
      ref="triggerRef"
      type="button"
      class="help-tip-btn"
      :class="{'is-open': isOpen}"
      :aria-label="label"
      :aria-expanded="isOpen"
      :aria-controls="isOpen ? popoverId : undefined"
      :aria-describedby="isOpen ? popoverId : undefined"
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
const openTipClosers = new Set<() => void>();

/** Closes any open HelpTip popovers without moving focus (e.g. before opening a modal). */
export function closeAllHelpTips(): void {
  for (const closeTip of Array.from(openTipClosers)) {
    closeTip();
  }
}
</script>

<script setup lang="ts">
import {nextTick, onMounted, onUnmounted, ref} from 'vue';

const props = withDefaults(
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
  const wrap = wrapRef.value;
  const trigger = triggerRef.value;
  const panel = panelRef.value;
  if (!wrap || !trigger || !panel || typeof trigger.getBoundingClientRect !== 'function') {
    return;
  }
  panel.style.removeProperty('--help-shift-x');
  const wRect = wrap.getBoundingClientRect();
  const tRect = trigger.getBoundingClientRect();
  const pRect = panel.getBoundingClientRect();
  const panelW = panel.offsetWidth || pRect.width;
  if (panelW <= 0) {
    return;
  }
  const baseLeft = props.align === 'end' ? wRect.right - panelW : wRect.left;
  const baseRight = baseLeft + panelW;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 0;
  let shiftX = 0;
  if (vw > 0) {
    const pad = 12;
    let minLeft = pad;
    let maxRight = vw - pad;
    const card = wrap.closest('.word-card, .bookplate-frame');
    if (card && typeof card.getBoundingClientRect === 'function') {
      const cRect = card.getBoundingClientRect();
      if (cRect.width > 0) {
        minLeft = Math.max(minLeft, cRect.left + 10);
        maxRight = Math.min(maxRight, cRect.right - 10);
      }
    }
    if (baseRight > maxRight) {
      shiftX = Math.round(maxRight - baseRight);
    }
    if (baseLeft + shiftX < minLeft) {
      shiftX = Math.round(minLeft - baseLeft);
    }
    if (shiftX !== 0) {
      panel.style.setProperty('--help-shift-x', `${shiftX}px`);
    }
  }
  const finalLeft = baseLeft + shiftX;
  const ox = Math.max(8, Math.min(panelW - 8, tRect.left + tRect.width / 2 - finalLeft));
  panel.style.transformOrigin = `${Math.round(ox)}px top`;
}

function closeSilent(): void {
  close(false);
}

function close(restoreFocus = false): void {
  openTipClosers.delete(closeSilent);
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
    closeAllHelpTips();
    isOpen.value = true;
    openTipClosers.add(closeSilent);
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
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.repeat ||
    event.key !== 'Escape' ||
    !isOpen.value ||
    wrapRef.value?.closest('[inert]')
  ) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  close(true);
}

onMounted(() => {
  document.addEventListener('pointerdown', onOutsidePointerDown);
  document.addEventListener('keydown', onKeydown);
});

onUnmounted(() => {
  openTipClosers.delete(closeSilent);
  document.removeEventListener('pointerdown', onOutsidePointerDown);
  document.removeEventListener('keydown', onKeydown);
});
</script>
