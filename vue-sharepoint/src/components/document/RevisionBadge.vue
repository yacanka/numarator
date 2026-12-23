<script setup lang="ts">
import { hasRevisions } from './revision'
import type { GeneratedDocument } from '@/types'

defineProps<{ document: GeneratedDocument }>()
</script>

<template>
  <span v-if="hasRevisions(document)"
    class="revision">Rev. {{ document.revision_number ?? 1 }}</span>
</template>

<style scoped>
.revision {
  display: inline-block; white-space: nowrap; vertical-align: middle; margin-inline-start: 6px;
  padding: 2px 7px; border-radius: 5px; font: 600 12px/1.45 var(--n-font-family, sans-serif);
  color: color-mix(in srgb, #1677df 66%, var(--app-text-color));
  background: color-mix(in srgb, #1677df 12%, var(--app-surface-bg)); user-select: none;
}
</style>
