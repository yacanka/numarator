<script setup lang="ts">
import { ref, watch } from 'vue'
import { NButton, NCard, NEmpty, NIcon, NSkeleton, useMessage } from 'naive-ui'
import { CopyOutline, PersonOutline, TimeOutline } from '@vicons/ionicons5'
import { documentLabel } from './revision'
import RevisionBadge from '@/components/document/RevisionBadge.vue'
import { documentsApi } from '@/api/documents'
import { creatorName } from '@/files/creator'
import type { GeneratedDocument } from '@/types'

const tabs = [
  { key: 'mine', label: 'Son Ürettiklerim', icon: PersonOutline },
  { key: 'all', label: 'Tüm Son Üretilenler', icon: TimeOutline },
] as const
const scope = ref<typeof tabs[number]['key']>('mine')
const rows = ref<GeneratedDocument[]>([])
const loading = ref(false)
const failed = ref(false)
const retry = ref(0)
const message = useMessage()
const date = new Intl.DateTimeFormat('tr-TR', {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Istanbul',
})

watch([scope, retry], async ([selected], _, onCleanup) => {
  const request = new AbortController()
  onCleanup(() => request.abort())
  loading.value = true
  failed.value = false
  rows.value = []
  try {
    const result = await documentsApi.getRecent(selected, request.signal)
    if (!request.signal.aborted) rows.value = result.data.data
  } catch {
    if (!request.signal.aborted) failed.value = true
  } finally {
    if (!request.signal.aborted) loading.value = false
  }
}, { immediate: true })

function switchTab(event: KeyboardEvent) {
  const current = event.currentTarget as HTMLButtonElement
  const other = current.nextElementSibling || current.previousElementSibling
  if (other instanceof HTMLButtonElement) {
    other.focus()
    other.click()
  }
}

async function copy(number: string) {
  try {
    await navigator.clipboard.writeText(number)
    message.success('Numara kopyalandı.')
  } catch {
    message.error('Kopyalanamadı. Numarayı seçip kopyalayabilirsiniz.')
  }
}
</script>

<template>
  <n-card class="recent" :content-style="{ padding: '0 18px' }">
    <div class="tabs" role="tablist" aria-label="Son üretimler">
      <button v-for="tab in tabs" :id="'recent-' + tab.key" :key="tab.key" role="tab" type="button"
        :aria-selected="scope === tab.key" aria-controls="recent-panel" :tabindex="scope === tab.key ? 0 : -1"
        @click="scope = tab.key" @keydown.left.prevent="switchTab" @keydown.right.prevent="switchTab">
        <n-icon :component="tab.icon" :size="18" />{{ tab.label }}
      </button>
    </div>
    <section id="recent-panel" role="tabpanel" :aria-labelledby="'recent-' + scope" :aria-busy="loading">
      <div v-if="loading" class="placeholder"><n-skeleton text :repeat="3" /></div>
      <div v-else-if="failed" class="placeholder" role="alert">
        Son üretimler alınamadı. <n-button size="small" @click="retry++">Tekrar dene</n-button>
      </div>
      <n-empty v-else-if="!rows.length" class="placeholder"
        :description="scope === 'mine' ? 'Henüz bir numara üretmediniz.' : 'Henüz numara üretilmedi.'" />
      <ul v-else>
        <li v-for="row in rows" :key="row.id">
          <div class="identity">
            <div><strong>{{ row.document_number }}</strong><revision-badge :document="row" /></div>
            <div v-if="row.document_name">{{ row.document_name }}</div>
            <span>{{ row.format_name }}</span>
          </div>
          <span v-if="scope === 'all'" class="creator">{{ creatorName(row.generated_by_username) || '—' }}</span>
          <time :datetime="row.generated_at">{{ date.format(new Date(row.generated_at)) }}</time>
          <n-button class="copy" quaternary circle :aria-label="documentLabel(row) + ' numarasını kopyala'"
            title="Numarayı kopyala" @click="copy(row.document_number)">
            <template #icon><n-icon :component="CopyOutline" /></template>
          </n-button>
        </li>
      </ul>
    </section>
  </n-card>
</template>

<style scoped>
.recent {
  --divider: color-mix(in srgb, var(--app-text-color) 12%, transparent);
  --muted: color-mix(in srgb, var(--app-text-color) 72%, var(--app-surface-bg));
  --highlight: color-mix(in srgb, #1677df 68%, var(--app-text-color));
}
.tabs { display: flex; border-bottom: 1px solid var(--divider); gap: 18px; }
.tabs button {
  display: flex; align-items: center; justify-content: center; gap: 7px; min-height: 54px; padding: 6px 2px;
  font: inherit; font-weight: 600; line-height: 1.3; background: none; cursor: pointer;
  color: var(--muted); border: none; border-bottom: 3px solid transparent;
}
.tabs button:hover, .tabs [aria-selected="true"] { color: var(--highlight); }
.tabs [aria-selected="true"] { border-bottom-color: currentColor; }
.tabs button:focus-visible { outline: 2px solid var(--highlight); outline-offset: -2px; }
.placeholder { padding: 24px 0; text-align: center; }
ul { list-style: none; margin: 0; padding: 0; }
li {
  display: flex; gap: 16px; align-items: center; padding: 10px 0; overflow-wrap: anywhere;
  font-size: 13px; color: var(--muted);
}
li + li { border-top: 1px solid var(--divider); }
.identity { flex: 1; min-width: 0; }
strong { color: var(--app-text-color); font: 600 15px/1.5 ui-monospace, monospace; user-select: all; }
.creator { flex: 0 1 25%; }
time { font-variant-numeric: tabular-nums; }
@media (max-width: 680px) {
  .tabs { gap: 8px; }
  .tabs button { flex: 1; font-size: 13px; }
  .tabs .n-icon { display: none; }
  li { display: grid; grid-template-columns: minmax(0,1fr) auto; gap: 2px 8px; }
  .identity, .creator, time { grid-column: 1; }
  .copy { grid-column: 2; grid-row: 1 / span 3; }
}
</style>
