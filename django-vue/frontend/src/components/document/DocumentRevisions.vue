<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { NAlert, NButton, useDialog } from 'naive-ui'
import { useRouter } from 'vue-router'
import { documentsApi } from '@/api/documents'
import { useAuthStore } from '@/stores/auth'
import { hasRevisions } from './revision'
import type { GeneratedDocument } from '@/types'

const props = defineProps<{ document: GeneratedDocument; namePending?: boolean }>()
const emit = defineEmits<{ busy: [value: boolean]; refreshed: [value: GeneratedDocument] }>()
const auth = useAuthStore()
const router = useRouter()
const dialog = useDialog()
const id = String(props.document.id)
const history = ref<GeneratedDocument[]>([])
const loading = ref(false)
const saving = ref(false)
const expanded = ref(false)
const error = ref('')
const request = new AbortController()
onBeforeUnmount(() => request.abort())

const revision = computed(() => props.document.revision_number ?? 1)
const multiple = computed(() => hasRevisions(props.document) || history.value.length > 1)
const canRevise = computed(() => auth.can('documents.view') && auth.can('numbers.generate')
  && props.document.status !== 'cancelled' && props.document.is_latest === true
  && (!history.value.length || String(history.value[0].id) === id))

async function loadHistory() {
  if (loading.value || !auth.can('documents.view')) return
  if (!saving.value) error.value = ''
  expanded.value = true
  loading.value = true
  try {
    const { data } = await documentsApi.getRevisions(id, request.signal)
    if (request.signal.aborted) return
    history.value = data.data
    const current = history.value.find(row => String(row.id) === id)
    if (current) emit('refreshed', current)
  } catch {
    if (!request.signal.aborted) error.value = 'Revizyon geçmişi alınamadı. Sayfayı yenileyin.'
  } finally {
    loading.value = false
  }
}

function confirmRevision() {
  if (!canRevise.value || saving.value || props.namePending) return
  dialog.warning({
    title: 'Revizyon atlatılsın mı?',
    content: props.document.document_number + ' için Rev. ' + revision.value + ' üzerinden Rev. ' +
      (revision.value + 1) + ' oluşturulacak. Belge adı ve durum korunacak. Notlar ve ekler önceki revizyonda kalacak.',
    positiveText: 'Revizyon oluştur',
    negativeText: 'Vazgeç',
    onPositiveClick: revise,
  })
}

async function revise() {
  if (request.signal.aborted || !canRevise.value || saving.value || props.namePending) return
  saving.value = true
  emit('busy', true)
  error.value = ''
  try {
    const { data } = await documentsApi.revise(id)
    if (!request.signal.aborted) {
      await router.push({ name: 'DocumentDetail', params: { id: String(data.data.id) }, query: { result: 'revision' } })
    }
  } catch (err: any) {
    if (request.signal.aborted) return
    if (err.response?.status === 409) {
      error.value = 'Belge değişti. Güncel revizyonu kontrol edin.'
      await loadHistory()
    } else {
      error.value = err.response?.data?.error?.message || 'Sonuç doğrulanamadı. Tekrar denemeden önce belgeleri kontrol edin.'
    }
  } finally {
    saving.value = false
    if (!request.signal.aborted) emit('busy', false)
  }
}
</script>

<template>
  <div v-if="canRevise || multiple || error" class="revisions">
    <div class="actions">
      <n-button v-if="canRevise" type="primary" :disabled="namePending || loading" :loading="saving"
        @click="confirmRevision">Revizyon atlat</n-button>
      <n-button v-if="multiple" :loading="loading" :disabled="saving" :aria-expanded="expanded"
        @click="expanded ? expanded = false : loadHistory()">Revizyon geçmişi</n-button>
      <span v-if="namePending && canRevise">Önce belge adını kaydedin veya değişiklikten vazgeçin.</span>
    </div>
    <n-alert v-if="error" type="warning" role="alert">{{ error }}</n-alert>
    <ol v-if="expanded && history.length">
      <li v-for="row in history" :key="row.id">
        <n-button text type="primary" :disabled="String(row.id) === id || saving"
          @click="router.push({ name: 'DocumentDetail', params: { id: String(row.id) } })">
          Rev. {{ row.revision_number }}{{ row.is_latest ? ' · Güncel' : '' }}
        </n-button>
        <span>{{ String(row.id) === id ? document.document_name : row.document_name }}</span>
        <time :datetime="row.generated_at">{{ new Date(row.generated_at).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' }) }}</time>
      </li>
    </ol>
  </div>
</template>

<style scoped>
.revisions { display: grid; gap: 10px; }
.actions, li { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
ol { list-style: none; margin: 0; padding: 0; }
li { padding-block: 8px; border-bottom: 1px solid var(--line); }
li span { flex: 1; min-width: 120px; }
time { font-size: 13px; font-variant-numeric: tabular-nums; }
</style>
