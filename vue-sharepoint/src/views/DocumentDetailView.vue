<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NAlert, NButton, NCard, NIcon, NSpin, NTag, NText, useMessage } from 'naive-ui'
import { ArrowBackOutline, CopyOutline } from '@vicons/ionicons5'
import { creatorName } from '@/files/creator'
import { documentsApi, type DocumentDetail } from '@/api/documents'
import DocumentAttachments from '@/components/document/DocumentAttachments.vue'
import DocumentName from '@/components/document/DocumentName.vue'
import DocumentRevisions from '@/components/document/DocumentRevisions.vue'
import RevisionBadge from '@/components/document/RevisionBadge.vue'
import ProductionResult from '@/components/production/ProductionResult.vue'
import DocumentNotes from '@/components/document/DocumentNotes.vue'
import { useAuthStore } from '@/stores/auth'
import { useDocumentStatuses } from '@/composables/useDocumentStatuses'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const message = useMessage()
const doc = ref<DocumentDetail | null>(null)
const error = ref('')
const namePending = ref(false)
const revising = ref(false)
const { statusLabel, statusColor } = useDocumentStatuses()

watch([() => route.params.id, () => route.query?.result], async ([id], _, onCleanup) => {
  doc.value = null
  namePending.value = false
  revising.value = false
  error.value = ''
  if (typeof id !== 'string' || !/^[1-9]\d*$/.test(id)) {
    error.value = 'Geçersiz belge kimliği.'
    return
  }
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  try {
    const response = await documentsApi.getDocument(id, controller.signal)
    if (!controller.signal.aborted) doc.value = response.data.data
  } catch (err: any) {
    if (controller.signal.aborted) return
    error.value = err.response?.status === 404 ? 'Belge bulunamadı.' : 'Belge bilgileri alınamadı.'
  }
}, { immediate: true })

function date(value: string) {
  return new Date(value).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' })
}

async function copyNumber() {
  if (!doc.value) return
  try {
    await navigator.clipboard.writeText(doc.value.document_number)
    message.success('Belge numarası kopyalandı.')
  } catch {
    message.error('Panoya erişilemedi.')
  }
}
</script>

<template>
  <main class="detail">
    <n-button v-if="route.query?.result !== 'revision' || error" text @click="router.push({ name: 'Documents' })">
      <template #icon><n-icon><ArrowBackOutline /></n-icon></template>
      Belgeler
    </n-button>
    <n-alert v-if="error" type="error" role="alert">{{ error }}</n-alert>
    <n-spin v-else-if="!doc" description="Belge yükleniyor" />
    <production-result v-else-if="route.query?.result === 'revision' && (doc.revision_number ?? 1) > 1"
      :key="doc.id" :document="doc" revision-result @close="router.push({ name: 'Documents' })" />
    <template v-else>
      <header>
        <h1>{{ doc.document_number }}<revision-badge :document="doc" /></h1>
        <n-button quaternary circle aria-label="Belge numarasını kopyala" @click="copyNumber">
          <template #icon><n-icon><CopyOutline /></n-icon></template>
        </n-button>
        <n-tag round :color="{ borderColor: statusColor(doc.status) }">
          <span class="status-label" :style="{ '--status-color': statusColor(doc.status) }">{{ statusLabel(doc.status) }}</span>
        </n-tag>
      </header>
      <document-name :key="'name-' + doc.id" :document="doc" :disabled="revising" @pending="namePending = $event"
        @saved="doc = { ...doc, ...$event }" />
      <document-revisions :key="'revisions-' + doc.id" :document="doc" :name-pending="namePending"
        @busy="revising = $event" @refreshed="doc = { ...doc, ...$event, format_name: doc.format_name, format_code: doc.format_code }" />
      <div class="info">
        <n-card title="Belge bilgileri">
          <dl>
            <template v-if="doc.is_historical">
              <dt>Kaynak</dt><dd>Geçmiş belge</dd>
              <template v-if="doc.generated_at !== doc.imported_at">
                <dt>Belge tarihi</dt><dd>{{ new Date(doc.generated_at).toLocaleDateString('tr-TR', { timeZone: 'Europe/Istanbul' }) }}</dd>
              </template>
              <dt>Aktaran</dt><dd>{{ creatorName(doc.imported_by_username ?? null) || '—' }}</dd>
              <dt>Aktarım tarihi</dt><dd>{{ doc.imported_at ? date(doc.imported_at) : '—' }}</dd>
            </template>
            <template v-else>
              <dt>Sıra numarası</dt><dd>{{ doc.sequence_value ?? '—' }}</dd>
              <dt>Oluşturan</dt><dd>{{ creatorName(doc.generated_by_username) || '—' }}</dd>
              <dt>Oluşturulma</dt><dd>{{ date(doc.generated_at) }}</dd>
            </template>
            <template v-if="doc.used_at">
              <dt>Kullanım</dt><dd>{{ date(doc.used_at) }}</dd>
            </template>
            <template v-if="doc.cancelled_at">
              <dt>İptal</dt><dd>{{ date(doc.cancelled_at) }}</dd>
            </template>
            <template v-if="doc.external_reference">
              <dt>Dış referans</dt><dd>{{ doc.external_reference }}</dd>
            </template>
          </dl>
        </n-card>
        <n-card title="Format bilgileri">
          <dl>
            <dt>Kategori</dt><dd>{{ doc.category_name || 'Kategorisiz' }}</dd>
            <dt>Format</dt><dd>{{ doc.format_name }} <n-text depth="3">({{ doc.format_code }})</n-text></dd>
            <dt>Toplam belge</dt>
            <dd>
              <n-button v-if="auth.can('formats.view')" text type="primary" @click="router.push({ name: 'Documents', query: { format_id: doc.format } })">
                {{ doc.format_total.toLocaleString('tr-TR') }} belgeyi göster
              </n-button>
              <span v-else>{{ doc.format_total.toLocaleString('tr-TR') }}</span>
            </dd>
            <template v-if="doc.format_description">
              <dt>Açıklama</dt><dd>{{ doc.format_description }}</dd>
            </template>
          </dl>
        </n-card>
      </div>
      <document-notes :key="'notes-' + doc.id" :document-id="String(doc.id)" :initial="doc"
        :format-date="date" :format-author="creatorName" />
      <document-attachments v-if="auth.can('files.view')" :key="doc.id" :document-id="String(doc.id)" />
    </template>
  </main>
</template>

<style scoped>
.detail { display: grid; gap: 20px; grid-template-columns: minmax(0, 1fr); overflow-wrap: anywhere; }
.detail > .n-button { justify-self: start; }
header { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
h1 { margin: 0; font-size: clamp(1.25rem, 3vw, 1.8rem); font-weight: 650; }
.info { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(330px, 100%), 1fr)); gap: 16px; }
dl { display: grid; grid-template-columns: 36% 1fr; margin: 0; gap: 12px; }
dt { opacity: .75; }
dd { margin: 0; font-weight: 500; }
@media (max-width: 480px) {
  dl { display: block; }
  dd:not(:last-child) { margin-bottom: 12px; }
}
</style>
