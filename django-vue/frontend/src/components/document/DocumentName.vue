<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { NAlert, NButton, NInput, useMessage } from 'naive-ui'
import { useAuthStore } from '@/stores/auth'
import { documentsApi } from '@/api/documents'
import type { GeneratedDocument } from '@/types'

const props = defineProps<{ document: GeneratedDocument; disabled?: boolean }>()
const emit = defineEmits<{
  pending: [value: boolean]
  saved: [name: { document_name: string; name_revision: number }]
}>()
const auth = useAuthStore()
const message = useMessage()
const canEdit = computed(() => auth.can('documents.view') && auth.can('numbers.status'))
const savedName = ref(props.document.document_name ?? '')
const version = ref(props.document.name_revision ?? 0)
const draft = ref(savedName.value)
const dirty = computed(() => draft.value.trim() !== savedName.value)
const tooLong = computed(() => [...draft.value.trim()].length > 200)
const saving = ref(false)
const conflict = ref(false)
const error = ref('')
let disposed = false
onBeforeUnmount(() => { disposed = true })
watch(() => dirty.value || saving.value, value => emit('pending', value))

function accept(doc: Pick<GeneratedDocument, 'document_name' | 'name_revision'>) {
  savedName.value = doc.document_name ?? ''
  version.value = doc.name_revision ?? 0
}

watch(() => props.document.name_revision, next => {
  if (next === undefined || next <= version.value || saving.value) return
  const keepDraft = dirty.value
  accept(props.document)
  if (keepDraft) conflict.value = true
  else reset()
})

function reset() {
  draft.value = savedName.value
  error.value = ''
  conflict.value = false
}

async function save() {
  if (!canEdit.value || props.disabled || saving.value || !dirty.value || tooLong.value) return
  const id = String(props.document.id)
  saving.value = true
  error.value = ''
  try {
    const { data } = await documentsApi.updateName(id, draft.value.trim(), version.value)
    if (disposed) return
    accept(data.data)
    emit('saved', data.data)
    reset()
    message.success('Belge adı kaydedildi.')
  } catch (err: any) {
    if (disposed) return
    if (err.response?.status === 409) {
      try {
        const { data } = await documentsApi.getDocument(id)
        if (disposed) return
        accept(data.data)
        emit('saved', { document_name: savedName.value, name_revision: version.value })
        conflict.value = true
      } catch {
        error.value = 'Güncel ad alınamadı. Taslağınızı koruyarak tekrar deneyin.'
      }
    } else {
      error.value = err.response?.data?.error?.message || 'Belge adı kaydedilemedi.'
    }
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div v-if="canEdit || savedName" class="document-name">
    <strong>Belge adı</strong>
    <template v-if="canEdit">
      <div class="name-actions">
        <n-input v-model:value="draft" clearable placeholder="İsteğe bağlı"
          :input-props="{ 'aria-label': 'Belge adı' }" :disabled="disabled || saving"
          :status="tooLong ? 'error' : undefined" @keydown.enter.prevent="save" />
        <n-button v-if="dirty || conflict" :disabled="saving" @click="reset">Vazgeç</n-button>
        <n-button type="primary" secondary :disabled="disabled || !dirty || tooLong" :loading="saving" @click="save">
          Adı kaydet
        </n-button>
      </div>
      <n-alert v-if="tooLong" type="error" role="alert">Belge adı en fazla 200 karakter olabilir.</n-alert>
      <n-alert v-if="conflict" type="warning" role="alert">
        Belge adı değişti. Güncel değer “{{ savedName || 'Boş' }}”. Taslağınızı kontrol edip tekrar kaydedin veya vazgeçin.
      </n-alert>
      <n-alert v-if="error" type="error" role="alert">{{ error }}</n-alert>
    </template>
    <div v-else>{{ savedName }}</div>
  </div>
</template>

<style scoped>
.document-name { display: grid; gap: 8px; min-width: 0; overflow-wrap: anywhere; }
.name-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.n-input { flex: 1 1 240px; min-width: 0; }
</style>
