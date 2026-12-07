<template>
  <div
    ref="rootRef"
    class="stats-range-bar"
    role="group"
    :aria-label="t('stats.rangeAria')"
    @keydown.esc="closeMenu"
  >
    <div class="stats-range-presets">
      <button
        v-for="preset in QUICK_PRESETS"
        :key="preset"
        type="button"
        class="stats-range-pill"
        :class="{'is-active': modelValue === preset}"
        :aria-pressed="modelValue === preset"
        :disabled="disabled"
        :title="t(RANGE_LABEL_KEYS[preset])"
        @click="selectRange(preset)"
      >
        {{ t(QUICK_LABEL_KEYS[preset]) }}
      </button>
    </div>

    <span class="stats-range-sep" aria-hidden="true" />

    <div
      class="stats-range-more"
      :class="{'is-active': isCustomRange, 'is-open': menuOpen, 'is-disabled': disabled}"
    >
      <button
        type="button"
        class="stats-range-more-btn"
        :disabled="disabled"
        aria-haspopup="dialog"
        :aria-expanded="menuOpen"
        :aria-label="t('stats.rangeAria')"
        @click="toggleMenu"
      >
        <span class="stats-range-more-text">
          {{ isCustomRange ? t(RANGE_LABEL_KEYS[modelValue]) : t('stats.rangeMore') }}
        </span>
        <AppIcon
          name="chevron-down"
          :size="13"
          class="stats-range-more-caret"
          :class="{'is-open': menuOpen}"
        />
      </button>

      <!-- Programmatic / assistive native select kept synchronized in background -->
      <select
        :id="id"
        class="sr-only control-select stats-range-control"
        tabindex="-1"
        :aria-label="t('stats.rangeAria')"
        :value="modelValue"
        :disabled="disabled"
        @change="onChange"
      >
        <optgroup :label="t('stats.rangeGroup.rolling')">
          <option
            v-for="range in STATS_RANGE_GROUPS.rolling"
            :key="range"
            :value="range"
          >
            {{ t(RANGE_LABEL_KEYS[range]) }}
          </option>
        </optgroup>
        <optgroup :label="t('stats.rangeGroup.calendar')">
          <option
            v-for="range in STATS_RANGE_GROUPS.calendar"
            :key="range"
            :value="range"
          >
            {{ t(RANGE_LABEL_KEYS[range]) }}
          </option>
        </optgroup>
      </select>

      <!-- Custom Theme-Unified Floating Popover Menu -->
      <Transition name="range-popover">
        <div
          v-if="menuOpen"
          class="stats-range-popover"
          role="dialog"
          :aria-label="t('stats.rangeAria')"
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
                :aria-pressed="modelValue === range"
                @click="selectRange(range)"
              >
                <span>{{ t(RANGE_LABEL_KEYS[range]) }}</span>
                <AppIcon v-if="modelValue === range" name="check" :size="13" class="stats-range-check" />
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
                :aria-pressed="modelValue === range"
                @click="selectRange(range)"
              >
                <span>{{ t(RANGE_LABEL_KEYS[range]) }}</span>
                <AppIcon v-if="modelValue === range" name="check" :size="13" class="stats-range-check" />
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </div>
  </div>
</template>

<script setup lang="ts">
import {onClickOutside} from '@vueuse/core';
import {computed, ref} from 'vue';
import {useI18n, type MessageKey} from '../../composables/i18n';
import {isStatsRange} from '../../composables/stats';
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

const RANGE_LABEL_KEYS: Record<StatsRange, MessageKey> = {
  '24h': 'stats.range.24h',
  '3d': 'stats.range.3d',
  '7d': 'stats.range.7d',
  '14d': 'stats.range.14d',
  '30d': 'stats.range.30d',
  '90d': 'stats.range.90d',
  '180d': 'stats.range.180d',
  '1y': 'stats.range.1y',
  today: 'stats.range.today',
  week: 'stats.range.week',
  month: 'stats.range.month',
  year: 'stats.range.year',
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
const rootRef = ref<HTMLElement | null>(null);
const menuOpen = ref<boolean>(false);

onClickOutside(rootRef, () => {
  menuOpen.value = false;
});

const isCustomRange = computed<boolean>(
  () => !QUICK_PRESET_SET.has(props.modelValue),
);

function toggleMenu(): void {
  if (props.disabled) {
    return;
  }
  menuOpen.value = !menuOpen.value;
}

function closeMenu(): void {
  menuOpen.value = false;
}

function selectRange(next: StatsRange): void {
  menuOpen.value = false;
  if (props.disabled || next === props.modelValue) {
    return;
  }
  emit('update:modelValue', next);
}

function onChange(event: Event): void {
  menuOpen.value = false;
  const next = (event.target as HTMLSelectElement | null)?.value;
  if (isStatsRange(next)) {
    emit('update:modelValue', next);
  }
}
</script>
