<!-- src/components/format/SegmentPalette.vue -->
<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { NGrid, NGi, NIcon, NSpin, NText, NTooltip, useMessage } from 'naive-ui'
import { Star, StarOutline } from '@vicons/ionicons5'
import { segmentFavoritesApi } from '@/api/segmentFavorites'
import type { SegmentTypeInfo } from '@/types'

const props = defineProps<{
  segmentTypes: SegmentTypeInfo[]
}>()

const emit = defineEmits<{
  add: [type: string]
}>()

const message = useMessage()
const favorites = ref<string[]>([])
const loading = ref(true)
const loadFailed = ref(false)
const saving = ref('')
const orderedTypes = computed(() => {
  const ranks = new Map(favorites.value.map((type, index) => [type, index]))
  const rank = (type: string) => ranks.get(type) ?? ranks.size
  return [...props.segmentTypes].sort((a, b) => rank(a.type) - rank(b.type))
})

async function loadFavorites() {
  loading.value = true
  loadFailed.value = false
  try {
    favorites.value = (await segmentFavoritesApi.list()).data.data
  } catch {
    loadFailed.value = true
  } finally {
    loading.value = false
  }
}
onMounted(loadFavorites)

async function toggleFavorite(type: string, button: HTMLButtonElement) {
  if (loading.value || loadFailed.value || saving.value) return
  saving.value = type
  try {
    const result = await segmentFavoritesApi.set(type, !favorites.value.includes(type))
    const focused = button?.matches(':focus')
    favorites.value = result.data.data
    await nextTick()
    if (focused && button.isConnected) button.focus({ preventScroll: true })
  } catch {
    message.error('Favori segmentler kaydedilemedi.')
  } finally {
    saving.value = ''
  }
}

const segmentColors: Record<string, string> = {
  static: '#8c8c8c',
  date: '#1890ff',
  sequence: '#52c41a',
  select: '#0d9488',
  user_code: '#6366f1',
  random: '#faad14',
  checksum: '#f5222d',
  context: '#722ed1',
  separator: '#bfbfbf',
}

const segmentEmojis: Record<string, string> = {
  static: '📝',
  date: '📅',
  sequence: '🔢',
  select: '📋',
  user_code: '👤',
  random: '🎲',
  checksum: '✅',
  context: '🏷️',
  separator: '➖',
}
</script>

<template>
  <p v-if="loadFailed" role="alert">
    Favori segmentler yüklenemedi.
    <button type="button" @click="loadFavorites">Tekrar dene</button>
  </p>
  <n-grid :cols="2" :x-gap="8" :y-gap="8">
    <n-gi v-for="seg in orderedTypes" :key="seg.type" style="position: relative">
      <n-tooltip :delay="500" style="max-width: min(320px, calc(100vw - 24px)); box-sizing: border-box; overflow-wrap: anywhere">
        <template #trigger>
          <button type="button"
            class="segment-palette-item"
            :style="{ borderColor: segmentColors[seg.type] }"
            @click="emit('add', seg.type)"
          >
            <span class="seg-emoji">{{ segmentEmojis[seg.type] }}</span>
            <n-text style="font-size: 12px; text-align: center">
              {{ seg.label }}
            </n-text>
          </button>
        </template>
        {{ seg.description }}
      </n-tooltip>
      <button type="button" class="favorite" :disabled="loading || loadFailed"
        :aria-disabled="!!saving" :aria-pressed="favorites.includes(seg.type)"
        :aria-label="seg.label + (favorites.includes(seg.type) ? ' favorilerden çıkar' : ' favorilere ekle')"
        :title="favorites.includes(seg.type) ? 'Favorilerden çıkar' : 'Favorilere ekle'"
        @click="toggleFavorite(seg.type, $event.currentTarget as HTMLButtonElement)">
        <n-spin v-if="saving === seg.type" :size="16" />
        <n-icon v-else :size="17" :component="favorites.includes(seg.type) ? Star : StarOutline" />
      </button>
    </n-gi>
  </n-grid>
</template>

<style scoped>
.favorite {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 50%;
  display: grid;
  place-items: center;
  cursor: pointer;
  background: transparent;
  color: var(--app-text-color);
}
.favorite:focus-visible { outline: 2px solid currentColor; }
.favorite[aria-pressed="true"] { color: #e99a09; }
.favorite:hover { color: #ce8300; background: rgb(247 171 18 / 14%); }
.favorite:disabled, .favorite[aria-disabled="true"] { cursor: wait; }

.segment-palette-item {
  width: 100%;
  font: inherit;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 10px 8px;
  border: 2px solid #f0f0f0;
  border-radius: 8px;
  cursor: pointer;
  transition: all 0.2s;
  background: var(--app-surface-bg);
  min-height: 64px;
}

.segment-palette-item:hover {
  transform: translateY(-2px);
  background: var(--app-content-bg);
  box-shadow: 0 4px 12px rgba(0,0,0,0.1);
}

.seg-emoji {
  font-size: 20px;
}
</style>
