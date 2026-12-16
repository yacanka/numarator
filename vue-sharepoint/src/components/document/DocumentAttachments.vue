<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { NAlert, NButton, NCard, NIcon, NPagination, NProgress, NSpin, NText, useMessage } from 'naive-ui'
import { CloudUploadOutline, DocumentOutline, DownloadOutline } from '@vicons/ionicons5'
import { attachmentsApi, type Attachment } from '@/api/attachments'
import { useAuthStore } from '@/stores/auth'

const props = defineProps<{ documentId: string }>()
const auth = useAuthStore()
const message = useMessage()
const picker = ref<HTMLInputElement>()
const files = ref<Attachment[]>([])
const page = ref(1)
const pages = ref(1)
const loading = ref(false)
const listFailed = ref(false)
const dragging = ref(false)
const uploading = ref('')
const percentage = ref(0)
const failures = ref<string[]>([])
const downloading = ref('')
const controller = new AbortController()
const signal = controller.signal
let request = 0

onMounted(() => load(1))
onBeforeUnmount(() => controller.abort())

async function load(target: number) {
  const current = ++request
  loading.value = true
  listFailed.value = false
  try {
    const { data } = await attachmentsApi.list(props.documentId, target, signal)
    if (current !== request || signal.aborted) return
    files.value = data.data
    page.value = target
    pages.value = data.pagination.total_pages
  } catch {
    if (current === request && !signal.aborted) listFailed.value = true
  } finally {
    if (current === request) loading.value = false
  }
}

function choose(event: Event) {
  const input = event.target as HTMLInputElement
  upload(Array.from(input.files || []))
  input.value = ''
}

function drop(event: DragEvent) {
  dragging.value = false
  upload(Array.from(event.dataTransfer?.files || []))
}

async function upload(selection: File[]) {
  if (!selection.length || uploading.value || !auth.can('files.upload')) return
  failures.value = []
  let saved = 0
  for (const [index, file] of selection.entries()) {
    if (signal.aborted) return
    if (!/\.(pdf|docx|xlsx|pptx|jpe?g|png)$/i.test(file.name) || !file.size || file.size > 25 * 1024 * 1024) {
      failures.value.push(`${file.name} — Dosya türünü ve boyutunu kontrol edin.`)
      continue
    }
    uploading.value = `${index + 1}/${selection.length} · ${file.name}`
    percentage.value = 0
    try {
      await attachmentsApi.upload(props.documentId, file, signal, value => {
        percentage.value = value
      })
      saved++
    } catch (err: any) {
      if (signal.aborted) return
      const reason = err.response?.data?.error?.message || 'Yükleme doğrulanamadı. Tekrar denemeden önce listeyi kontrol edin.'
      failures.value.push(`${file.name} — ${reason}`)
    }
  }
  if (signal.aborted) return
  uploading.value = ''
  if (saved) message.success(`${saved} dosya yüklendi.`)
  await load(1)
}

async function download(file: Attachment) {
  if (downloading.value || !auth.can('files.download')) return
  downloading.value = file.id
  try {
    const { data } = await attachmentsApi.download(props.documentId, file, signal)
    if (signal.aborted) return
    const link = document.createElement('a')
    link.href = URL.createObjectURL(data)
    link.download = file.original_name
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  } catch {
    if (!signal.aborted) message.error('Dosya indirilemedi.')
  } finally {
    downloading.value = ''
  }
}

function size(bytes: number) {
  return bytes < 1024 * 1024
    ? Math.ceil(bytes / 1024) + ' KB'
    : (bytes / (1024 * 1024)).toLocaleString('tr-TR', { maximumFractionDigits: 1 }) + ' MB'
}
</script>

<template>
  <n-card title="Belge ekleri">
    <div v-if="auth.can('files.upload')" class="upload-area">
      <input ref="picker" hidden type="file" multiple accept=".pdf,.docx,.xlsx,.pptx,.jpg,.jpeg,.png" @change="choose" />
      <button type="button" class="dropzone" :class="{ dragging }" :disabled="!!uploading"
        @click="picker?.click()" @dragover.prevent="dragging = true" @dragleave="dragging = false" @drop.prevent="drop">
        <n-icon :size="30"><CloudUploadOutline /></n-icon>
        <strong>Dosyaları sürükleyin veya seçin</strong>
        <n-text depth="3">PDF, DOCX, XLSX, PPTX, JPG veya PNG · Dosya başına en fazla 25 MB</n-text>
      </button>
      <div v-if="uploading" role="status">
        {{ uploading }}
        <n-progress type="line" :percentage="percentage" />
      </div>
      <n-alert v-if="failures.length" type="error" role="alert" title="Yüklenemeyen dosyalar">
        <div v-for="(failure, index) in failures" :key="index">{{ failure }}</div>
      </n-alert>
    </div>
    <n-alert v-if="listFailed" type="warning" role="alert">
      Ekler listelenemedi. <n-button text @click="load(page)">Tekrar dene</n-button>
    </n-alert>
    <n-spin v-else-if="loading" />
    <n-text v-else-if="!files.length" depth="3">Bu belgeye henüz dosya eklenmedi.</n-text>
    <template v-else>
      <div v-for="file in files" :key="file.id" class="file">
        <n-icon :size="22"><DocumentOutline /></n-icon>
        <div>
          <strong>{{ file.original_name }}</strong>
          <n-text depth="3">{{ size(file.size) }} · {{ file.uploaded_by_username || '—' }} · {{ new Date(file.uploaded_at).toLocaleString('tr-TR') }}</n-text>
        </div>
        <n-button v-if="auth.can('files.download')" :disabled="!!downloading" :loading="downloading === file.id"
          :aria-label="file.original_name + ' dosyasını indir'" @click="download(file)">
          <template #icon><n-icon><DownloadOutline /></n-icon></template>
          İndir
        </n-button>
      </div>
      <n-pagination v-if="pages > 1" :page="page" :page-count="pages" simple @update:page="load" />
    </template>
  </n-card>
</template>

<style scoped>
.upload-area { display: grid; gap: 12px; margin-bottom: 18px; }
.dropzone {
  display: grid; justify-items: center; gap: 6px; padding: 24px 12px;
  border: 1px dashed var(--n-border-color); border-radius: 8px;
  color: inherit; font: inherit; background: transparent; cursor: pointer;
}
.dropzone:not(:disabled):hover, .dropzone.dragging, .dropzone:focus-visible {
  border-color: #18a058; background: rgba(24, 160, 88, .06);
}
.dropzone:disabled { cursor: wait; opacity: .6; }
.dropzone > * { pointer-events: none; }
.file { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 12px; padding: 12px 0; }
.file + .file { border-top: 1px solid var(--n-border-color); }
.file strong { display: block; }
</style>
