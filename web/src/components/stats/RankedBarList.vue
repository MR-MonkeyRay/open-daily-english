<template>
  <p v-if="items.length === 0 && emptyText" class="stats-empty-note" role="status">
    {{ emptyText }}
  </p>
  <div v-else class="ranked-ledger">
    <ol class="ranked-list" :aria-label="ariaLabel">
      <li v-for="(item, idx) in visibleItems" :key="item.name" class="ranked-item">
        <component
          :is="interactive ? 'button' : 'div'"
          :type="interactive ? 'button' : undefined"
          class="ranked-row"
          :class="[`is-tone-${tone}`, {'ranked-row-btn': interactive}]"
          :title="item.hint"
          @click="interactive ? emit('select', item.name) : undefined"
        >
          <span
            class="ranked-bar-fill"
            :class="`is-${tone}`"
            :style="{width: `${barWidth(item.count)}%`}"
            aria-hidden="true"
          />
          <span class="ranked-row-head">
            <span class="ranked-rank tabular-nums" aria-hidden="true">
              {{ formatRank(idx) }}
            </span>
            <span
              class="ranked-label"
              :class="{
                'ranked-label-headword': headword,
                'ranked-label-pos': posStamp,
              }"
            >
              {{ item.label ?? item.name }}
            </span>
            <span
              v-if="item.cefr"
              class="meta-badge meta-badge-cefr ranked-cefr"
              :data-cefr="item.cefr"
            >
              {{ item.cefr }}
            </span>
            <span class="ranked-metrics">
              <span class="ranked-count tabular-nums">
                {{ formatInteger(item.count, locale) }}
              </span>
              <span
                v-if="showPercent && percentDenominator > 0"
                class="ranked-pct tabular-nums"
              >
                {{ formatPercent(item.count / percentDenominator, locale) }}
              </span>
            </span>
          </span>
        </component>
      </li>
    </ol>

    <button
      v-if="canCollapse"
      type="button"
      class="ranked-expand-btn"
      :aria-expanded="expanded"
      @click="expanded = !expanded"
    >
      <span>
        {{
          expanded
            ? t('stats.list.collapse')
            : t('stats.list.showAll', {n: items.length})
        }}
      </span>
      <AppIcon
        name="chevron-down"
        :size="13"
        class="ranked-expand-caret"
        :class="{'is-open': expanded}"
      />
    </button>
  </div>
</template>

<script setup lang="ts">
import {computed, ref} from 'vue';
import {formatInteger, formatPercent} from '../../composables/format';
import {useI18n} from '../../composables/i18n';
import AppIcon from '../AppIcon.vue';

/** Single ranked row rendered by `RankedBarList`. */
export interface RankedBarItem {
  /** Canonical identifier emitted on `select`. */
  name: string;
  /** Optional display label; falls back to `name`. */
  label?: string;
  /** Numeric count determining bar width and metric readout. */
  count: number;
  /** Optional CEFR level badge (e.g. `'B1'`, `'C1'`). */
  cefr?: string | null;
  /** Optional tooltip hint. */
  hint?: string;
}

const props = withDefaults(
  defineProps<{
    items: readonly RankedBarItem[];
    /** Renders labels in display serif typography (for English headwords). */
    headword?: boolean;
    /** Renders labels as italic dictionary part-of-speech stamps. */
    posStamp?: boolean;
    /** Makes each row a clickable button emitting `select(name)`. */
    interactive?: boolean;
    /** Displays share percentage alongside the exact count. */
    showPercent?: boolean;
    /** Optional explicit denominator for percentages (defaults to sum of `items`). */
    total?: number;
    /** Optional visible row cap before showing an inline expand toggle. */
    maxVisible?: number;
    /** Accessible list label. */
    ariaLabel?: string;
    /** Message rendered when `items` is empty. */
    emptyText?: string;
    /** Accent color tone mapped to existing Lexicon Press tokens. */
    tone?: 'accent' | 'literary' | 'tech';
  }>(),
  {
    headword: false,
    posStamp: false,
    interactive: false,
    showPercent: false,
    total: undefined,
    maxVisible: 0,
    ariaLabel: undefined,
    emptyText: '',
    tone: 'accent',
  },
);

const emit = defineEmits<{
  select: [name: string];
}>();

const {locale, t} = useI18n();
const expanded = ref<boolean>(false);

const canCollapse = computed<boolean>(
  () => props.maxVisible > 0 && props.items.length > props.maxVisible,
);

const visibleItems = computed<readonly RankedBarItem[]>(() => {
  if (!canCollapse.value || expanded.value) {
    return props.items;
  }
  return props.items.slice(0, props.maxVisible);
});

const maxCount = computed<number>(() => {
  let max = 0;
  for (const item of props.items) {
    if (item.count > max) {
      max = item.count;
    }
  }
  return max;
});

const percentDenominator = computed<number>(() => {
  if (props.total !== undefined && props.total > 0) {
    return props.total;
  }
  let sum = 0;
  for (const item of props.items) {
    if (item.count > 0) {
      sum += item.count;
    }
  }
  return sum;
});

function formatRank(index: number): string {
  return String(index + 1).padStart(2, '0');
}

function barWidth(count: number): number {
  if (maxCount.value <= 0 || count <= 0) {
    return 0;
  }
  const pct = (count / maxCount.value) * 100;
  return Math.max(0, Math.min(100, Number(pct.toFixed(2))));
}
</script>
