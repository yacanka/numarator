<!-- src/views/FormatBuilderView.vue -->
<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import {
  NCard, NSpace, NGrid, NGi, NButton, NInput, NForm,
  NFormItem, NSelect, NTag, NText, NDivider, NModal,
  NIcon, NSpin, NAlert, NInputNumber, NDynamicInput, useMessage, type SelectOption,
} from 'naive-ui'
import { SaveOutline, PlayOutline, ArrowBackOutline, CopyOutline, TrashOutline, CreateOutline, AddOutline } from '@vicons/ionicons5'
import { useAuthStore } from '@/stores/auth'
import { useFormatsStore } from '@/stores/formats'
import { lengthBounds } from '@/engine/segmentRules'
import { editableSegment, useFormatGuard } from '@/composables/useFormatGuard'
import { optionsError } from '@/composables/useSavedLists'
import GenerateModal from '@/components/document/GenerateModal.vue'
import SegmentPalette from '@/components/format/SegmentPalette.vue'
import SegmentEditor from '@/components/format/SegmentEditor.vue'
import FormatPreview from '@/components/format/FormatPreview.vue'
import type { SegmentConfig, DocumentFormat, GeneratedDocument, ResetPeriod, FormatStatus, SegmentType } from '@/types'

const router = useRouter()
const route = useRoute()
const message = useMessage()
const store = useFormatsStore()
const auth = useAuthStore()

const isEdit = computed(() => Boolean(route.params.id))
const loading = ref(false)
const saving = ref(false)
const savingCategory = ref(false)
const savedFormat = ref<DocumentFormat | null>(null)
const showGenerateModal = ref(false)
const generating = ref(false)
const generatedNumber = ref('')
const formRef = ref()
const form = ref<Partial<DocumentFormat>>(createEmptyFormat())
const segments = ref<SegmentConfig[]>([])
const editingSegmentIndex = ref<number | null>(null)
const editor = ref<InstanceType<typeof SegmentEditor> | null>(null)
const categorySearch = ref('')
const categoriesReady = ref(false)
let latestFormatLoad = 0

const draft = computed(() => JSON.stringify({
  ...form.value, segments_config: segments.value.map(editableSegment),
}))
const savedDraft = ref(draft.value)
const dirty = computed(() => draft.value !== savedDraft.value || !!editor.value?.dirty)
const { confirmDiscard } = useFormatGuard(computed(() => auth.isAuthenticated && dirty.value))

const statusOptions = [
  { label: 'Taslak', value: 'draft' },
  { label: 'Aktif', value: 'active' },
  { label: 'Kullanım Dışı', value: 'deprecated' },
]

const groupingLocked = computed(() => (savedFormat.value?.total_generated ?? 0) > 0)
const grouped = (s: SegmentConfig) => s.type === 'select' && s.config.group_sequence === true
const groupingKeys = (items: SegmentConfig[]) => items.filter(grouped).map(s => s.config.key).sort().join(',')

function removalLocked(segment: SegmentConfig) {
  if (!groupingLocked.value) return false
  if (grouped(segment)) return true
  return segment.type === 'sequence' && segments.value.some(grouped) &&
    segments.value.filter(s => s.type === 'sequence').length === 1
}

function recordGeneration(documents: GeneratedDocument[]) {
  if (savedFormat.value) savedFormat.value.total_generated += documents.length
}

const periodHint = computed(() => {
  const period = form.value.sequence_reset_period || 'never'
  if (period === 'never' || !segments.value.some(s => s.type === 'sequence')) return ''
  const dates = new Set(segments.value.filter(s => s.type === 'date')
    .map(({ config: { format = 'YYYY' } }) => format))
  const full = dates.has('YYYYMMDD') || dates.has('DDMMYYYY')
  const year = full || dates.has('YYYYMM') || dates.has('YYYY') || dates.has('YY')
  const month = full || dates.has('YYYYMM') || dates.has('MM')
  const day = full || dates.has('DD')
  const week = dates.has('IYYYWW') || (dates.has('IYYY') && dates.has('WW'))
  if (year && month && day) return ''
  switch (period) {
    case 'yearly': return year ? '' : 'Yıllık sıfırlama için yıl ekleyin (YYYY veya YY).'
    case 'quarterly': return year && (month || dates.has('Q')) ? '' : 'Yıl ve çeyrek (YYYY + Q) veya yıl ve ay ekleyin.'
    case 'monthly': return year && month ? '' : 'Yıl ve ay ekleyin (YYYYMM).'
    case 'weekly': return week ? '' : 'ISO hafta yılı ve hafta (IYYYWW) veya tam tarih ekleyin.'
    case 'daily': return 'Yıl, ay ve gün ekleyin (YYYYMMDD).'
  }
})

const resetPeriodOptions = [
  { label: 'Hiçbir Zaman', value: 'never' },
  { label: 'Günlük', value: 'daily' },
  { label: 'Haftalık', value: 'weekly' },
  { label: 'Aylık', value: 'monthly' },
  { label: 'Çeyreklik', value: 'quarterly' },
  { label: 'Yıllık', value: 'yearly' },
]

const categoryOptions = computed(() =>
  store.categories.map(category => ({ label: category.name, value: category.id, code: category.code }))
)

function matchesCategory(query: string, option: SelectOption) {
  const name = query.trim()
  return String(option.label).toLocaleLowerCase('tr').includes(name.toLocaleLowerCase('tr')) ||
    option.code === buildCategoryCode(name)
}

const canCreateCategory = computed(() => {
  const name = categorySearch.value.trim()
  return auth.can('categories.manage') && categoriesReady.value && !savingCategory.value && !saving.value &&
    !loading.value && !!name && !categoryOptions.value.some(option => matchesCategory(name, option))
})

function leaveCategoryField(event: FocusEvent) {
  // Keep the search while focus moves from the dropdown to the add button.
  if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) categorySearch.value = ''
}

const formRules = {
  code: [
    { required: true, message: 'Kod gereklidir' },
    { pattern: /^[A-Z0-9_]+$/, message: 'Sadece büyük harf, rakam ve alt çizgi' },
    { min: 2, max: 50, message: '2-50 karakter' },
  ],
  name: [{ required: true, message: 'İsim gereklidir' }],
}

onMounted(loadReferenceData)
onBeforeUnmount(() => { latestFormatLoad += 1 })

watch(
  () => route.params.id,
  () => loadFormat(),
  { immediate: true, flush: 'sync' }
)

function createEmptyFormat(): Partial<DocumentFormat> {
  return {
    code: '',
    name: '',
    description: '',
    status: 'draft' as FormatStatus,
    category: null,
    segments_config: [],
    sequence_reset_period: 'never' as ResetPeriod,
    sequence_start: 1,
    sequence_step: 1,
    validation_regex: '',
    tags: [],
  }
}

async function loadReferenceData() {
  await Promise.all([
    store.fetchCategories().then(() => { categoriesReady.value = true }),
    store.fetchSegmentTypes(),
  ])
}

async function loadFormat() {
  const loadId = ++latestFormatLoad
  const formatId = route.params.id as string | undefined
  generatedNumber.value = ''
  closeSegmentEditor()
  resetBuilder()

  if (!formatId) {
    loading.value = false
    return
  }

  loading.value = true
  try {
    const loadedFormat = await store.fetchFormat(formatId)
    if (loadId === latestFormatLoad) applyLoadedFormat(loadedFormat)
  } catch (err: any) {
    if (loadId === latestFormatLoad) {
      message.error(err.response?.data?.error?.message || 'Format detayları alınamadı')
    }
  } finally {
    if (loadId === latestFormatLoad) loading.value = false
  }
}

function applyLoadedFormat(loadedFormat: DocumentFormat) {
  savedFormat.value = loadedFormat
  form.value = { ...createEmptyFormat(), ...loadedFormat }
  segments.value = sortSegments(loadedFormat.segments_config || [])
  savedDraft.value = draft.value
}

function resetBuilder() {
  saving.value = false
  savingCategory.value = false
  generating.value = false
  categorySearch.value = ''
  savedFormat.value = null
  showGenerateModal.value = false
  form.value = createEmptyFormat()
  segments.value = []
  savedDraft.value = draft.value
}

function sortSegments(items: SegmentConfig[]): SegmentConfig[] {
  return items
    .map((segment) => ({ ...segment, config: { ...(segment.config || {}) } }))
    .sort((left, right) => (left.order ?? 0) - (right.order ?? 0))
    .map((segment, index) => ({ ...segment, order: index }))
}

function addSegment(segmentType: string) {
  if (segments.value.length >= 20) {
    message.warning('En fazla 20 segment ekleyebilirsiniz.')
    return
  }
  const config = createDefaultSegmentConfig(segmentType)
  if (segmentType === 'select') {
    const used = new Set(segments.value.map(s => s.config.key))
    for (let suffix = 2; used.has(config.key); suffix++) config.key = 'birim' + suffix
  }
  segments.value.push({
    type: segmentType as SegmentType,
    config,
    order: segments.value.length,
    label: store.segmentTypes.find((segment) => segment.type === segmentType)?.label || segmentType,
  })
}

function createDefaultSegmentConfig(segmentType: string): Record<string, any> {
  const defaultConfigs: Record<string, Record<string, any>> = {
    static: { value: 'DOC' },
    date: { format: 'YYYY' },
    sequence: { padding: 4, start: 1, step: 1 },
    select: { key: 'birim', options: [] },
    user_code: {},
    random: { length: 6, char_types: [] },
    checksum: { algorithm: 'mod10' },
    context: { key: 'department', default: 'GEN', min_length: 1, max_length: 10, char_types: [] },
    separator: { value: '-' },
  }
  return { ...(defaultConfigs[segmentType] || {}) }
}

function editSegment(index: number) {
  editingSegmentIndex.value = index
}

const segmentRows = computed<SegmentConfig[]>({
  get: () => segments.value,
  set(items) {
    items.forEach((segment, index) => (segment.order = index))
    segments.value = items
  },
})

function updateSegment(index: number, updated: SegmentConfig) {
  segments.value[index] = { ...updated, order: index }
  closeSegmentEditor()
}

function closeSegmentEditor() {
  editingSegmentIndex.value = null
}

async function requestSegmentClose() {
  const current = editor.value
  if (current?.savingList) return
  if (current?.dirty && !await confirmDiscard(true)) return
  if (current === editor.value) closeSegmentEditor()
}

async function handleCreateCategory() {
  if (!canCreateCategory.value) return
  const name = categorySearch.value.trim()

  const loadId = latestFormatLoad
  savingCategory.value = true
  try {
    const category = await store.createCategory({ name, code: buildCategoryCode(name) })
    if (loadId !== latestFormatLoad) return
    form.value.category = category.id
    categorySearch.value = ''
    message.success('Kategori oluşturuldu')
  } catch (err: any) {
    if (loadId === latestFormatLoad) message.error(err.response?.data?.error?.message || 'Kategori oluşturulamadı')
  } finally {
    if (loadId === latestFormatLoad) savingCategory.value = false
  }
}

function buildCategoryCode(name: string) {
  const asciiName = name.replace(/ı/g, 'i').replace(/İ/g, 'I')
  const normalized = asciiName.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  const code = normalized.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '')
  return code || 'CATEGORY'
}

async function handleSave() {
  if (saving.value || savingCategory.value || loading.value || (isEdit.value && !savedFormat.value)) return
  const loadId = latestFormatLoad
  saving.value = true
  try {
    if (!(await validateBeforeSave()) || loadId !== latestFormatLoad) return
    const data = { ...form.value, segments_config: segments.value }
    if (!auth.can('formats.activate')) delete data.status
    await saveFormat(data, loadId)
  } catch (err: any) {
    if (loadId === latestFormatLoad) message.error(err.response?.data?.error?.message || 'Kaydetme hatası')
  } finally {
    if (loadId === latestFormatLoad) saving.value = false
  }
}

async function validateBeforeSave(): Promise<boolean> {
  const loadId = latestFormatLoad
  try {
    await formRef.value?.validate()
  } catch {
    if (loadId === latestFormatLoad) message.error('Formu kontrol edin')
    return false
  }

  if (loadId !== latestFormatLoad) return false
  if (segments.value.some(grouped) && !segments.value.some(s => s.type === 'sequence')) {
    message.error('Gruplandırma için sıra numarası ekleyin.')
    return false
  }
  if (periodHint.value) {
    message.error(periodHint.value)
    return false
  }
  const invalidList = segments.value.findIndex(s => s.type === 'select' && optionsError(s.config.options))
  if (invalidList >= 0) {
    message.error(`${invalidList + 1}. segmentteki seçim listesini kontrol edin.`)
    editSegment(invalidList)
    return false
  }
  const keys = segments.value.filter(s => ['context', 'select'].includes(s.type)).map(s => s.config.key)
  if (segments.value.some(s => s.type === 'select' && keys.indexOf(s.config.key) !== keys.lastIndexOf(s.config.key))) {
    message.error('Her seçim listesine farklı bir anahtar verin.')
    return false
  }
  if (segments.value.length > 0) return true
  message.error('En az bir segment ekleyin')
  return false
}

async function saveFormat(data: Partial<DocumentFormat>, loadId: number) {
  if (isEdit.value) {
    const updated = await store.updateFormat(route.params.id as string, data)
    if (loadId !== latestFormatLoad) return
    applyLoadedFormat(updated)
    message.success('Format güncellendi')
  } else {
    await store.createFormat(data)
    if (loadId !== latestFormatLoad) return
    savedDraft.value = draft.value
    message.success('Format oluşturuldu')
  }
  await router.replace('/formats')
}

async function handleGenerate() {
  if (generating.value) return
  if (!savedFormat.value || savedFormat.value.id !== route.params.id) {
    message.warning('Önce formatı kaydedin')
    return
  }

  if (groupingKeys(segments.value) !== groupingKeys(savedFormat.value.segments_config ?? [])) {
    message.warning('Üretimden önce sayaç gruplandırmasını kaydedin.')
    return
  }
  if (savedFormat.value.segments_config?.some(segment => ['context', 'select'].includes(segment.type))) {
    showGenerateModal.value = true
    return
  }

  const loadId = latestFormatLoad
  generating.value = true
  try {
    const result = await store.generateNumber(savedFormat.value.id, {
      context_data: {}, expected_revision: savedFormat.value.revision,
    })
    if (loadId !== latestFormatLoad) return
    recordGeneration([result])
    generatedNumber.value = result.document_number
    message.success('Numara oluşturuldu!')
  } catch (err: any) {
    if (loadId === latestFormatLoad) message.error(err.response?.data?.error?.message || 'Oluşturma hatası')
  } finally {
    if (loadId === latestFormatLoad) generating.value = false
  }
}

async function copyToClipboard() {
  if (!generatedNumber.value) return
  await navigator.clipboard.writeText(generatedNumber.value)
  message.success('Kopyalandı!')
}

function handleBack() {
  router.push('/formats')
}
</script>

<template>
  <div>
    <n-spin :show="loading" :inert="saving || loading || undefined">
      <n-space align="center" justify="space-between" style="margin-bottom: 24px">
        <n-space align="center">
          <n-button text aria-label="Formatlara dön" @click="handleBack">
            <template #icon><n-icon :component="ArrowBackOutline" /></template>
          </n-button>
          <n-text tag="h1" style="margin: 0; font-size: 20px; font-weight: 600">
            {{ isEdit ? 'Format Düzenle' : 'Yeni Format Oluştur' }}
          </n-text>
          <n-tag v-if="form.status" :type="form.status === 'active' ? 'success' : 'default'">
            {{ statusOptions.find((status) => status.value === form.status)?.label }}
          </n-tag>
        </n-space>

        <n-space>
          <n-button v-if="auth.can('numbers.generate')" :loading="generating" :disabled="!savedFormat" secondary @click="handleGenerate">
            <template #icon><n-icon :component="PlayOutline" /></template>
            Test Et
          </n-button>
          <n-button type="primary" :loading="saving" :disabled="loading || savingCategory || (isEdit && !savedFormat)" @click="handleSave">
            <template #icon><n-icon :component="SaveOutline" /></template>
            Kaydet
          </n-button>
        </n-space>
      </n-space>

      <n-alert
        v-if="generatedNumber"
        type="success"
        style="margin-bottom: 20px"
        closable
        @close="generatedNumber = ''"
      >
        <template #header>
          <n-space align="center">
            <n-text>Oluşturulan Numara:</n-text>
            <n-text strong style="font-family: monospace; font-size: 18px; letter-spacing: 2px">
              {{ generatedNumber }}
            </n-text>
            <n-button text size="small" @click="copyToClipboard">
              <template #icon><n-icon :component="CopyOutline" /></template>
              Kopyala
            </n-button>
          </n-space>
        </template>
      </n-alert>

      <n-grid :cols="3" :x-gap="20" :y-gap="20" responsive="screen" :item-responsive="true">
        <n-gi span="3 l:1">
          <n-card title="Format Bilgileri" size="small">
            <n-form ref="formRef" :model="form" :rules="formRules" label-placement="top" size="small">
              <n-form-item label="Format Kodu" path="code">
                <n-input
                  v-model:value="form.code"
                  placeholder="INVOICE_2024"
                  :input-props="{ style: 'font-family: monospace; text-transform: uppercase' }"
                  @input="(value: string) => form.code = value.toUpperCase()"
                />
              </n-form-item>

              <n-form-item label="Format Adı" path="name">
                <n-input v-model:value="form.name" placeholder="Fatura Numarası" />
              </n-form-item>

              <n-form-item label="Açıklama">
                <n-input v-model:value="form.description" type="textarea" :rows="2" placeholder="Format hakkında açıklama" />
              </n-form-item>

              <n-form-item label="Kategori">
                <div class="category-field" @focusout="leaveCategoryField" @keydown.esc="categorySearch = ''">
                  <!-- Reset the select's internal search even when reopened before the close animation ends. -->
                  <n-select
                    :key="categoryOptions.length"
                    v-model:value="form.category"
                    :options="categoryOptions"
                    :filter="matchesCategory"
                    :disabled="savingCategory"
                    :input-props="{ 'aria-label': 'Kategori ara' }"
                    clearable filterable
                    placeholder="Kategori seçin"
                    @search="categorySearch = $event"
                    @update:value="categorySearch = ''"
                    @update:show="open => { if (open) categorySearch = '' }"
                    @keydown.enter="!$event.isComposing && handleCreateCategory()"
                  />
                  <n-button
                    v-if="auth.can('categories.manage')"
                    type="primary" secondary
                    aria-label="Kategori ekle" title="Kategori ekle"
                    :loading="savingCategory"
                    :disabled="!canCreateCategory"
                    @mousedown.prevent
                    @click="handleCreateCategory"
                  >
                    <template #icon><n-icon :component="AddOutline" /></template>
                  </n-button>
                </div>
              </n-form-item>

              <n-form-item label="Durum">
                <n-select v-model:value="form.status" :disabled="!auth.can('formats.activate')" :options="statusOptions" />
              </n-form-item>

              <n-divider>Sıra Numarası Ayarları</n-divider>

              <n-form-item label="Sıfırlama Periyodu">
                <n-select v-model:value="form.sequence_reset_period" :options="resetPeriodOptions" />
              </n-form-item>

              <n-grid :cols="2" :x-gap="12">
                <n-gi>
                  <n-form-item label="Başlangıç Değeri">
                    <n-input-number v-model:value="form.sequence_start" :min="1" style="width: 100%" />
                  </n-form-item>
                </n-gi>
                <n-gi>
                  <n-form-item label="Adım">
                    <n-input-number v-model:value="form.sequence_step" :min="1" style="width: 100%" />
                  </n-form-item>
                </n-gi>
              </n-grid>

              <n-form-item label="Doğrulama (Regex)">
                <n-input
                  v-model:value="form.validation_regex"
                  placeholder="^[A-Z]{3}-\d{4}$"
                  :input-props="{ style: 'font-family: monospace' }"
                />
              </n-form-item>
            </n-form>
          </n-card>

          <n-card title="Segment Türleri" size="small" style="margin-top: 16px">
            <segment-palette :segment-types="store.segmentTypes" @add="addSegment" />
          </n-card>
        </n-gi>

        <n-gi span="3 l:2">
          <format-preview :username="auth.user?.username" :segments="segments" :draft="true" :sequence-start="form.sequence_start" :format-id="isEdit ? (route.params.id as string) : undefined" />

          <n-card title="Segment Yapısı" size="small" style="margin-top: 16px">
            <template #header-extra>
              <n-text depth="3" style="font-size: 12px">Segmentleri oklarla sırala</n-text>
            </template>

            <n-alert v-if="periodHint" type="warning" role="alert" style="margin-bottom: 12px">{{ periodHint }}</n-alert>
            <div v-if="segments.length === 0" class="empty-segments">
              <n-text depth="3">Segment Türleri bölümünden segment ekleyin.</n-text>
            </div>

            <n-dynamic-input v-else v-model:value="segmentRows" class="segment-list"
              item-class="segment-item" :item-style="{ flexWrap: 'wrap', alignItems: 'center', gap: '10px' }">
              <template #default="{ value: segment, index }">
                <div class="segment-handle">{{ index + 1 }}</div>
                <div class="segment-info">
                  <n-tag size="small" :type="getSegmentTagType(segment.type)" style="font-family: monospace">
                    {{ segment.type }}
                  </n-tag>
                  <n-text>{{ segment.label?.trim() || segment.config?.key || segment.type }}</n-text>
                  <n-tag v-if="grouped(segment)" size="small" type="info">Ayrı sayaç</n-tag>
                  <n-text depth="3" style="font-size: 12px">{{ getSegmentDescription(segment) }}</n-text>
                </div>
              </template>
              <template #action="{ index, move, remove }">
                <n-space align="center" size="small" style="margin-left: auto">
                  <n-button size="small" :disabled="index === 0"
                    :aria-label="(index + 1) + '. segmenti yukarı taşı'" @click="move('up', index)">↑</n-button>
                  <n-button size="small" :disabled="index === segments.length - 1"
                    :aria-label="(index + 1) + '. segmenti aşağı taşı'" @click="move('down', index)">↓</n-button>
                  <n-button size="small" type="error" secondary circle title="Kaldır"
                    :aria-label="(index + 1) + '. segmenti kaldır'" :disabled="removalLocked(segments[index])" @click="remove(index)">
                    <template #icon><n-icon :component="TrashOutline" /></template>
                  </n-button>
                  <n-button size="small" type="primary" secondary circle title="Düzenle"
                    :aria-label="(index + 1) + '. segmenti düzenle'" @click="editSegment(index)">
                    <template #icon><n-icon :component="CreateOutline" /></template>
                  </n-button>
                </n-space>
              </template>
            </n-dynamic-input>
          </n-card>
        </n-gi>
      </n-grid>
    </n-spin>

    <n-modal
      :show="editingSegmentIndex !== null"
      @update:show="requestSegmentClose"
      preset="card"
      :title="`Segment Düzenle: ${editingSegmentIndex !== null ? segments[editingSegmentIndex]?.type : ''}`"
      style="width: min(600px, calc(100vw - 24px))"
    >
      <segment-editor
        v-if="editingSegmentIndex !== null"
        ref="editor"
        :segment="segments[editingSegmentIndex]"
        :grouping-locked="groupingLocked"
        user-code-help="Oturumdaki kullanıcı adı aynen yazılır. Özel API üzerinden üretimde anahtar sahibinin kullanıcı adı kullanılır."
        @update="(segment) => updateSegment(editingSegmentIndex!, segment)"
        @cancel="requestSegmentClose"
      />
    </n-modal>
    <generate-modal :can-view-documents="auth.can('documents.view')" v-if="savedFormat && showGenerateModal"
      :can-generate-bulk="auth.can('numbers.bulk_generate')"
      v-model:show="showGenerateModal" :format="savedFormat" @generated="recordGeneration" />
  </div>
</template>

<script lang="ts">
type TagType = 'info' | 'success' | 'warning' | 'error' | 'default' | 'primary'

function getSegmentTagType(type: SegmentType): TagType {
  const types: Record<SegmentType, TagType> = {
    static: 'default',
    date: 'info',
    sequence: 'success',
    select: 'info',
    user_code: 'success',
    random: 'warning',
    checksum: 'error',
    context: 'primary',
    separator: 'default',
  }
  return types[type] || 'default'
}

function getSegmentDescription(segment: SegmentConfig) {
  const config = segment.config || {}
  switch (segment.type) {
    case 'static': return `"${config.value || ''}"`
    case 'date': return config.format || 'YYYY'
    case 'sequence': return `${config.padding || 4} basamak`
    case 'select': return `[${(config.key || 'LIST').toUpperCase()}] · ${config.options?.length ?? 0} seçenek`
    case 'user_code': return 'Hesabın kullanıcı adı'
    case 'random': {
      const { min, max } = lengthBounds(config, true)
      return min === max ? `${min} karakter` : `${min}–${max} karakter`
    }
    case 'checksum': return config.algorithm || 'mod10'
    case 'context': return `[${(config.key || 'CTX').toUpperCase()}]`
    case 'separator': return `"${config.value || '-'}"`
    default: return ''
  }
}
</script>

<style scoped>
.category-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
  width: 100%;
}

.category-field > :only-child { grid-column: 1 / -1; }

.empty-segments {
  text-align: center;
  padding: 40px;
  border: 2px dashed #d9d9d9;
  border-radius: 8px;
}

.segment-list :deep(.segment-item) {
  padding: 10px 14px;
  background: var(--app-content-bg);
  border: 1px solid #f0f0f0;
  border-radius: 8px;
  transition: all 0.2s;
}

.segment-list :deep(.segment-item:hover) {
  border-color: #1890ff;
  background: var(--app-surface-bg);
}

.segment-handle {
  width: 28px;
  color: #8c8c8c;
  font-size: 13px;
  font-weight: 700;
  text-align: center;
  user-select: none;
}

.segment-info {
  flex: 1 1 200px;
  min-width: 0;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  overflow-wrap: anywhere;
}
</style>
