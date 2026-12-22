<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { NAlert, NButton, NCard, NInput, NText, useMessage } from 'naive-ui'
import { documentsApi, type DocumentNote } from '@/api/documents'
import { useAuthStore } from '@/stores/auth'

const props = defineProps<{
  documentId: string
  initial: DocumentNote
  formatDate: (value: string) => string
  formatAuthor?: (name: string | null) => string | null
}>()
const auth = useAuthStore()
const message = useMessage()
const current = ref<DocumentNote>(props.initial)
const author = computed(() => {
  const name = current.value.note_updated_by_username
  return props.formatAuthor ? props.formatAuthor(name) : name
})
const editing = ref(false)
const draft = ref('')
const saving = ref(false)
const conflict = ref(false)
const error = ref('')
const controller = new AbortController()
onBeforeUnmount(() => controller.abort())

const canEdit = computed(() => auth.can('numbers.status'))
const count = (text: string) => [...text].length
const canSave = computed(() => editing.value && canEdit.value && !saving.value
  && draft.value !== current.value.note && count(draft.value) <= 2000)

function edit() {
  if (!canEdit.value || editing.value) return
  draft.value = current.value.note
  editing.value = true
}

function cancel() {
  if (saving.value) return
  editing.value = false
  conflict.value = false
  error.value = ''
  draft.value = ''
}

async function showConflict() {
  try {
    const { data } = await documentsApi.getDocument(props.documentId, controller.signal)
    current.value = data.data
    conflict.value = true
  } catch {
    error.value = 'Güncel not alınamadı. Taslağınızı kopyalayıp sayfayı yenileyin.'
  }
}

async function save() {
  if (!canSave.value) return
  saving.value = true
  error.value = ''
  try {
    const { data } = await documentsApi.updateNote(props.documentId, draft.value, current.value.note_revision)
    if (controller.signal.aborted) return
    current.value = data.data
    editing.value = false
    conflict.value = false
    message.success('Not kaydedildi.')
  } catch (err: any) {
    if (controller.signal.aborted) return
    if (err.response?.status === 409) await showConflict()
    else error.value = 'Not kaydedilemedi. Tekrar deneyin.'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <n-card title="Notlar">
    <template #header-extra>
      <n-button v-if="canEdit && !editing" type="primary" secondary size="small" @click="edit">
        {{ current.note ? 'Düzenle' : 'Not ekle' }}
      </n-button>
    </template>
    <div class="notes">
      <n-alert v-if="error" type="error" role="alert">{{ error }}</n-alert>
      <n-alert v-if="conflict" type="warning" role="alert">
        Taslağınız kaydedilmedi. Aşağıdaki güncel notu kontrol edip taslağınızı düzenleyin veya vazgeçin.
      </n-alert>
      <template v-if="!editing || conflict">
        <p v-if="current.note">{{ current.note }}</p>
        <n-text v-else depth="3">Bu belge için not yok.</n-text>
      </template>
      <n-text v-if="current.note_updated_at" depth="3">
        Son düzenleme · {{ author || '—' }} · {{ formatDate(current.note_updated_at) }}
      </n-text>
      <template v-if="editing && canEdit">
        <n-input v-model:value="draft" type="textarea" :disabled="saving" :autosize="{ minRows: 3, maxRows: 12 }"
          :maxlength="2000" :count-graphemes="count" show-count :input-props="{ 'aria-label': 'Belge notu' }"
          placeholder="Belgeyi görebilen herkes bu notu okuyabilir." />
        <div class="actions">
          <n-button :disabled="saving" @click="cancel">Vazgeç</n-button>
          <n-button type="primary" :disabled="!canSave" :loading="saving" @click="save">Kaydet</n-button>
        </div>
      </template>
    </div>
  </n-card>
</template>

<style scoped>
.notes { display: grid; gap: 12px; grid-template-columns: minmax(0, 1fr); }
p { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.actions { display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; }
</style>
