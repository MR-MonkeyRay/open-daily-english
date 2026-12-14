<template>
  <section class="quiz-stage" :aria-label="t('quiz.stageAria')">
    <header class="quiz-header">
      <h2 class="quiz-page-title">{{ t('quiz.title') }}</h2>
      <div
        class="quiz-subtabs"
        role="group"
        :aria-label="t('quiz.tabsAria')"
      >
        <button
          v-for="item in QUIZ_SUBTABS"
          :key="item.id"
          type="button"
          class="quiz-subtab"
          :class="{'is-active': props.tab === item.id}"
          :data-quiz-tab="item.id"
          :aria-pressed="props.tab === item.id"
          @click="selectTab(item.id)"
        >
          {{ t(item.labelKey) }}
        </button>
      </div>
    </header>

    <div class="empty-state-card quiz-placeholder-card">
      <span class="empty-state-medallion" aria-hidden="true">
        <AppIcon name="graduation-cap" :size="20" class="empty-state-icon" />
      </span>
      <h3 class="quiz-placeholder-title">{{ t(activeTabLabelKey) }}</h3>
      <p class="empty-state-text">{{ t('quiz.comingSoon') }}</p>
    </div>
  </section>
</template>

<script setup lang="ts">
import '../styles/quiz.css';

import {computed} from 'vue';
import {useI18n, type MessageKey} from '../composables/i18n';
import type {QuizTab} from '../types';
import AppIcon from './AppIcon.vue';

const props = defineProps<{
  tab: QuizTab;
}>();

const emit = defineEmits<{
  'tab-change': [tab: QuizTab];
}>();

const QUIZ_SUBTABS: readonly {id: QuizTab; labelKey: MessageKey}[] = [
  {id: 'start', labelKey: 'quiz.tab.start'},
  {id: 'wrongbook', labelKey: 'quiz.tab.wrongbook'},
  {id: 'history', labelKey: 'quiz.tab.history'},
];

const TAB_LABEL_KEYS: Record<QuizTab, MessageKey> = {
  start: 'quiz.tab.start',
  wrongbook: 'quiz.tab.wrongbook',
  history: 'quiz.tab.history',
};

const {t} = useI18n();
const activeTabLabelKey = computed<MessageKey>(() => TAB_LABEL_KEYS[props.tab]);

function selectTab(nextTab: QuizTab): void {
  if (nextTab !== props.tab) {
    emit('tab-change', nextTab);
  }
}
</script>
