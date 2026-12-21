<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NAlert, NButton, NCard, NSelect, useMessage } from 'naive-ui'
import { documentsApi } from '@/api/documents'
import { useNarrowScreen } from '@/composables/useNarrowScreen'
import { useFormatPages } from '@/composables/useFormatPages'
import { useFormatsStore } from '@/stores/formats'
import type { AnalysisFilters } from '@/types/analytics'
import { periods, periodRange, preceding, today, type DateRange } from './periods'

const emit = defineEmits<{
  apply: [filters: AnalysisFilters, range: DateRange | null, comparison: DateRange | null]
}>()
const message = useMessage()
const narrow = useNarrowScreen()
const expanded = ref(false)
const store = useFormatsStore()
const preset = ref('thirty')
const custom = ref<DateRange>(periodRange('thirty', today())!)
const compareMode = ref('auto')
const comparison = ref<DateRange>(preceding(custom.value)!)
const category = ref<string | number | null>(null)
const format = ref<string | null>(null)
const creator = ref<number | null>(null)
const source = ref<'manual' | 'integration' | null>(null)
const sources = [{ label: 'Arayüz', value: 'manual' }, { label: 'Entegrasyon', value: 'integration' }]
const modes = computed(() => [
  { label: preset.value === 'all' ? 'Karşılaştırma yok' : 'Önceki dönem', value: 'auto' },
  { label: 'Özel dönem', value: 'custom' },
])
const error = ref('')
const creators = ref<{ label: string; value: number }[]>([])
const creatorsLoading = ref(false)
const controller = new AbortController()
const categories = computed(() => store.categories.map(c => ({ label: c.name, value: c.id })))
const { items, remote, load, batch, loading, search, openFormatMenu, scrollFormats } =
  useFormatPages(true, () => message.error('Formatlar yüklenemedi.'))
const formats = computed(() => items.value.map(f => ({ label: f.code + ' · ' + f.name, value: f.id })))

async function loadCreators(show: boolean) {
  if (!show || creatorsLoading.value || creators.value.length) return
  creatorsLoading.value = true
  try {
    const { data } = await documentsApi.getCreators(controller.signal)
    const seen = new Set<string>()
    const repeated = new Set<string>()
    for (const { username } of data.data) {
      if (seen.has(username)) repeated.add(username)
      seen.add(username)
    }
    creators.value = data.data.map(({ id, username }) => ({
      label: repeated.has(username) ? username + ' (#' + id + ')' : username, value: id,
    }))
  } catch {
    if (!controller.signal.aborted) message.error('Kullanıcılar yüklenemedi.')
  } finally {
    creatorsLoading.value = false
  }
}

function invalid([start, end]: DateRange) {
  return !start || !end || start > end || start < '0001-01-01' || end > '9999-12-31'
}

function apply() {
  const range = preset.value === 'custom' ? custom.value : periodRange(preset.value, today())
  const manualComparison = compareMode.value === 'custom'
  if ((range && invalid(range)) || (manualComparison && invalid(comparison.value))) {
    error.value = 'Başlangıç ve bitiş tarihlerini kontrol edin.'
    return
  }
  error.value = ''
  expanded.value = false
  const previous = manualComparison ? comparison.value : range && preceding(range)
  emit('apply', {
    category: category.value ?? undefined, format_id: format.value ?? undefined,
    generated_by: creator.value ?? undefined, source: creator.value ? 'manual' : source.value ?? undefined,
  }, range && [...range], previous && [...previous])
}

function reset() {
  preset.value = 'thirty'
  compareMode.value = 'auto'
  custom.value = periodRange('thirty', today())!
  comparison.value = preceding(custom.value)!
  category.value = format.value = creator.value = source.value = null
  apply()
}

watch(preset, key => {
  if (key === 'all') compareMode.value = 'auto'
})
onMounted(() => {
  apply()
  void load()
  store.fetchCategories().catch(() => message.error('Kategoriler yüklenemedi.'))
})
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <n-card size="small">
    <n-button v-if="narrow" block secondary :aria-expanded="expanded" aria-controls="analysis-filters"
      @click="expanded = !expanded">{{ expanded ? 'Filtreleri gizle' : 'Filtreler ve karşılaştırma' }}</n-button>
    <form v-show="!narrow || expanded" id="analysis-filters" class="filters"
      :style="{ marginTop: narrow ? '14px' : '0' }" @submit.prevent="apply">
      <label>Dönem<n-select v-model:value="preset" :options="periods" /></label>
      <template v-if="preset === 'custom'">
        <label>Başlangıç<input v-model="custom[0]" type="date" required max="9999-12-31" /></label>
        <label>Bitiş<input v-model="custom[1]" type="date" required max="9999-12-31" /></label>
      </template>
      <label>Karşılaştırma
        <n-select v-model:value="compareMode" :options="modes" />
      </label>
      <template v-if="compareMode === 'custom'">
        <label>Karşılaştırma başlangıcı<input v-model="comparison[0]" type="date" required max="9999-12-31" /></label>
        <label>Karşılaştırma bitişi<input v-model="comparison[1]" type="date" required max="9999-12-31" /></label>
      </template>
      <label>Kategori<n-select v-model:value="category" :options="categories" clearable filterable placeholder="Tüm kategoriler" /></label>
      <label>Format
        <n-select v-model:value="format" :options="formats" clearable filterable placeholder="Tüm formatlar"
          :loading="loading" :remote="remote" :reset-menu-on-options-change="batch === 1"
          @search="remote && search({ search: $event })" @scroll="scrollFormats" @update:show="openFormatMenu" />
      </label>
      <label>Kullanıcı
        <n-select v-model:value="creator" :options="creators" clearable filterable placeholder="Tüm kullanıcılar"
          :loading="creatorsLoading" @update:show="loadCreators" />
      </label>
      <label>Üretim kaynağı
        <n-select :value="creator ? 'manual' : source" :disabled="!!creator" :options="sources" clearable
          placeholder="Tüm kaynaklar" @update:value="source = $event" />
      </label>
      <div class="actions">
        <n-button @click="reset">Sıfırla</n-button>
        <n-button attr-type="submit" type="primary">Uygula</n-button>
      </div>
    </form>
    <n-alert v-if="error" type="error" style="margin-top:12px">{{ error }}</n-alert>
  </n-card>
</template>

<style scoped>
.filters { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; align-items: end; }
label { display: grid; min-width: 0; gap: 5px; font-size: 13px; font-weight: 500; }
input { min-width: 0; box-sizing: border-box; width: 100%; height: 34px; padding: 0 10px; font: inherit;
  color: var(--app-text-color); background: var(--app-surface-bg); border: 1px solid #8886; border-radius: 4px; }
.actions { display: flex; gap: 8px; justify-content: flex-end; grid-column: -3 / -1; }
@media (max-width: 1060px) { .filters { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 480px) {
  .filters { grid-template-columns: minmax(0, 1fr); }
  .actions { grid-column: auto; }
}
</style>
