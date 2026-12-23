<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { NAlert, NButton, NIcon, NSelect, useMessage } from 'naive-ui'
import { CheckmarkCircleOutline, CopyOutline, RefreshOutline } from '@vicons/ionicons5'
import { useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { documentsApi } from '@/api/documents'
import { renderStatusOption, useDocumentStatuses } from '@/composables/useDocumentStatuses'
import DocumentName from '@/components/document/DocumentName.vue'
import RevisionBadge from '@/components/document/RevisionBadge.vue'
import DocumentAttachments from '@/components/document/DocumentAttachments.vue'
import type { GeneratedDocument } from '@/types'

const props = defineProps<{ document: GeneratedDocument; revisionResult?: boolean }>()
defineEmits<{ repeat: []; close: [] }>()
const router = useRouter()
const auth = useAuthStore()
const message = useMessage()
const { allowedStatuses, maySetStatus, statusLabel, statusColor, refreshStatuses } = useDocumentStatuses()
const doc = ref({ ...props.document })
const id = String(doc.value.id)
const options = computed(() => allowedStatuses.value.filter(item => item.value !== doc.value.status))
const target = ref<GeneratedDocument['status'] | null>(null)
const saving = ref(false)
const namePending = ref(false)
const error = ref('')
const heading = ref<HTMLElement>()
onMounted(() => heading.value?.focus?.())

async function copyNumber() {
  try {
    await navigator.clipboard.writeText(doc.value.document_number)
    message.success('Numara kopyalandı.')
  } catch {
    message.error('Panoya erişilemedi. Numarayı seçerek kopyalayabilirsiniz.')
  }
}

async function saveStatus() {
  const next = target.value
  if (saving.value || !next || !maySetStatus(next) || !auth.can('documents.view')) return
  saving.value = true
  error.value = ''
  try {
    const { data } = await documentsApi.updateStatus(id, next, '', doc.value.status)
    doc.value = data.data
    target.value = null
    message.success('Belge durumu güncellendi.')
  } catch (err: any) {
    if (err.response?.status === 409) {
      refreshStatuses()
      target.value = null
      try {
        doc.value = (await documentsApi.getDocument(id)).data.data
        error.value = 'Belge başka bir işlemde değişti. Güncel durumu kontrol edin.'
      } catch {
        error.value = 'Güncel durum alınamadı. Belge detayını kontrol edin.'
      }
    } else {
      error.value = 'Belge durumu güncellenemedi.'
    }
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="result">
    <h1 ref="heading" tabindex="-1"><n-icon :component="CheckmarkCircleOutline" /> {{ revisionResult ? 'Revizyon oluşturuldu' : 'Numara üretildi' }}</h1>
    <div><strong class="number">{{ doc.document_number }}</strong><revision-badge :document="doc" /></div>
    <div class="actions">
      <n-button type="primary" @click="copyNumber">
        <template #icon><n-icon :component="CopyOutline" /></template>
        Numarayı kopyala
      </n-button>
      <n-button v-if="auth.can('documents.view')" :disabled="saving || namePending"
        @click="router.push({ name: 'DocumentDetail', params: { id } })">Belgeyi aç</n-button>
    </div>
    <div class="actions">
      <n-button v-if="!revisionResult" :disabled="saving || namePending" @click="$emit('repeat')">
        <template #icon><n-icon :component="RefreshOutline" /></template>
        Aynı formatla tekrar
      </n-button>
      <n-button text :disabled="saving || namePending" @click="$emit('close')">
        {{ revisionResult ? 'Belgelere dön' : 'Başka format seç' }}
      </n-button>
    </div>
  </section>
  <section v-if="auth.can('documents.view') && (auth.can('numbers.status') || doc.document_name)">
    <document-name :document="doc" :disabled="saving" @pending="namePending = $event" @saved="doc = { ...doc, ...$event }" />
  </section>
  <section class="status">
    <strong>Belge durumu · <span class="status-label" :style="{ '--status-color': statusColor(doc.status) }">{{ statusLabel(doc.status) }}</span></strong>
    <template v-if="auth.can('documents.view') && options.length">
      <div class="actions">
        <n-select v-model:value="target" :options="options" :render-label="renderStatusOption" placeholder="Durumu değiştir"
          clearable aria-label="Yeni durum" :disabled="saving" />
        <n-button :loading="saving" :disabled="!target" @click="saveStatus"
          :type="target === 'cancelled' ? 'error' : 'default'">
          {{ target === 'cancelled' ? 'İptali onayla' : 'Durumu kaydet' }}
        </n-button>
      </div>
    </template>
    <n-alert v-if="error" role="alert" type="error">{{ error }}</n-alert>
  </section>
  <document-attachments v-if="auth.can('documents.view') && auth.can('files.view')" :document-id="id" />
</template>

<style scoped>
section {
  display: grid; gap: 16px; grid-template-columns: minmax(0, 1fr);
  background: var(--app-surface-bg); padding: clamp(16px, 3vw, 28px);
  border: 1px solid var(--line); border-radius: 12px;
}
h1, .actions { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; }
h1 { margin: 0; font-size: 20px; outline: none; }
h1 .n-icon { color: var(--n-success-color, #18a058); font-size: 28px; }
.result { text-align: center; }
.result > * { justify-content: center; }
.number { overflow-wrap: anywhere; white-space: pre-wrap; user-select: all; font: 650 clamp(22px, 3.6vw, 38px)/1.45 ui-monospace, Consolas, monospace; }
.n-select { flex: 1 1 190px; min-width: 0; }
</style>
