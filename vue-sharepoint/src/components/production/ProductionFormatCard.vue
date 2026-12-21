<script setup lang="ts">
import { NIcon, NSpin } from 'naive-ui'
import { ArrowForwardOutline, DocumentTextOutline, Star, StarOutline } from '@vicons/ionicons5'
import type { DocumentFormat } from '@/types'

defineProps<{ format: DocumentFormat; disabled: boolean; loading: boolean; saving: boolean }>()
defineEmits<{ select: []; favorite: [button: HTMLButtonElement] }>()
</script>

<template>
  <article :class="{ starred: format.is_favorite }">
    <button class="favorite" type="button" :disabled="disabled" :aria-pressed="!!format.is_favorite"
      :aria-label="format.name + (format.is_favorite ? ' favorilerden çıkar' : ' favorilere ekle')"
      :title="format.is_favorite ? 'Favorilerden çıkar' : 'Favorilere ekle'"
      @click="$emit('favorite', $event.currentTarget as HTMLButtonElement)">
      <n-spin v-if="saving" :size="18" />
      <n-icon v-else :size="21" :component="format.is_favorite ? Star : StarOutline" />
    </button>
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
  </article>
</template>

<style scoped>
article { position: relative; display: grid; min-width: 0; }
.favorite {
  position: absolute; top: 11px; right: 10px; width: 44px; height: 44px; cursor: pointer;
  border: 0; border-radius: 50%; background: transparent; color: var(--muted);
  display: grid; place-items: center;
}
.favorite:focus-visible { outline: 2px solid var(--accent); }
.favorite:disabled { cursor: wait; }
.starred .favorite { color: #e99a09; }
.favorite:enabled:hover { color: #ce8300; background: rgb(247 171 18 / 14%); }
.starred .format { border-color: color-mix(in srgb, #e99a09 50%, var(--line)); }
.meta { padding-right: 40px; }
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
