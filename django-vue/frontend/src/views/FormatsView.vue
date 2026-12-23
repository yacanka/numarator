<!-- src/views/FormatsView.vue -->
<script setup lang="ts">
import { ref, onMounted, computed, h, watch } from 'vue'
import { useRouter } from 'vue-router'
import {
  NCard, NButton, NSpace, NText, NInput, NSelect,
  NTag, NEmpty, NSpin, NGrid, NGi, NIcon,
  NDropdown, NPopconfirm, useMessage, NTabs, NTab,
  NBadge, NPagination,
} from 'naive-ui'
import {
  AddOutline, SearchOutline, FilterOutline,
  CreateOutline, CopyOutline, TrashOutline,
  PlayOutline, EllipsisHorizontalOutline, ReorderThreeOutline,
} from '@vicons/ionicons5'
import { batchSize, useFormatPages } from '@/composables/useFormatPages'
import { useFormatsStore } from '@/stores/formats'
import { useAuthStore } from '@/stores/auth'
import type { DocumentFormat } from '@/types'
import GenerateModal from '@/components/document/GenerateModal.vue'
import FormatOrderEditor from '@/components/format/FormatOrderEditor.vue'

const router = useRouter()
const message = useMessage()
const store = useFormatsStore()
const auth = useAuthStore()

const searchQuery = ref('')
const allFilterValue = 'all'
const statusFilter = ref(allFilterValue)
const categoryFilter = ref<number | typeof allFilterValue>(allFilterValue)
const generateModalLoading = ref(false)
const showGenerateModal = ref(false)
const selectedFormat = ref<DocumentFormat | null>(null)
const ordering = ref(false)

const statusOptions = [
  { label: 'Tümü', value: allFilterValue },
  { label: 'Aktif', value: 'active' },
  { label: 'Taslak', value: 'draft' },
  { label: 'Kullanım Dışı', value: 'deprecated' },
]

const categoryOptions = computed(() => [
  { label: 'Tüm Kategoriler', value: allFilterValue },
  ...store.categories.map((c) => ({ label: c.name, value: c.id })),
])

const { items, remote, batch, total, loading, load, search } =
  useFormatPages(false, () => message.error('Format listesi alınamadı'))

onMounted(async () => {
  if (auth.can('categories.view')) store.fetchCategories().catch(() => message.error('Format kategorileri alınamadı'))
  await handleGenerated()
})

function filters() {
  return {
    search: searchQuery.value || undefined,
    status: statusFilter.value === allFilterValue ? undefined : statusFilter.value,
    category: categoryFilter.value === allFilterValue ? undefined : categoryFilter.value,
  }
}

const filteredFormats = computed(() => {
  if (remote.value) return items.value
  return items.value.filter((f) => {
    if (searchQuery.value) {
      const q = searchQuery.value.toLowerCase()
      if (!f.name.toLowerCase().includes(q) && !f.code.toLowerCase().includes(q)) {
        return false
      }
    }
    if (statusFilter.value !== allFilterValue && f.status !== statusFilter.value) return false
    if (categoryFilter.value !== allFilterValue && f.category !== categoryFilter.value) return false
    return true
  })
})

const page = ref(1)
const pageSize = 20
const resultCount = computed(() => remote.value ? total.value : filteredFormats.value.length)
const visibleFormats = computed(() => {
  const start = (page.value - 1) * pageSize - (batch.value - 1) * batchSize
  return start < 0 ? [] : filteredFormats.value.slice(start, start + pageSize)
})

function changePage(next: number) {
  if (loading.value) return
  page.value = next
  const target = Math.ceil(next * pageSize / batchSize)
  if (remote.value && target !== batch.value) load(filters(), target)
}

watch([searchQuery, categoryFilter, statusFilter], () => {
  page.value = 1
  if (remote.value) search(filters())
})

function getStatusTag(status: string) {
  const map: Record<string, { type: any; label: string }> = {
    active: { type: 'success', label: 'Aktif' },
    draft: { type: 'default', label: 'Taslak' },
    deprecated: { type: 'warning', label: 'Kullanım Dışı' },
    archived: { type: 'error', label: 'Arşivlendi' },
  }
  return map[status] || { type: 'default', label: status }
}

async function openGenerate(format: DocumentFormat) {
  generateModalLoading.value = true
  selectedFormat.value = format

  try {
    selectedFormat.value = await store.fetchFormat(format.id)
    showGenerateModal.value = true
  } catch (err: any) {
    message.error(err.response?.data?.error?.message || 'Format detayları alınamadı')
  } finally {
    generateModalLoading.value = false
  }
}

function closeGenerateModal(value: boolean) {
  showGenerateModal.value = value
}

async function handleGenerated() {
  const wasRemote = remote.value
  const target = Math.ceil(page.value * pageSize / batchSize)
  await load(wasRemote ? filters() : {}, wasRemote ? target : 1)
  // A newly enlarged catalog may need a server query for an existing local filter.
  if (!wasRemote && remote.value && Object.values(filters()).some(Boolean)) {
    await load(filters(), Math.ceil(page.value * pageSize / batchSize))
  }
  page.value = Math.min(page.value, Math.max(1, Math.ceil(resultCount.value / pageSize)))
}

function getFormatActions(format: DocumentFormat) {
  return [
    {
      label: 'Düzenle',
      key: 'edit',
      icon: () => h(NIcon, null, { default: () => h(CreateOutline) }),
    },
    {
      label: 'Kopyala',
      key: 'duplicate',
      icon: () => h(NIcon, null, { default: () => h(CopyOutline) }),
    },
    format.status === 'active'
      ? { label: 'Devre Dışı Bırak', key: 'deactivate' }
      : { label: 'Aktifleştir', key: 'activate' },
    {
      label: 'Sil',
      key: 'delete',
      props: { style: { color: 'red' } },
    },
  ].filter(action => {
    const grant = { edit: 'edit', duplicate: 'create', delete: 'delete' }[action.key] || 'activate'
    return auth.can('formats.' + grant)
  })
}

async function handleFormatAction(key: string, format: DocumentFormat) {
  if (key === 'edit') return router.push(`/formats/${format.id}/edit`)
  try {
    switch (key) {
      case 'duplicate':
        await store.duplicateFormat(format.id)
        message.success('Format kopyalandı')
        break
      case 'activate':
        await store.activateFormat(format.id)
        message.success('Format aktifleştirildi')
        break
      case 'deactivate':
        await store.deactivateFormat(format.id)
        message.success('Format devre dışı bırakıldı')
        break
      case 'delete':
        await store.deleteFormat(format.id)
        message.success('Format silindi')
        break
      default:
        return
    }
  } catch (err: any) {
    message.error(err.response?.data?.error?.message || 'Format işlemi başarısız oldu')
    return
  }

  // Removing the final row of a batch makes that API page invalid (HTTP 404).
  const leavesResults = key === 'delete' || (key !== 'duplicate' && statusFilter.value !== allFilterValue)
  if (leavesResults && batch.value > 1 && items.value.length === 1 && items.value[0].id === format.id) {
    changePage(page.value - 1)
    return
  }
  await handleGenerated()
}

</script>

<template>
  <format-order-editor v-if="ordering && auth.can('formats.edit')" :initial-page="page"
    @cancel="ordering = false" @saved="ordering = false; handleGenerated()" />
  <div v-else>
    <!-- Header -->
    <n-space align="center" justify="space-between" style="margin-bottom: 24px">
      <div>
        <n-text depth="3">
          <template v-if="remote">{{ total }} format bulundu</template>
          <template v-else>{{ items.length }} format tanımlanmış, {{ items.filter(item => item.status === 'active').length }} aktif</template>
        </n-text>
      </div>
      <n-space>
        <n-button v-if="auth.can('formats.edit')" :disabled="loading" @click="ordering = true">
          <template #icon><n-icon :component="ReorderThreeOutline" /></template>
          Sırayı düzenle
        </n-button>
        <n-button v-if="auth.can('formats.create')" type="primary" @click="router.push('/formats/new')">
          <template #icon><n-icon :component="AddOutline" /></template>
          Yeni Format
        </n-button>
      </n-space>
    </n-space>

    <!-- Filters -->
    <n-card style="margin-bottom: 16px" size="small">
      <div class="filter-row">
        <n-input
          v-model:value="searchQuery"
          placeholder="Format ara..."
          clearable
          style="width: 240px"
        >
          <template #prefix>
            <n-icon :component="SearchOutline" />
          </template>
        </n-input>

        <n-select
          v-model:value="statusFilter"
          :options="statusOptions"
          style="width: 160px"
          placeholder="Durum"
        />

        <n-select
          v-if="auth.can('categories.view')"
          v-model:value="categoryFilter"
          :options="categoryOptions"
          style="width: 200px"
          placeholder="Kategori"
        />
      </div>
    </n-card>

    <!-- Formats Grid -->
    <n-spin :show="loading">
      <template v-if="resultCount">
        <n-grid :cols="3" :x-gap="16" :y-gap="16" responsive="screen" :item-responsive="true">
          <n-gi
            v-for="format in visibleFormats"
            :key="format.id"
            span="3 m:3 l:1"
          >
            <n-card
              size="small"
              hoverable
              class="format-card"
            >
              <template #header>
                <n-space align="center" justify="space-between">
                  <n-space align="center" size="small">
                    <n-tag
                      :type="getStatusTag(format.status).type"
                      size="tiny"
                    >
                      {{ getStatusTag(format.status).label }}
                    </n-tag>
                    <n-text
                      strong
                      style="font-family: monospace; font-size: 12px; color: var(--n-text-color)"
                    >
                      {{ format.code }}
                    </n-text>
                  </n-space>

                  <n-dropdown
                    v-if="getFormatActions(format).length"
                    :options="getFormatActions(format)"
                    @select="(key: string) => handleFormatAction(key, format)"
                    trigger="click"
                  >
                    <n-button text size="small">
                      <template #icon>
                        <n-icon :component="EllipsisHorizontalOutline" />
                      </template>
                    </n-button>
                  </n-dropdown>
                </n-space>
              </template>

              <!-- Format Name -->
              <n-text strong style="font-size: 15px; display: block; margin-bottom: 6px">
                {{ format.name }}
              </n-text>

              <div class="format-category">
                <i v-if="format.category_name" aria-hidden="true" :style="{ backgroundColor: format.category_color }" />
                <small>{{ format.category_name || 'Kategorisiz' }}</small>
              </div>

              <n-text depth="3" style="font-size: 12px; display: block; margin-bottom: 12px">
                {{ format.description || 'Açıklama yok' }}
              </n-text>

              <!-- Preview -->
              <div class="format-preview-box">
                {{ format.preview || '...' }}
              </div>

              <!-- Stats -->
              <n-space style="margin-top: 12px" size="small">
                <n-text depth="3" style="font-size: 12px">
                  📊 {{ format.total_generated?.toLocaleString() || 0 }} belge
                </n-text>
                <n-text depth="3" style="font-size: 12px">
                  🔄 {{ format.sequence_reset_period }}
                </n-text>
              </n-space>

              <!-- Actions -->
              <n-space style="margin-top: 12px">
                <n-button
                  v-if="auth.can('numbers.generate')"
                  size="small"
                  type="primary"
                  :disabled="format.status !== 'active' || generateModalLoading"
                  :loading="generateModalLoading && selectedFormat?.id === format.id"
                  @click="openGenerate(format)"
                >
                  <template #icon><n-icon :component="PlayOutline" /></template>
                  Oluştur
                </n-button>
                <n-button
                  v-if="auth.can('formats.edit')"
                  size="small"
                  @click="router.push(`/formats/${format.id}/edit`)"
                >
                  <template #icon><n-icon :component="CreateOutline" /></template>
                  Düzenle
                </n-button>
              </n-space>
            </n-card>
          </n-gi>
        </n-grid>
        <n-pagination v-if="resultCount > pageSize" :page="page" :disabled="loading" @update:page="changePage"
          :page-size="pageSize" :item-count="resultCount" :page-slot="5" style="margin-top: 16px" />
      </template>

      <n-empty
        v-else
        description="Format bulunamadı"
        style="padding: 60px"
      >
        <template #extra>
          <n-button
            v-if="auth.can('formats.create')"
            type="primary"
            @click="router.push('/formats/new')"
          >
            İlk Formatı Oluştur
          </n-button>
        </template>
      </n-empty>
    </n-spin>

    <!-- Generate Modal -->
    <generate-modal :can-view-documents="auth.can('documents.view')"
      :can-generate-bulk="auth.can('numbers.bulk_generate')"
      v-if="selectedFormat"
      :format="selectedFormat"
      :show="showGenerateModal"
      @update:show="closeGenerateModal"
      @generated="handleGenerated"
    />
  </div>
</template>

<style scoped>
.format-card {
  transition: transform 0.2s;
}

.format-card:hover {
  transform: translateY(-2px);
}

.format-category {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
  overflow-wrap: anywhere;
}

.format-category i {
  flex: 0 0 8px;
  height: 8px;
  border-radius: 50%;
  background: currentColor;
}

.format-preview-box {
  background: var(--n-border-color);
  color: var(--n-text-color);
  font-family: 'Courier New', monospace;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 2px;
  padding: 10px 14px;
  border-radius: 6px;
  word-break: break-all;
  min-height: 40px;
}
</style>
