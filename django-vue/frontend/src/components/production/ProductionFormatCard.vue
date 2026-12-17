<script setup lang="ts">
import { NIcon, NSpin } from 'naive-ui'
import { ArrowForwardOutline, DocumentTextOutline } from '@vicons/ionicons5'
import type { DocumentFormat } from '@/types'

defineProps<{ format: DocumentFormat; disabled: boolean; loading: boolean }>()
defineEmits<{ select: [] }>()
</script>

<template>
  <button class="format" type="button" :disabled="disabled" :aria-busy="loading"
    :aria-label="format.name + ' formatını seç'" @click="$emit('select')">
    <span class="meta">
      <strong class="code">{{ format.code }}</strong>
      <span v-if="format.category_name" class="category">
        <span class="dot" :style="{ backgroundColor: format.category_color }"></span>{{ format.category_name }}
      </span>
    </span>
    <strong class="name">{{ format.name }}</strong>
    <span v-if="format.description" class="description">{{ format.description }}</span>
    <span class="sample">
      <span>Örnek numara</span>
      <code>{{ format.example_output || format.preview || '—' }}</code>
    </span>
    <span class="foot">
      <span><n-icon :component="DocumentTextOutline" />{{ format.total_generated.toLocaleString('tr-TR') }} belge</span>
      <n-spin v-if="loading" :size="18" />
      <strong v-else>Formatı seç <n-icon :component="ArrowForwardOutline" /></strong>
    </span>
  </button>
</template>

<style scoped>
.format {
  display: flex; flex-direction: column; min-width: 0; gap: 8px;
  text-align: left; font: inherit; color: inherit; cursor: pointer;
  border: 1px solid var(--line); border-radius: 12px; padding: 20px;
  background: var(--app-surface-bg); overflow-wrap: anywhere;
}
.format:enabled:hover, .format:focus-visible {
  border-color: var(--accent); box-shadow: 0 4px 14px rgb(0 45 100 / 8%);
}
.format:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.format:disabled { cursor: wait; }
.meta, .foot, .category, .foot > * { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.meta, .foot { justify-content: space-between; color: var(--muted); font-size: 13px; }
.code { background: var(--tint); padding: 3px 8px; border-radius: 5px; font-family: monospace; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--accent); }
.code, .foot strong { color: var(--accent); }
.name { margin-top: 6px; font-size: 18px; line-height: 1.35; }
.description { color: var(--muted); margin-bottom: 8px; }
.sample { margin-top: auto; padding: 10px 12px; background: var(--app-content-bg); border-radius: 6px; }
.sample span { color: var(--muted); font-size: 12px; }
code { display: block; font-size: 16px; font-weight: 600; white-space: pre-wrap; }
.foot { margin-top: 8px; }
</style>
