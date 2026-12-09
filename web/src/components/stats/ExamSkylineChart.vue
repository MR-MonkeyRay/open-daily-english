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
            :title="`${step.displayLabel}${step.codeSuffix}: ${step.formattedCount}`"
            @click="emit('select', step.name)"
          >
            <span class="exam-col-val">{{ step.formattedCompact }}</span>
            <span class="exam-col-well" aria-hidden="true">
              <span class="exam-col-fill is-domestic" :style="{height: `${step.heightPct}%`}" />
            </span>
            <span class="exam-col-tag">
              {{ step.displayLabel }}<small v-if="step.codeSuffix" class="exam-col-code">{{ step.codeSuffix.trim() }}</small>
            </span>
          </button>
        </div>
      </div>

      <!-- Right Track: International Exam Track -->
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
            :title="`${step.displayLabel}${step.codeSuffix}: ${step.formattedCount}`"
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
            <span class="exam-col-tag">
              {{ step.displayLabel }}<small v-if="step.codeSuffix" class="exam-col-code">{{ step.codeSuffix.trim() }}</small>
            </span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import {computed} from 'vue';
import {canonicalExamTag, examTagCodeSuffix, examTagLabel} from '../../composables/exam_tags';
import {formatCompact, formatInteger} from '../../composables/format';
import {useI18n} from '../../composables/i18n';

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

const props = defineProps<{
  items: readonly ExamTagDatum[];
}>();

const emit = defineEmits<{
  select: [tag: string];
}>();

const {locale, t} = useI18n();

const allItems = computed(() =>
  props.items
    .map((item) => ({...item, key: canonicalExamTag(item.name)}))
    .filter(({count, key}) =>
      count > 0 && (Object.hasOwn(DOMESTIC_ORDER, key) || Object.hasOwn(INTL_ORDER, key)),
    ),
);

const globalMax = computed<number>(() =>
  allItems.value.reduce((m, item) => (item.count > m ? item.count : m), 0),
);

const codeSuffix = computed(() => examTagCodeSuffix(allItems.value.map(({name}) => name)));

function mapStep(item: ExamTagDatum) {
  const max = globalMax.value;
  return {
    name: item.name,
    count: item.count,
    isPeak: max > 0 && item.count === max,
    displayLabel: examTagLabel(item.name) ?? item.name.toUpperCase(),
    codeSuffix: codeSuffix.value(item.name),
    heightPct: max > 0 ? Math.max(10, Math.round((item.count / max) * 1000) / 10) : 0,
    formattedCount: formatInteger(item.count, locale.value),
    formattedCompact:
      item.count >= 10_000
        ? formatCompact(item.count, locale.value)
        : formatInteger(item.count, locale.value),
  };
}

function orderedSteps(order: Readonly<Record<string, number>>) {
  return computed(() =>
    allItems.value
      .filter(({key}) => Object.hasOwn(order, key))
      .sort((a, b) => (order[a.key] ?? 0) - (order[b.key] ?? 0))
      .map(mapStep),
  );
}

const domesticSteps = orderedSteps(DOMESTIC_ORDER);
const intlSteps = orderedSteps(INTL_ORDER);

const cet6BaselinePct = computed<number | null>(() => {
  const cet6 = allItems.value.find(({key}) => key === 'cet6');
  if (!cet6 || globalMax.value <= 0) {
    return null;
  }
  return Math.max(10, Math.round((cet6.count / globalMax.value) * 1000) / 10);
});
</script>

<style scoped>
.exam-track-domestic .exam-stepped-grid {
  column-gap: 2px;
}

.exam-track-domestic .exam-col-btn {
  padding-inline: 0;
}

.exam-col-tag {
  overflow-wrap: anywhere;
  text-align: center;
  white-space: normal;
}

.exam-col-code {
  display: block;
  font-size: inherit;
  font-weight: 400;
}
</style>
