<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  NAlert, NButton, NCard, NColorPicker, NEmpty, NForm, NFormItem, NIcon, NInput, NInputNumber,
  NModal, NSelect, NSpace, NSpin, NTab, NTabs, NTag, NText, useMessage,
} from 'naive-ui'
import { AddOutline, RefreshOutline } from '@vicons/ionicons5'
import { documentsApi } from '@/api/documents'
import { formatsApi } from '@/api/formats'
import { renderStatusOption } from '@/composables/useDocumentStatuses'
import { useAuthStore } from '@/stores/auth'
import type { DocumentStatus, FormatCategory } from '@/types'

type Entry = FormatCategory | DocumentStatus
const auth = useAuthStore()
const message = useMessage()
const canManage = computed(() => auth.can('categories.manage'))
const tab = ref<'categories' | 'statuses'>('categories')
const categories = computed(() => tab.value === 'categories')
const entries = ref<Entry[]>([])
const loading = ref(false)
const failure = ref('')
const saving = ref(false)
const editor = ref(false)
const editing = ref<Entry>()
const draft = ref({ name: '', code: '', icon: '', color: '#2080f0', order: 0 })
const removing = ref<Entry>()
const replacement = ref<string | number | null>(null)
const reason = ref('')
const uncategorized = '__uncategorized__'
const linked = computed(() => {
  const item = removing.value
  return !!item && ('id' in item ? !!item.format_count : !!item.document_count)
})
const destinations = computed(() => {
  const choices = entries.value
    .filter(item => item.code !== removing.value?.code && ('id' in item ||
      auth.can(item.code === 'cancelled' ? 'numbers.cancel' : 'numbers.status')))
    .map(item => ({ label: item.name, value: 'id' in item ? item.id : item.code, color: item.color }))
  if (categories.value) choices.push({ label: 'Kategorisiz', value: uncategorized, color: '#888888' })
  return choices
})
const valid = computed(() => !!draft.value.name.trim() && (!categories.value || !!draft.value.code.trim())
  && Number.isInteger(draft.value.order) && draft.value.order >= 0)

let request = 0
async function load() {
  const current = ++request
  loading.value = true
  failure.value = ''
  try {
    const response = categories.value ? await formatsApi.getCategories() : await documentsApi.getStatuses()
    if (current === request) entries.value = response.data.data
  } catch (err: any) {
    if (current === request) failure.value = err.response?.data?.error?.message || 'Kayıtlar alınamadı. Tekrar deneyin.'
  } finally {
    if (current === request) loading.value = false
  }
}
onMounted(load)

function switchTab(value: 'categories' | 'statuses') {
  if (saving.value || tab.value === value) return
  tab.value = value
  entries.value = []
  load()
}

function open(item?: Entry) {
  editing.value = item
  draft.value = {
    name: item?.name ?? '', code: item?.code ?? '', icon: item && 'id' in item ? item.icon : '',
    color: item?.color ?? '#2080f0', order: item?.order ?? 0,
  }
  editor.value = true
}

async function run(action: () => Promise<unknown>, success: string) {
  if (saving.value || !canManage.value) return
  saving.value = true
  try {
    await action()
    editor.value = false
    removing.value = undefined
    message.success(success)
    await load()
  } catch (err: any) {
    message.error(err.response?.data?.error?.message || 'İşlem tamamlanamadı. Kayıtları kontrol edin.')
    if (err.uncertain || [404, 409].includes(err.response?.status)) {
      removing.value = undefined
      await load()
    }
  } finally {
    saving.value = false
  }
}

function save() {
  if (!valid.value) return
  const item = editing.value
  const { name, code, icon, color, order } = draft.value
  const values = { name: name.trim(), color, order }
  if (categories.value) {
    const category = { ...values, code: code.trim().toUpperCase(), icon: icon.trim() }
    return run(() => item && 'id' in item
      ? formatsApi.updateCategory(item.id, { ...category, revision: item.revision })
      : formatsApi.createCategory(category), 'Kategori kaydedildi.')
  }
  return run(() => item && 'system' in item
    ? documentsApi.editStatus(item.code, { ...values, revision: item.revision })
    : documentsApi.createStatus(values), 'Durum kaydedildi.')
}

function confirmRemoval(item: Entry) {
  if ('system' in item && item.system) return
  replacement.value = null
  reason.value = ''
  removing.value = item
}

function remove() {
  const item = removing.value
  const target = linked.value ? replacement.value : undefined
  if (!item || (linked.value && !destinations.value.some(option => option.value === target))) return
  if ('id' in item) {
    const id = target === uncategorized ? null : target as FormatCategory['id'] | undefined
    return run(() => formatsApi.deleteCategory(item.id, item.revision, {
      replacement: id, expected_format_count: item.format_count, expected_document_count: item.document_count,
    }), 'Kategori silindi.')
  }
  if (item.system) return
  const note = target === 'cancelled' ? reason.value.trim() : undefined
  return run(() => documentsApi.deleteStatus(item.code, {
    revision: item.revision, expected_document_count: item.document_count,
    replacement: target as string | undefined, reason: note,
  }), 'Durum silindi.')
}
</script>

<template>
  <n-space vertical size="large">
    <n-space align="center" justify="space-between">
      <h1>Kategoriler ve Durumlar</h1>
      <n-button v-if="canManage" type="primary" :disabled="loading || !!failure || saving" @click="open()">
        <template #icon><n-icon :component="AddOutline" /></template>
        {{ categories ? 'Yeni kategori' : 'Yeni durum' }}
      </n-button>
    </n-space>
    <n-card>
      <n-tabs :value="tab" @update:value="switchTab">
        <n-tab name="categories">Kategoriler</n-tab>
        <n-tab name="statuses">Doküman Durumları</n-tab>
      </n-tabs>
      <div class="toolbar">
        <n-text depth="3">{{ categories
          ? 'Kategori değişiklikleri bağlı formatlara ve bu formatlarla üretilen belgelere yansır.'
          : 'Durum adları ve renkleri tüm belgelerde güncellenir. Sistem durumları silinemez.' }}</n-text>
        <n-button size="small" secondary :loading="loading" :disabled="saving" @click="load">
          <template #icon><n-icon :component="RefreshOutline" /></template>Yenile
        </n-button>
      </div>
      <n-alert v-if="failure" type="error" role="alert">{{ failure }}</n-alert>
      <n-spin v-else :show="loading">
        <n-empty v-if="!entries.length && !loading" :description="categories ? 'Henüz kategori yok.' : 'Durum bulunamadı.'" />
        <div v-for="item in entries" :key="item.code" class="definition">
          <div class="identity">
            <strong class="status-label" :style="{ '--status-color': item.color }">
              {{ 'icon' in item && item.icon ? item.icon + ' ' : '' }}{{ item.name }}
            </strong>
            <n-tag v-if="'id' in item" size="small">{{ item.code }}</n-tag>
            <n-tag v-else-if="item.system" size="small" round>Sistem</n-tag>
          </div>
          <n-text depth="3">
            <template v-if="'id' in item">{{ item.format_count }} format · </template>{{ item.document_count }} belge
          </n-text>
          <n-space v-if="canManage" :wrap="false" justify="end">
            <n-button size="small" :disabled="saving || loading" @click="open(item)">Düzenle</n-button>
            <n-button v-if="'id' in item || !item.system" size="small" type="error" secondary
              :disabled="saving || loading" @click="confirmRemoval(item)">Sil</n-button>
          </n-space>
        </div>
      </n-spin>
    </n-card>
  </n-space>

  <n-modal v-model:show="editor" preset="card" style="width: min(460px, calc(100vw - 32px))"
    :title="categories ? (editing ? 'Kategoriyi düzenle' : 'Yeni kategori') : (editing ? 'Durumu düzenle' : 'Yeni durum')"
    :closable="!saving" :mask-closable="false" :close-on-esc="!saving">
    <n-form :disabled="saving" @submit.prevent="save">
      <n-form-item label="Ad">
        <n-input v-model:value="draft.name" :maxlength="100" :placeholder="categories ? 'Kategori adı' : 'Durum adı'" />
      </n-form-item>
      <div v-if="categories" class="fields">
        <n-form-item label="Kod"><n-input v-model:value="draft.code" :maxlength="50" placeholder="Ör. EVRAK" /></n-form-item>
        <n-form-item label="Simge"><n-input v-model:value="draft.icon" :maxlength="50" placeholder="İsteğe bağlı" /></n-form-item>
      </div>
      <div class="fields">
        <n-form-item label="Sıra">
          <n-input-number v-model:value="draft.order" :min="0" :precision="0" />
        </n-form-item>
        <n-form-item label="Renk">
          <n-color-picker v-model:value="draft.color" :modes="['hex']" :show-alpha="false" aria-label="Renk" :disabled="saving" />
        </n-form-item>
      </div>
      <n-space justify="end">
        <n-button :disabled="saving" @click="editor = false">Vazgeç</n-button>
        <n-button attr-type="submit" type="primary" :disabled="!valid" :loading="saving">Kaydet</n-button>
      </n-space>
    </n-form>
  </n-modal>
  <n-modal :show="!!removing" preset="card" style="width: min(460px, calc(100vw - 32px))"
    :title="categories ? 'Kategoriyi sil' : 'Durumu sil'" :closable="!saving" :mask-closable="false"
    :close-on-esc="!saving" @update:show="show => { if (!show) removing = undefined }">
    <n-space v-if="removing" vertical size="large">
      <div>“{{ removing.name }}” silinsin mi?</div>
      <template v-if="linked">
        <div v-if="'id' in removing">
          {{ removing.format_count }} format ve {{ removing.document_count }} belge seçtiğiniz kategoriye taşınacak.
        </div>
        <div v-else>{{ removing.document_count }} belge seçtiğiniz duruma geçirilecek.</div>
        <n-select v-if="destinations.length" v-model:value="replacement" :options="destinations"
          :render-label="renderStatusOption" :disabled="saving" :placeholder="categories ? 'Yeni kategoriyi seçin' : 'Yeni durumu seçin'"
          :aria-label="categories ? 'Yeni kategori' : 'Yeni durum'" />
        <n-alert v-else type="warning">Bağlı belgeleri aktarmak için durum değiştirme yetkisi gerekli.</n-alert>
        <n-input v-if="replacement === 'cancelled'" v-model:value="reason" :maxlength="500"
          placeholder="İptal gerekçesi (isteğe bağlı)" type="textarea" :disabled="saving" />
      </template>
      <n-space justify="end">
        <n-button :disabled="saving" @click="removing = undefined">Vazgeç</n-button>
        <n-button type="error" :loading="saving" :disabled="linked && replacement === null" @click="remove">
          {{ linked ? 'Aktar ve sil' : 'Sil' }}
        </n-button>
      </n-space>
    </n-space>
  </n-modal>
</template>

<style scoped>
h1 { margin: 0; font-size: 24px; }
.toolbar, .definition, .identity { display: flex; align-items: center; gap: 12px; }
.toolbar { justify-content: space-between; margin: 16px 0; }
.definition { flex-wrap: wrap; padding: 14px 0; border-top: 1px solid var(--n-border-color); }
.identity { flex: 1 1 220px; flex-wrap: wrap; min-width: 0; }
.fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; }
@media (max-width: 600px) {
  .identity { flex-basis: 100%; }
  .definition { justify-content: space-between; }
}
</style>
