<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NAlert, NButton, NEmpty, NIcon, NInput, NPagination, NSelect, NSkeleton, NText, useMessage } from 'naive-ui'
import { SearchOutline } from '@vicons/ionicons5'
import { useAuthStore } from '@/stores/auth'
import { useFormatsStore } from '@/stores/formats'
import { formatsApi } from '@/api/formats'
import { batchSize, useFormatPages } from '@/composables/useFormatPages'
import { useNarrowScreen } from '@/composables/useNarrowScreen'
import ProductionFormatCard from '@/components/production/ProductionFormatCard.vue'
import ProductionWizard from '@/components/production/ProductionWizard.vue'
import type { DocumentFormat } from '@/types'

const store = useFormatsStore()
const auth = useAuthStore()
const narrow = useNarrowScreen()
const message = useMessage()
const query = ref('')
const category = ref<string | null>(null)
const categories = computed(() => store.categories.map(c => ({ label: c.name, value: c.id })))
const page = ref(1)
const pageSize = 20
const failed = ref(false)
const opening = ref('')
const saving = ref('')
const busy = computed(() => !!(opening.value || saving.value))
const selected = ref<DocumentFormat | null>(null)
const { items, batch, total, loading, load, search } = useFormatPages(false, () => { failed.value = true })
const filters = computed(() => ({
  production: 1 as const,
  status: 'active',
  search: query.value.trim() || undefined,
  category: category.value ?? undefined,
}))
const visible = computed(() => {
  const start = (page.value - 1) * pageSize - (batch.value - 1) * batchSize
  return items.value.slice(start, start + pageSize)
})

function changePage(next: number, refresh = false) {
  page.value = next
  const target = Math.ceil(next * pageSize / batchSize)
  if (refresh || batch.value !== target) {
    failed.value = false
    return load(filters.value, target)
  }
}

let disposed = false
onBeforeUnmount(() => { disposed = true })
onMounted(() => {
  changePage(1, true)
  if (auth.can('categories.view')) {
    store.fetchCategories().catch(() => message.error('Kategoriler alınamadı.'))
  }
})
watch(filters, () => {
  page.value = 1
  failed.value = false
  search(filters.value)
})

async function toggleFavorite(item: DocumentFormat, button: HTMLButtonElement) {
  if (busy.value || !auth.can('numbers.generate')) return
  saving.value = item.id
  try {
    const { data } = await formatsApi.setFavorite(item.id, !item.is_favorite)
    if (disposed) return
    message.success(data.data.is_favorite ? 'Favorilere eklendi.' : 'Favorilerden çıkarıldı.')
    // Ordering is global, even when the selected card came from a later batch.
    await changePage(1, true)
  } catch {
    if (!disposed) message.error('Favori kaydedilemedi. Tekrar deneyin.')
  } finally {
    saving.value = ''
    await nextTick()
    if (button.isConnected) button.focus()
  }
}

async function openFormat(id: string) {
  if (busy.value || !auth.can('numbers.generate')) return
  opening.value = id
  try {
    const detail = await store.fetchFormat(id)
    if (disposed) return
    if (detail.status !== 'active' || !detail.segments_config?.length || detail.preview == null) {
      message.error('Format üretime uygun değil. Format ayarlarını kontrol edin.')
      changePage(1, true)
      return
    }
    selected.value = detail
  } catch {
    if (!disposed) message.error('Format bilgileri alınamadı. Tekrar deneyin.')
  } finally {
    opening.value = ''
  }
}

function showCatalog() {
  selected.value = null
  changePage(page.value, true)
}
</script>

<template>
  <main class="production">
    <production-wizard v-if="selected" :key="selected.id" :format="selected" @close="showCatalog" />
    <template v-else>
      <header>
        <div>
          <h1>Üretim</h1>
          <n-text depth="2">Numara üretmek için bir format seçin.</n-text>
        </div>
        <div class="filters">
          <n-input v-model:value="query" clearable placeholder="Format adı veya kodu" :disabled="busy"
            :input-props="{ 'aria-label': 'Format ara' }">
            <template #prefix><n-icon :component="SearchOutline" /></template>
          </n-input>
          <n-select v-if="auth.can('categories.view')" v-model:value="category" clearable
            :options="categories" :disabled="busy" placeholder="Tüm kategoriler" aria-label="Kategori" />
        </div>
      </header>
      <section v-if="loading && !saving" class="cards" aria-label="Formatlar yükleniyor" aria-busy="true">
        <n-skeleton v-for="index in 3" :key="index" height="232px" :sharp="false" />
      </section>
      <n-alert v-else-if="failed" role="alert" type="error">
        Formatlar alınamadı. <n-button text @click="changePage(1, true)">Tekrar dene</n-button>
      </n-alert>
      <n-empty v-else-if="!visible.length"
        :description="query || category ? 'Aramanızla eşleşen format yok.' : 'Üretime açık format yok.'">
        <template #extra>
          <n-button v-if="query || category" @click="query = ''; category = null">Filtreleri temizle</n-button>
        </template>
      </n-empty>
      <template v-else>
        <section class="cards" aria-label="Aktif formatlar">
          <production-format-card v-for="item in visible" :key="item.id" :format="item"
            :disabled="busy" :loading="opening === item.id" :saving="saving === item.id"
            @favorite="toggleFavorite(item, $event)" @select="openFormat(item.id)" />
        </section>
        <n-pagination v-if="total > pageSize" :page="page" :page-size="pageSize" :item-count="total"
          :disabled="busy" :simple="narrow" @update:page="changePage" />
      </template>
    </template>
  </main>
</template>

<style scoped>
.production {
  --line: color-mix(in srgb, var(--app-text-color) 14%, transparent);
  --muted: color-mix(in srgb, var(--app-text-color) 72%, var(--app-surface-bg));
  --accent: color-mix(in srgb, #1677df 65%, var(--app-text-color));
  --tint: color-mix(in srgb, #1890ff 9%, var(--app-surface-bg));
  max-width: 1400px;
  margin: 0 auto;
  color: var(--app-text-color);
  overflow-wrap: anywhere;
}
header, .filters { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
header { justify-content: space-between; margin-bottom: 24px; }
h1 { margin: 0 0 4px; font-size: 26px; line-height: 1.3; }
.filters { width: min(100%, 490px); }
.filters > * { flex: 1 1 180px; min-width: 0; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 306px), 1fr)); gap: 18px; }
.n-pagination { justify-content: center; margin-top: 24px; }
.n-empty { padding: 56px 0; }
</style>
