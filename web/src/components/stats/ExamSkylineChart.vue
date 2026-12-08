<template>
  <div class="exam-skyline-chart">
    <div v-if="allItems.length === 0" class="stats-empty-note" role="status">—</div>

    <div v-else class="exam-skyline-tracks">
      <!-- Left Track: Domestic Academic Stepped Progression -->
      <div v-if="domesticSteps.length > 0" class="exam-track exam-track-domestic">
        <div class="exam-track-head">
          <span class="exam-track-label">{{ t('stats.corpus.trackDomestic') }}</span>
        </div>

        <div
          class="exam-stepped-grid"
          :style="{'--exam-cols': domesticSteps.length}"
          role="group"
          :aria-label="t('stats.corpus.trackDomestic')"
        >
          <div
            v-if="cet6BaselinePct !== null"
            class="exam-baseline-track"
            aria-hidden="true"
          >
            <div
              class="exam-baseline-rule"
              :class="{'is-near-top': cet6BaselinePct > 84}"
              :style="{bottom: `${cet6BaselinePct}%`}"
            >
              <span class="exam-baseline-tag">{{ t('stats.corpus.cet6Baseline') }}</span>
            </div>
          </div>

          <button
            v-for="(step, idx) in domesticSteps"
            :key="step.name"
            type="button"
            class="exam-col-btn is-domestic tabular-nums"
            :style="{gridColumn: idx + 1}"
            :title="`${step.displayLabel}: ${step.formattedCount}`"
            @click="emit('select', step.name)"
          >
            <span class="exam-col-val">{{ step.formattedCompact }}</span>
            <span class="exam-col-well" aria-hidden="true">
              <span class="exam-col-fill is-domestic" :style="{height: `${step.heightPct}%`}" />
            </span>
            <span class="exam-col-tag">{{ step.displayLabel }}</span>
          </button>
        </div>
      </div>

      <!-- Right Track: International & Benchmark Monuments -->
      <div v-if="intlSteps.length > 0" class="exam-track exam-track-intl">
        <div class="exam-track-head">
          <span class="exam-track-label">{{ t('stats.corpus.trackInternational') }}</span>
        </div>

        <div
          class="exam-stepped-grid"
          :style="{'--exam-cols': intlSteps.length}"
          role="group"
          :aria-label="t('stats.corpus.trackInternational')"
        >
          <div
            v-if="cet6BaselinePct !== null"
            class="exam-baseline-track"
            aria-hidden="true"
          >
            <div
              class="exam-baseline-rule"
              :style="{bottom: `${cet6BaselinePct}%`}"
            />
          </div>

          <button
            v-for="(step, idx) in intlSteps"
            :key="step.name"
            type="button"
            class="exam-col-btn is-intl tabular-nums"
            :class="{'is-peak': step.isPeak}"
            :style="{gridColumn: idx + 1}"
            :title="`${step.displayLabel}: ${step.formattedCount}`"
            @click="emit('select', step.name)"
          >
            <span class="exam-col-val">{{ step.formattedCompact }}</span>
            <span class="exam-col-well" aria-hidden="true">
              <span
                class="exam-col-fill is-intl"
                :class="{'is-peak': step.isPeak}"
                :style="{height: `${step.heightPct}%`}"
              />
            </span>
            <span class="exam-col-tag">{{ step.displayLabel }}</span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import {formatCompact, formatInteger} from '../../composables/format';
import {useI18n, type MessageKey} from '../../composables/i18n';

export interface ExamTagDatum {
  name: string;
  count: number;
}

const DOMESTIC_ORDER: Readonly<Record<string, number>> = {
  zk: 0,
  gk: 1,
  cet4: 2,
  cet6: 3,
  ky: 4,
};

const INTL_ORDER: Readonly<Record<string, number>> = {
  oxford: 0,
  ielts: 1,
  toefl: 2,
  gre: 3,
};

const TAG_LABEL_KEYS: Readonly<Record<string, MessageKey>> = {
  zk: 'stats.tag.zk',
  gk: 'stats.tag.gk',
  cet4: 'stats.tag.cet4',
  cet6: 'stats.tag.cet6',
  ky: 'stats.tag.ky',
  ielts: 'stats.tag.ielts',
  toefl: 'stats.tag.toefl',
  gre: 'stats.tag.gre',
  oxford: 'stats.tag.oxford',
};

const props = defineProps<{
  items: readonly ExamTagDatum[];
}>();

const emit = defineEmits<{
  select: [tag: string];
}>();

const {locale, t} = useI18n();

const allItems = computed(() =>
  [...props.items].filter((item) => item.count > 0),
);

const globalMax = computed<number>(() =>
  allItems.value.reduce((m, item) => (item.count > m ? item.count : m), 0),
);

function mapStep(item: ExamTagDatum) {
  const key = item.name.trim().toLowerCase();
  const labelKey = TAG_LABEL_KEYS[key];
  const max = globalMax.value;
  return {
    name: item.name,
    key,
    count: item.count,
    isPeak: max > 0 && item.count === max,
    displayLabel: labelKey ? t(labelKey) : item.name.toUpperCase(),
    heightPct: max > 0 ? Math.max(10, Math.round((item.count / max) * 1000) / 10) : 0,
    formattedCount: formatInteger(item.count, locale.value),
    formattedCompact:
      item.count >= 10_000
        ? formatCompact(item.count, locale.value)
        : formatInteger(item.count, locale.value),
  };
}

const domesticSteps = computed(() =>
  allItems.value
    .filter((item) => item.name.trim().toLowerCase() in DOMESTIC_ORDER)
    .sort(
      (a, b) =>
        (DOMESTIC_ORDER[a.name.trim().toLowerCase()] ?? 99) -
        (DOMESTIC_ORDER[b.name.trim().toLowerCase()] ?? 99),
    )
    .map(mapStep),
);

const intlSteps = computed(() =>
  allItems.value
    .filter((item) => !(item.name.trim().toLowerCase() in DOMESTIC_ORDER))
    .sort((a, b) => {
      const ka = a.name.trim().toLowerCase();
      const kb = b.name.trim().toLowerCase();
      const oa = INTL_ORDER[ka];
      const ob = INTL_ORDER[kb];
      if (oa !== undefined && ob !== undefined) {
        return oa - ob;
      }
      if (oa !== undefined) return -1;
      if (ob !== undefined) return 1;
      return b.count - a.count;
    })
    .slice(0, 5)
    .map(mapStep),
);

const cet6BaselinePct = computed<number | null>(() => {
  const cet6 = allItems.value.find((i) => i.name.trim().toLowerCase() === 'cet6');
  if (!cet6 || globalMax.value <= 0) {
    return null;
  }
  return Math.max(10, Math.round((cet6.count / globalMax.value) * 1000) / 10);
});
</script>
