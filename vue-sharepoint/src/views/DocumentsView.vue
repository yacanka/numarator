<!-- src/views/DocumentsView.vue -->
<script setup lang="ts">
import { computed, h, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import {
  NButton, NCard, NEmpty, NPagination, NSpin, NDataTable, NInput, NSelect, NSpace, NDatePicker,
  NText, NCheckbox, NModal, NDropdown, NIcon, NNumberAnimation, NTooltip, useMessage, type DataTableColumns,
} from 'naive-ui'
import { AddOutline, DownloadOutline, RefreshOutline, BrushOutline } from '@vicons/ionicons5'
import { creatorName } from '@/files/creator'
import { documentsApi, type DocumentFilters } from '@/api/documents'
import { matchesOption } from '@/components/production/optionSearch'
import { useFormatPages } from '@/composables/useFormatPages'
import { useDocumentFilters } from '@/composables/useDocumentFilters'
import { renderStatusOption, useDocumentStatuses } from '@/composables/useDocumentStatuses'
import { useNarrowScreen } from '@/composables/useNarrowScreen'
import { useFormatsStore } from '@/stores/formats'
import { documentLabel, hasRevisions } from '@/components/document/revision'
import RevisionBadge from '@/components/document/RevisionBadge.vue'
import HistoricalImport from '@/components/document/HistoricalImport.vue'
import { useAuthStore } from '@/stores/auth'
import type { GeneratedDocument } from '@/types'

const narrow = useNarrowScreen()
const message = useMessage()
const formatsStore = useFormatsStore()
const auth = useAuthStore()
const SEARCH_DEBOUNCE_MS = 300

const documents = ref<GeneratedDocument[]>([])
const loading = ref(false)
const {
  searchQuery, statusFilter, formatFilter, categoryFilter, creatorFilter, dateFrom, dateTo,
  segmentFilters, segmentFields, setSegment, selectedFormat, formatPending, reloadFormat,
  hasFilters, clearFilters, creatorOptions, creatorsLoading, loadCreators,
} = useDocumentFilters()
const importOpen = ref(false)
const exportOpen = ref(false)
const exporting = ref(false)
const exportScope = ref<'filtered' | 'all' | 'format' | 'category'>('filtered')
const exportFormat = ref<string | null>(null)
const exportCategory = ref<string | null>(null)
let exportRequest: AbortController | undefined
let historyRequest: AbortController | undefined
const exportOptions = computed(() => [
  { label: `Mevcut filtreler • ${pagination.value.itemCount} belge`, value: 'filtered' },
  { label: 'Tüm belgeler', value: 'all' },
  ...(auth.can('formats.view') ? [{ label: 'Tek format', value: 'format' }] : []),
  ...(auth.can('categories.view') ? [{ label: 'Tek kategori', value: 'category' }] : []),
])
const updatingStatusIds = ref<string[]>([])
const selectedIds = ref<Array<string | number>>([])
const selected = computed(() => documents.value.filter(row => selectedIds.value.includes(row.id)))
const bulkOpen = ref(false)
const saving = ref(false)
const bulkStatus = ref<GeneratedDocument['status']>('used')
const busy = computed(() => saving.value || loading.value || updatingStatusIds.value.length > 0)
const actions = computed(() => [
  { label: 'Numaraları kopyala', key: 'copy' },
  ...(allowedStatuses.value.length ? [{ label: 'Durumu değiştir', key: 'status' }] : []),
])
const pagination = ref({ page: 1, pageSize: 20, itemCount: 0 })
let searchDebounceTimer: ReturnType<typeof setTimeout> | undefined
let latestFetchId = 0

const { allowedStatuses, maySetStatus, documentStatusOptions, statusLabel, statusColor, refreshStatuses } = useDocumentStatuses()

const statusOptions = computed(() => [
  { label: 'Tümü', value: 'all' },
  ...documentStatusOptions.value,
])

function rowStatusOptions(row: GeneratedDocument) {
  return documentStatusOptions.value.filter(item => item.value === row.status || maySetStatus(item.value))
}

const { items: choices, remote, load, batch, loading: choicesLoading, search, openFormatMenu, scrollFormats } =
  useFormatPages(true, () => message.error('Format listesi alınamadı'))
const formatOptions = computed(() =>
  choices.value.map((format) => ({ label: `${format.code} - ${format.name}`, value: format.id }))
)
function formatFallback(value: string) {
  const item = selectedFormat.value
  return { value, label: item?.id === value ? item.code + ' - ' + item.name : value }
}

const segmentQuery = computed(() => segmentFilters.value ? JSON.stringify(segmentFilters.value) : undefined)
const segmentsUnavailable = computed(() => !!segmentFilters.value && !selectedFormat.value)

function segmentValue(key: string) {
  const code = segmentFilters.value?.[key]
  return typeof code === 'string' ? code : null
}

const categoryOptions = computed(() =>
  formatsStore.categories.map((category) => ({ label: category.name, value: category.id }))
)

const columns: DataTableColumns<GeneratedDocument> = [
  { type: 'selection', disabled: () => busy.value },
  { title: 'Numara', key: 'document_number', render: renderDocumentNumber },
  { title: 'Format', key: 'format_name', render: renderFormat },
  { title: 'Durum', key: 'status', render: renderStatus },
  { title: 'Sıra', key: 'sequence_value', width: 90, render: row => row.sequence_value ?? '—' },
  { title: 'Oluşturan', key: 'generated_by_username', render: row => creatorName(row.generated_by_username) || '—' },
  { title: 'Oluşturulma', key: 'generated_at', render: renderDate },
]

onMounted(async () => {
  if (auth.can('categories.view')) {
    formatsStore.fetchCategories().then(() => {
      if (categoryFilter.value !== null && !categoryOptions.value.some(o => o.value === categoryFilter.value)) {
        categoryFilter.value = null
      }
    }).catch(() => message.error('Format kategorileri alınamadı'))
  }
  if (auth.can('formats.view')) load()
  await fetchDocuments()
})

watch(searchQuery, () => {
  historyRequest?.abort()
  resetSelection()
  latestFetchId++
  loading.value = true
  pagination.value.page = 1
  clearSearchDebounce()
  searchDebounceTimer = setTimeout(fetchDocuments, SEARCH_DEBOUNCE_MS)
})

const listFilters = [statusFilter, formatFilter, segmentQuery, categoryFilter, creatorFilter, dateFrom, dateTo]
watch(listFilters, () => { pagination.value.page = 1 })
watch([...listFilters, formatPending], fetchDocuments)

watch(documentStatusOptions, options => {
  if (options.length && !options.some(o => o.value === statusFilter.value)) statusFilter.value = 'all'
})

onBeforeUnmount(() => {
  historyRequest?.abort()
  exportRequest?.abort()
  clearSearchDebounce()
  latestFetchId += 1
})

function clearSearchDebounce() {
  if (searchDebounceTimer === undefined) return
  clearTimeout(searchDebounceTimer)
  searchDebounceTimer = undefined
}

function currentFilters(): DocumentFilters {
  return {
    search: searchQuery.value || undefined,
    generated_by: creatorFilter.value || undefined,
    format_id: formatFilter.value || undefined,
    segment_filters: segmentQuery.value,
    category: categoryFilter.value ?? undefined,
    status: statusFilter.value === 'all' ? undefined : statusFilter.value,
    ...(dateFrom.value ? { date_from: dateFrom.value } : {}),
    ...(dateTo.value ? { date_to: dateTo.value } : {}),
  }
}

function openExport() {
  exportScope.value = 'filtered'
  exportCategory.value = categoryFilter.value
  exportFormat.value = formatFilter.value
  exportOpen.value = true
}

const exportFilters = computed(() => {
  switch (exportScope.value) {
    case 'filtered': return currentFilters()
    case 'all': return {}
    case 'format': return exportFormat.value && auth.can('formats.view') ? { format_id: exportFormat.value } : null
    case 'category': return exportCategory.value && auth.can('categories.view') ? { category: exportCategory.value } : null
  }
})

async function downloadReport() {
  if (!auth.can('documents.export') || exporting.value || !exportFilters.value) return
  exporting.value = true
  exportRequest = new AbortController()
  try {
    const { data } = await documentsApi.exportDocuments(exportFilters.value, exportRequest.signal)
    if (exportRequest.signal.aborted) return
    const link = document.createElement('a')
    link.href = URL.createObjectURL(data)
    link.download = `belgeler-${new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Istanbul' }).format(new Date())}.xlsx`
    try {
      link.click()
    } finally {
      setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    }
    exportOpen.value = false
  } catch {
    if (!exportRequest.signal.aborted) message.error('Excel raporu indirilemedi. Lütfen tekrar deneyin.')
  } finally {
    exporting.value = false
    exportRequest = undefined
  }
}

async function fetchDocuments(): Promise<void> {
  historyRequest?.abort()
  resetSelection()
  clearSearchDebounce()
  const fetchId = ++latestFetchId
  // Validate stored codes before sending them, including after a format edit.
  if (formatPending.value || segmentsUnavailable.value) {
    loading.value = formatPending.value
    documents.value = []
    pagination.value.itemCount = 0
    return
  }
  const request = new AbortController()
  historyRequest = request
  loading.value = true
  try {
    const response = await documentsApi.getDocuments({
      ...currentFilters(),
      page: pagination.value.page,
      page_size: pagination.value.pageSize,
    }, request.signal)
    if (fetchId !== latestFetchId) return
    documents.value = response.data.data
    pagination.value.itemCount = response.data.pagination.count
  } catch (err: any) {
    if (fetchId !== latestFetchId) return
    // A concurrent update can remove the filtered page entirely.
    if (err.response?.status === 404 && pagination.value.page > 1) {
      pagination.value.page = 1
      return fetchDocuments()
    }
    message.error(err.response?.data?.error?.message || 'Belge numaraları alınamadı')
  } finally {
    if (historyRequest === request) historyRequest = undefined
    if (fetchId === latestFetchId) loading.value = false
  }
}

function imported(count: number) {
  importOpen.value = false
  message.success(count + ' geçmiş belge eklendi.')
  handlePageChange(1)
}

function handlePageChange(page: number) {
  pagination.value.page = page
  fetchDocuments()
}

function handlePageSizeChange(pageSize: number) {
  pagination.value.page = 1
  pagination.value.pageSize = pageSize
  fetchDocuments()
}

function renderDocumentNumber(row: GeneratedDocument) {
  const link = h(RouterLink, { to: `/documents/${row.id}`, class: 'number', 'aria-label': documentLabel(row) }, {
    default: () => row.document_number,
  })
  if (!row.is_historical && !row.document_name && !hasRevisions(row)) return link
  return h('div', [
    link, h(RevisionBadge, { document: row }),
    row.document_name && h('div', { class: 'document-title' }, row.document_name),
    row.is_historical && h('div', { class: 'historical-source' }, 'Geçmiş belge'),
  ])
}

function renderFormat(row: GeneratedDocument) {
  return h('div', [
    h(NText, { strong: true }, { default: () => row.format_code }),
    h('br'),
    h(NText, { depth: 3, style: 'font-size: 12px' }, { default: () => row.format_name }),
  ])
}

function renderStatus(row: GeneratedDocument) {
  if (!allowedStatuses.value.length) return renderStatusOption({ label: statusLabel(row.status), color: statusColor(row.status) })
  return h(NSelect, {
    value: row.status,
    options: rowStatusOptions(row),
    renderLabel: renderStatusOption,
    'aria-label': documentLabel(row) + ' durumu',
    size: 'small',
    disabled: saving.value || loading.value || isStatusUpdating(row.id),
    loading: isStatusUpdating(row.id),
    style: 'width: 140px',
    onUpdateValue: (value) => handleStatusChange(row, value),
  })
}

function renderDate(row: GeneratedDocument) {
  if (row.is_historical) return new Date(row.generated_at).toLocaleDateString('tr-TR', { timeZone: 'Europe/Istanbul' })
  return new Date(row.generated_at).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' })
}

function isStatusUpdating(id: string) {
  return updatingStatusIds.value.includes(id)
}

async function handleStatusChange(row: GeneratedDocument, nextStatus: GeneratedDocument['status']) {
  if (!maySetStatus(nextStatus) || saving.value || row.status === nextStatus || isStatusUpdating(row.id)) return
  updatingStatusIds.value = [...updatingStatusIds.value, row.id]
  try {
    const response = await documentsApi.updateStatus(row.id, nextStatus, '', row.status)
    applyDocumentUpdate(response.data.data)
    await fetchDocuments()
    message.success('Durum güncellendi')
  } catch (err: any) {
    message.error(err.response?.data?.error?.message || 'Durum güncellenemedi')
    if (err.response?.status === 409) await Promise.all([refreshStatuses(), fetchDocuments()])
  } finally {
    updatingStatusIds.value = updatingStatusIds.value.filter((id) => id !== row.id)
  }
}

function applyDocumentUpdate(updatedDocument: GeneratedDocument) {
  const index = documents.value.findIndex((item) => item.id === updatedDocument.id)
  if (index === -1) return

  if (statusFilter.value !== 'all' && updatedDocument.status !== statusFilter.value) {
    documents.value.splice(index, 1)
    pagination.value.itemCount = Math.max(0, pagination.value.itemCount - 1)
    const lastPage = Math.max(1, Math.ceil(pagination.value.itemCount / pagination.value.pageSize))
    pagination.value.page = Math.min(pagination.value.page, lastPage)
    return
  }

  documents.value[index] = updatedDocument
}

function resetSelection() {
  selectedIds.value = []
  bulkOpen.value = false
}

function toggleRow(id: string, checked: boolean) {
  selectedIds.value = checked ? [...selectedIds.value, id] : selectedIds.value.filter(key => key !== id)
}

async function bulkAction(key: string) {
  if (busy.value || !selected.value.length) return
  if (key === 'copy') {
    const numbers = selected.value.map(row => row.document_number)
    try {
      await navigator.clipboard.writeText(numbers.join('\n'))
      message.success(`${numbers.length} numara kopyalandı.`)
    } catch {
      message.error('Panoya erişilemedi. Tarayıcı iznini kontrol edin.')
    }
    return
  }
  if (!allowedStatuses.value.length) return
  bulkStatus.value = maySetStatus('used') ? 'used' : 'cancelled'
  bulkOpen.value = true
}

async function submitBulk() {
  if (busy.value || !maySetStatus(bulkStatus.value) || !selected.value.length) return
  saving.value = true
  try {
    const result = await documentsApi.bulkStatus(selected.value, bulkStatus.value)
    result.data.data.forEach(applyDocumentUpdate)
    await fetchDocuments()
    message.success('Seçilen belgelerin durumu güncellendi.')
  } catch (err: any) {
    message.error(err.response?.data?.error?.message || 'Durumlar güncellenemedi. Listeyi yenileyin.')
    if (err.response?.status === 409) await Promise.all([refreshStatuses(), fetchDocuments()])
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div>
    <header class="documents-header">
      <div>
        <n-text tag="h1" style="margin: 0; font-size: 24px; font-weight: 600">
          Belgeler
        </n-text>
        <n-text depth="3">Oluşturulan belge numaralarını buradan takip edebilirsiniz.</n-text>
      </div>
      <div class="document-actions">
        <span class="document-total" role="status" :aria-label="'Toplam ' + pagination.itemCount.toLocaleString('tr-TR')">
          Toplam
          <strong aria-hidden="true">
            <n-number-animation :key="pagination.itemCount" :from="0" :to="pagination.itemCount"
              :duration="500" show-separator locale="tr-TR" />
          </strong>
        </span>
        <n-tooltip>
          <template #trigger>
            <n-button circle aria-label="Yenile" :disabled="saving" :loading="loading"
              @click="formatFilter ? reloadFormat() : fetchDocuments()">
              <template #icon><n-icon :component="RefreshOutline" /></template>
            </n-button>
          </template>
          Yenile
        </n-tooltip>
        <n-tooltip v-if="auth.isAdmin">
          <template #trigger>
            <n-button circle type="primary" aria-label="Belge ekle" :disabled="busy" @click="importOpen = true">
              <template #icon><n-icon :component="AddOutline" /></template>
            </n-button>
          </template>
          Belge ekle
        </n-tooltip>
        <n-tooltip v-if="auth.can('documents.export')">
          <template #trigger>
            <n-button circle type="success" secondary aria-label="Excel indir" :disabled="busy || segmentsUnavailable" @click="openExport">
              <template #icon><n-icon :component="DownloadOutline" /></template>
            </n-button>
          </template>
          Excel indir
        </n-tooltip>
      </div>
    </header>

    <n-card size="small" style="margin-bottom: 16px">
      <div class="filter-row">
        <n-input v-model:value="searchQuery" clearable placeholder="Numara veya belge adı ara" style="width: 240px" />
        <n-date-picker v-model:formatted-value="dateFrom" type="date" clearable value-format="yyyy-MM-dd"
          format="dd.MM.yyyy" placeholder="Başlangıç" style="width:160px" />
        <n-date-picker v-model:formatted-value="dateTo" type="date" clearable value-format="yyyy-MM-dd"
          format="dd.MM.yyyy" placeholder="Bitiş" style="width:160px" />
        <n-select v-model:value="statusFilter" :options="statusOptions" :render-label="renderStatusOption"
          aria-label="Duruma göre filtrele" style="width: 190px" />
        <n-select
          v-if="auth.can('categories.view')"
          v-model:value="categoryFilter"
          :options="categoryOptions"
          clearable
          filterable
          placeholder="Format kategorisi seçin"
          style="width: 240px"
        />
        <n-select
          v-if="auth.can('formats.view')"
          v-model:value="formatFilter"
          :fallback-option="formatFallback"
          :options="formatOptions"
          :remote="remote"
          :loading="choicesLoading"
          :reset-menu-on-options-change="batch === 1"
          @update:show="openFormatMenu"
          @search="remote && search({ search: $event })"
          @scroll="scrollFormats"
          clearable
          filterable
          placeholder="Format seçin"
          style="width: 280px"
        />
        <n-select
          v-for="field in segmentFields" :key="field.key" class="segment-filter"
          :value="segmentValue(field.key)" :options="field.options"
          :filter="(query, option) => matchesOption(query, String(option.label), String(option.value))"
          :aria-label="field.label" :placeholder="field.label" clearable filterable
          style="width: 240px" @update:value="setSegment(field.key, $event)"
        />
        <n-select v-model:value="creatorFilter" :options="creatorOptions" filterable
          :loading="creatorsLoading" @update:show="loadCreators" aria-label="Oluşturan"
          placeholder="Oluşturan" style="width: 220px" />
        <div class="actions">
          <n-dropdown trigger="click" :options="actions" :disabled="busy || !selected.length" @select="bulkAction">
            <n-button type="primary" :disabled="busy || !selected.length">Toplu İşlemler ({{ selected.length }})</n-button>
          </n-dropdown>
          <n-tooltip>
            <template #trigger>
              <n-button circle aria-label="Filtreleri temizle" :disabled="!hasFilters || saving" @click="clearFilters">
                <template #icon><n-icon :component="BrushOutline" /></template>
              </n-button>
            </template>
            Filtreleri temizle
          </n-tooltip>
        </div>
      </div>
    </n-card>

    <n-spin v-if="narrow" :show="loading">
      <n-empty v-if="!loading && !documents.length" description="Belge bulunamadı" />
      <n-space vertical>
        <n-checkbox v-if="documents.length" :checked="selected.length === documents.length"
          :indeterminate="selected.length > 0 && selected.length < documents.length" :disabled="busy"
          @update:checked="selectedIds = $event ? documents.map(row => row.id) : []">
          Sayfadakileri seç
        </n-checkbox>
        <n-card v-for="row in documents" :key="row.id" size="small" class="document-card">
          <n-space align="center" :wrap="false">
            <n-checkbox :aria-label="documentLabel(row) + ' seç'" :checked="selectedIds.includes(row.id)"
              :disabled="busy" @update:checked="toggleRow(row.id, $event)" />
            <div>
              <router-link class="number" :aria-label="documentLabel(row)" :to="`/documents/${row.id}`">{{ row.document_number }}</router-link>
              <revision-badge :document="row" />
              <div v-if="row.document_name" class="document-title">{{ row.document_name }}</div>
            </div>
          </n-space>
          <div>{{ row.format_code }} · {{ row.format_name }}</div>
          <div v-if="row.is_historical" class="historical-source">Geçmiş belge</div>
          <div v-else>Sıra {{ row.sequence_value ?? '—' }} · {{ creatorName(row.generated_by_username) || '—' }}</div>
          <div>{{ renderDate(row) }}</div>
          <n-select
            v-if="allowedStatuses.length"
            :aria-label="documentLabel(row) + ' durumu'" :value="row.status"
            :options="rowStatusOptions(row)" :render-label="renderStatusOption" :disabled="saving || loading || isStatusUpdating(row.id)"
            :loading="isStatusUpdating(row.id)" style="margin-top: 12px"
            @update:value="handleStatusChange(row, $event)"
          />
          <div v-else class="status-label" :style="{ '--status-color': statusColor(row.status) }">{{ statusLabel(row.status) }}</div>
        </n-card>
        <n-pagination v-if="pagination.itemCount > pagination.pageSize"
          :page="pagination.page" :page-size="pagination.pageSize" :item-count="pagination.itemCount"
          :page-slot="5" @update:page="handlePageChange" />
      </n-space>
    </n-spin>
    <n-card v-else>
      <n-data-table
        remote
        v-model:checked-row-keys="selectedIds"
        :row-key="row => row.id"
        :columns="columns"
        :data="documents"
        :loading="loading"
        :pagination="{
          page: pagination.page,
          pageSize: pagination.pageSize,
          itemCount: pagination.itemCount,
          showSizePicker: true,
          pageSizes: [10, 20, 50, 100],
          onChange: handlePageChange,
          onUpdatePageSize: handlePageSizeChange,
        }"
      />
    </n-card>
    <n-modal v-if="auth.can('documents.export')" v-model:show="exportOpen" preset="card" title="Excel raporu"
      style="width: min(440px, calc(100vw - 32px))" :closable="!exporting"
      :mask-closable="!exporting" :close-on-esc="!exporting">
      <n-space vertical :size="16">
        <n-select v-model:value="exportScope" :options="exportOptions" :disabled="exporting" aria-label="Rapor kapsamı" />
        <n-select v-if="exportScope === 'category'" v-model:value="exportCategory" :options="categoryOptions"
          filterable placeholder="Kategori seçin" aria-label="Rapor kategorisi" :disabled="exporting" />
        <n-select v-if="exportScope === 'format'" v-model:value="exportFormat" :options="formatOptions"
          filterable placeholder="Format seçin" aria-label="Rapor formatı" :disabled="exporting"
          :remote="remote" :loading="choicesLoading" :reset-menu-on-options-change="batch === 1"
          @update:show="openFormatMenu" @search="remote && search({ search: $event })" @scroll="scrollFormats" />
        <n-text depth="3">
          {{ exportScope === 'filtered'
            ? 'Filtrelere uyan tüm sayfalar rapora dahil edilir.'
            : 'Rapor yalnızca burada seçtiğiniz kapsamı kullanır. Liste filtreleri uygulanmaz.' }}
        </n-text>
        <n-space justify="end">
          <n-button :disabled="exporting" @click="exportOpen = false">Vazgeç</n-button>
          <n-button type="primary" :loading="exporting" :disabled="!exportFilters" @click="downloadReport">
            Raporu indir (.xlsx)
          </n-button>
        </n-space>
      </n-space>
    </n-modal>
    <n-modal v-model:show="bulkOpen" preset="card" title="Toplu durum değişikliği"
      style="width: min(440px, calc(100vw - 32px))" :closable="!saving" :mask-closable="!saving" :close-on-esc="!saving">
      <n-space vertical>
        <n-select v-model:value="bulkStatus" :options="allowedStatuses" :render-label="renderStatusOption"
          :disabled="saving" aria-label="Yeni durum" />
        <div>{{ selected.length }} belgenin durumu “{{ statusLabel(bulkStatus) }}” olacak.</div>
        <n-space justify="end">
          <n-button :disabled="saving" @click="bulkOpen = false">Vazgeç</n-button>
          <n-button type="primary" :loading="saving" @click="submitBulk">Onayla</n-button>
        </n-space>
      </n-space>
    </n-modal>
  </div>
  <HistoricalImport v-if="auth.isAdmin && importOpen" @close="importOpen = false" @saved="imported" />
</template>

<style scoped>
.documents-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  margin-bottom: 24px;
}
.document-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
:deep(.document-title) { overflow-wrap: anywhere; font-size: 13px; margin-top: 2px; }
.historical-source { font-size: 12px; color: var(--n-text-color-3, inherit); }
.actions { flex: 1 1 auto; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.document-card { overflow-wrap: anywhere; }
:deep(.number) { font: 700 16px monospace; white-space: pre-wrap; overflow-wrap: anywhere; color: inherit; text-decoration: none; }
:deep(.number:hover) { color: #2080f0; }
:deep(.number:focus-visible) { outline: 2px solid currentColor; outline-offset: 3px; }
.document-total { display: inline-flex; align-items: baseline; gap: 8px; margin-right: 6px; white-space: nowrap; }
.document-total strong { font-size: 22px; font-variant-numeric: tabular-nums; }
</style>
