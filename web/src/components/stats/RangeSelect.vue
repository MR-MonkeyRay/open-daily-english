<template>
  <label class="stats-range-select" :for="id">
    <span class="stats-range-label">{{ t('stats.rangeLabel') }}</span>
    <select
      :id="id"
      class="control-select stats-range-control"
      :value="modelValue"
      :disabled="disabled"
      :aria-label="t('stats.rangeAria')"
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
  </label>
</template>

<script setup lang="ts">
import {useI18n, type MessageKey} from '../../composables/i18n';
import {isStatsRange} from '../../composables/stats';
import {
  DEFAULT_STATS_RANGE,
  STATS_RANGE_GROUPS,
  type StatsRange,
} from '../../types';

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

withDefaults(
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

function onChange(event: Event): void {
  const next = (event.target as HTMLSelectElement | null)?.value;
  if (isStatsRange(next)) {
    emit('update:modelValue', next);
  }
}
</script>
