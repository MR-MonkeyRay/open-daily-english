<template>
  <svg
    v-if="name === 'github'"
    class="app-icon"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    :stroke-width="strokeWidth"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4" />
    <path d="M9 18c-4.51 2-5-2-7-2" />
  </svg>
  <component
    :is="iconComponent"
    v-else
    class="app-icon"
    :size="size"
    :stroke-width="strokeWidth"
    aria-hidden="true"
  />
</template>

<script setup lang="ts">
import {computed, type Component} from 'vue';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Calendar,
  ChartColumn,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Clock,
  Compass,
  Copy,
  FileCode2,
  GraduationCap,
  Layers,
  Moon,
  Play,
  RefreshCw,
  RotateCcw,
  Scale,
  Search,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Volume2,
  X,
} from '@lucide/vue';

export type IconName =
  | 'sun'
  | 'moon'
  | 'search'
  | 'sliders'
  | 'volume'
  | 'arrow-left'
  | 'arrow-right'
  | 'chevron-left'
  | 'chevron-right'
  | 'chevron-down'
  | 'refresh'
  | 'rotate-ccw'
  | 'shuffle'
  | 'x'
  | 'calendar'
  | 'clock'
  | 'github'
  | 'alert'
  | 'book-open'
  | 'compass'
  | 'file-code'
  | 'graduation-cap'
  | 'scale'
  | 'chart-column'
  | 'help'
  | 'check'
  | 'copy'
  | 'play'
  | 'layers'
  | 'sparkles';

const ICON_MAP: Record<Exclude<IconName, 'github'>, Component> = {
  sun: Sun,
  moon: Moon,
  search: Search,
  sliders: SlidersHorizontal,
  volume: Volume2,
  'arrow-left': ArrowLeft,
  'arrow-right': ArrowRight,
  'chevron-left': ChevronLeft,
  'chevron-right': ChevronRight,
  'chevron-down': ChevronDown,
  refresh: RefreshCw,
  'rotate-ccw': RotateCcw,
  shuffle: Shuffle,
  x: X,
  calendar: Calendar,
  clock: Clock,
  alert: AlertCircle,
  'book-open': BookOpen,
  compass: Compass,
  'file-code': FileCode2,
  'graduation-cap': GraduationCap,
  scale: Scale,
  'chart-column': ChartColumn,
  help: CircleHelp,
  check: Check,
  copy: Copy,
  play: Play,
  layers: Layers,
  sparkles: Sparkles,
};

const props = withDefaults(
  defineProps<{
    name: IconName;
    size?: number;
    strokeWidth?: number;
  }>(),
  {
    size: 16,
    strokeWidth: 1.85,
  },
);

const iconComponent = computed<Component | null>(() =>
  props.name === 'github' ? null : ICON_MAP[props.name],
);
</script>
