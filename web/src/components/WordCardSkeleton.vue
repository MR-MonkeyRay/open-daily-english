<template>
  <div class="word-card skeleton-word" aria-busy="true" :aria-label="label">
    <div class="skeleton-line skeleton-title" />
    <div class="skeleton-pill-row">
      <div class="skeleton-line skeleton-pill" />
      <div class="skeleton-line skeleton-pill" />
    </div>
    <div class="skeleton-divider" />
    <div class="skeleton-line skeleton-w-85" />
    <div class="skeleton-line skeleton-w-70" />
    <div class="skeleton-line skeleton-w-45" />
  </div>
</template>

<script setup lang="ts">
defineProps<{
  /** Accessible name announced while the card is loading. */
  label: string;
}>();
</script>
