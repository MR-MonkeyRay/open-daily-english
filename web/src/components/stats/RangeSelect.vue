<template>
  <div
    class="stats-range-bar"
    role="group"
    :aria-label="t('stats.rangeAria')"
    @keydown.esc="onEscape"
  >
    <div class="stats-range-presets">
      <button
        v-for="preset in QUICK_PRESETS"
        :key="preset"
        type="button"
        class="stats-range-pill"
        :class="{'is-active': modelValue === preset}"
        :data-range="preset"
        :aria-pressed="modelValue === preset"
        :disabled="disabled"
        :title="t(STATS_RANGE_LABEL_KEYS[preset])"
        @keydown="guardBusyKeydown($event)"
        @click="selectRange(preset)"
      >
        {{ t(QUICK_LABEL_KEYS[preset]) }}
      </button>
    </div>

    <span class="stats-range-sep" aria-hidden="true" />

    <div
      ref="moreWrapRef"
      class="stats-range-more"
      :class="{'is-active': isCustomRange, 'is-open': menuOpen, 'is-disabled': disabled}"
      @focusout="onMenuFocusOut"
    >
      <button
        :id="id"
        ref="triggerRef"
        type="button"
        class="stats-range-more-btn"
        :disabled="disabled"
        aria-haspopup="dialog"
        :aria-expanded="menuOpen"
        :aria-controls="menuOpen ? popoverId : undefined"
        :aria-label="t('stats.rangeAria')"
        @click="toggleMenu"
      >
        <span class="stats-range-more-text">
          {{ isCustomRange ? t(STATS_RANGE_LABEL_KEYS[modelValue]) : t('stats.rangeMore') }}
        </span>
        <AppIcon
          name="chevron-down"
          :size="13"
          class="stats-range-more-caret"
          :class="{'is-open': menuOpen}"
        />
      </button>

      <!-- Range picker -->
      <Transition name="range-popover">
        <div
          v-if="menuOpen"
          :id="popoverId"
          ref="popoverRef"
          class="stats-range-popover"
          role="dialog"
          tabindex="-1"
          :aria-label="t('stats.rangeAria')"
          @mousedown="onPopoverMouseDown"
        >
          <div class="stats-range-popover-group">
            <span class="stats-range-popover-heading">
              {{ t('stats.rangeGroup.rolling') }}
            </span>
            <div class="stats-range-popover-grid">
              <button
                v-for="range in STATS_RANGE_GROUPS.rolling"
                :key="`pop-${range}`"
                type="button"
                class="stats-range-option"
                :class="{'is-selected': modelValue === range}"
                :data-range="range"
                :aria-pressed="modelValue === range"
                @keydown="guardBusyKeydown($event)"
                @click="selectRangeFromMenu(range)"
              >
                <span>{{ t(STATS_RANGE_LABEL_KEYS[range]) }}</span>
                <Check v-if="modelValue === range" class="app-icon stats-range-check" :size="13" :stroke-width="1.85" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div class="stats-range-popover-divider" aria-hidden="true" />

          <div class="stats-range-popover-group">
            <span class="stats-range-popover-heading">
              {{ t('stats.rangeGroup.calendar') }}
            </span>
            <div class="stats-range-popover-grid">
              <button
                v-for="range in STATS_RANGE_GROUPS.calendar"
                :key="`pop-${range}`"
                type="button"
                class="stats-range-option"
                :class="{'is-selected': modelValue === range}"
                :data-range="range"
                :aria-pressed="modelValue === range"
                @keydown="guardBusyKeydown($event)"
                @click="selectRangeFromMenu(range)"
              >
                <span>{{ t(STATS_RANGE_LABEL_KEYS[range]) }}</span>
                <Check v-if="modelValue === range" class="app-icon stats-range-check" :size="13" :stroke-width="1.85" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </div>
  </div>
</template>

<script setup lang="ts">
import {Check} from '@lucide/vue';
import {onClickOutside} from '@vueuse/core';
import {computed, nextTick, ref, watch} from 'vue';
import {guardBusyKeydown} from '../../composables/focus_restore';
import {useI18n, type MessageKey} from '../../composables/i18n';
import {STATS_RANGE_LABEL_KEYS} from '../../composables/stats';
import {
  DEFAULT_STATS_RANGE,
  STATS_RANGE_GROUPS,
  type StatsRange,
} from '../../types';
import AppIcon from '../AppIcon.vue';

const QUICK_PRESETS = ['today', '24h', '7d', '30d'] as const;
type QuickPreset = (typeof QUICK_PRESETS)[number];
const QUICK_PRESET_SET: ReadonlySet<string> = new Set<string>(QUICK_PRESETS);

const QUICK_LABEL_KEYS: Record<QuickPreset, MessageKey> = {
  today: 'stats.rangeQuick.today',
  '24h': 'stats.rangeQuick.24h',
  '7d': 'stats.rangeQuick.7d',
  '30d': 'stats.rangeQuick.30d',
};

const props = withDefaults(
  defineProps<{
    /** Active statistics window (`v-model`), defaulting to `'7d'`. */
    modelValue?: StatsRange;
    disabled?: boolean;
    id?: string;
  }>(),
  {
    modelValue: DEFAULT_STATS_RANGE,
    disabled: false,
    id: 'stats-range-select',
  },
);

const emit = defineEmits<{
  'update:modelValue': [value: StatsRange];
}>();

const {t} = useI18n();
const moreWrapRef = ref<HTMLElement | null>(null);
const triggerRef = ref<HTMLButtonElement | null>(null);
const popoverRef = ref<HTMLElement | null>(null);
const menuOpen = ref<boolean>(false);

const popoverId = computed<string>(() => `${props.id}-popover`);

onClickOutside(moreWrapRef, () => {
  closeMenu();
});

watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) {
      closeMenu();
    }
  },
);

const isCustomRange = computed<boolean>(
  () => !QUICK_PRESET_SET.has(props.modelValue),
);

function openMenu(): void {
  if (props.disabled) {
    return;
  }
  menuOpen.value = true;
  void nextTick(() => {
    if (!menuOpen.value) {
      return;
    }
    const root = popoverRef.value;
    const target =
      root?.querySelector<HTMLElement>('.stats-range-option.is-selected') ??
      root?.querySelector<HTMLElement>('button');
    target?.focus();
  });
}

function closeMenu(options: {restoreFocus?: boolean} = {}): void {
  if (!menuOpen.value) {
    return;
  }
  menuOpen.value = false;
  if (options.restoreFocus) {
    void nextTick(() => triggerRef.value?.focus());
  }
}

function toggleMenu(): void {
  if (props.disabled) {
    return;
  }
  if (menuOpen.value) {
    closeMenu();
  } else {
    openMenu();
  }
}

function onEscape(event: KeyboardEvent): void {
  if (!menuOpen.value) {
    return;
  }
  event.stopPropagation();
  closeMenu({restoreFocus: true});
}

function onPopoverMouseDown(event: MouseEvent): void {
  // Keep focus inside the menu when clicking its heading, divider, or padding
  // so focusout does not dismiss it while keyboard Tab and outside clicks still do.
  if (!(event.target instanceof Element && event.target.closest('button'))) {
    event.preventDefault();
  }
}

function onMenuFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget as Node | null;
  if (next && moreWrapRef.value?.contains(next)) {
    return;
  }
  closeMenu();
}

function selectRange(next: StatsRange): void {
  closeMenu();
  if (props.disabled || next === props.modelValue) {
    return;
  }
  emit('update:modelValue', next);
}

function selectRangeFromMenu(next: StatsRange): void {
  closeMenu({restoreFocus: true});
  if (props.disabled || next === props.modelValue) {
    return;
  }
  emit('update:modelValue', next);
}
</script>
