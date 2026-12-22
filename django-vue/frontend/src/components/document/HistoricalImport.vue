<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { NAlert, NButton, NIcon, NInput, NModal, NSelect, NSpace, NText } from 'naive-ui'
import { AddOutline, ClipboardOutline, TrashOutline } from '@vicons/ionicons5'
import { historyApi } from '@/api/history'
import { useFormatPages } from '@/composables/useFormatPages'
import { useAuthStore } from '@/stores/auth'
import type { HistoricalInput, HistoricalResult, HistoricalRow } from '@/types/history'
import { displayDate, today } from '../analytics/periods'

const emit = defineEmits<{ close: []; saved: [count: number] }>()
const auth = useAuthStore()
const formatError = ref(false)
const { items, remote, batch, loading, load, search, openFormatMenu, scrollFormats } =
  useFormatPages(true, () => { formatError.value = true })
const formats = computed(() => items.value.map(item => ({
  value: item.id, label: item.code + ' · ' + item.name,
})))
const formatId = ref<string | null>(null)
const limit = 100
const forbidden = /[\p{Cc}\p{Cs}\uFFFE\uFFFF]/u
const blank = (): HistoricalRow => ({ number: '', date: '' })
const rows = ref([blank()])
const pasting = ref(false)
const clipboard = ref('')
const pasteError = ref('')
const problems = ref<HistoricalResult['errors']>([])
const failure = ref('')
const reviewed = shallowRef<HistoricalInput>()
const action = ref<'preview' | 'save' | 'done'>()
const busy = computed(() => !!action.value)
const requestId = ref('')
let revision = 0

function loadFormats() {
  if (!auth.isAdmin) return
  formatError.value = false
  return load()
}

function invalidate() {
  revision++
  reviewed.value = undefined
  problems.value = []
  requestId.value = failure.value = ''
}
watch([formatId, rows, pasting, () => auth.isAdmin], invalidate, { deep: true, flush: 'sync' })
onMounted(loadFormats)
onBeforeUnmount(invalidate)

function close() {
  if (!busy.value) emit('close')
}

function append() {
  if (!busy.value && rows.value.length < limit) rows.value.push(blank())
}

function remove(index: number) {
  if (!busy.value && rows.value.length > 1) rows.value.splice(index, 1)
}

function togglePaste(open: boolean) {
  if (busy.value) return
  pasting.value = open
  clipboard.value = pasteError.value = ''
}

function insertRows() {
  if (busy.value || !pasting.value) return
  const existing = rows.value.slice()
  const last = existing[existing.length - 1]
  if (last && !last.number && !last.date) existing.pop()
  const lines = clipboard.value.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')
  if (existing.length + lines.length > limit) {
    pasteError.value = 'Bir seferde en fazla 100 satır ekleyebilirsiniz.'
    return
  }
  const invalid: number[] = []
  const pasted = lines.map((line, index) => {
    const columns = line.split('\t')
    if (columns.length !== 2) invalid.push(index + 1)
    return { number: columns[0], date: columns[1] }
  })
  if (invalid.length) {
    pasteError.value = 'Numara ve tarih sütunlarını kontrol edin (satır ' + invalid.join(', ') + ').'
    return
  }
  rows.value = [...existing, ...pasted]
  togglePaste(false)
}

function paste(event: ClipboardEvent) {
  const text = event.clipboardData?.getData('text/plain')
  if (!text || !/[\t\r\n]/.test(text) || busy.value) return
  event.preventDefault()
  togglePaste(true)
  clipboard.value = text
  insertRows()
}

function normalize(row: HistoricalRow): HistoricalRow {
  const date = row.date.trim().replace(/^(\d{2})\.(\d{2})\.(\d{4})$/, '$3-$2-$1')
  // Preserve forbidden characters at the edges for both local and server validation.
  return { number: forbidden.test(row.number) ? row.number : row.number.trim(), date }
}

function localErrors(input: HistoricalInput) {
  const errors: HistoricalResult['errors'] = []
  const end = today()
  input.rows.forEach(({ number, date }, index) => {
    const row = index + 1
    if (!number || [...number].length > 200 || forbidden.test(number)) {
      errors.push({ row, message: 'Numara 1–200 karakter olmalı ve kontrol karakteri içermemeli.' })
    }
    const time = Date.parse(date)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < '1900-01-01' || date > end ||
        !Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date) {
      errors.push({ row, message: '01.01.1900 ile bugün arasında geçerli bir tarih girin.' })
    }
  })
  return errors
}

const byRow = computed(() => {
  const grouped = new Map<number, string[]>()
  for (const { row, message } of problems.value) {
    const messages = grouped.get(row) ?? []
    messages.push(message)
    grouped.set(row, messages)
  }
  return grouped
})

async function preview() {
  if (!auth.isAdmin || busy.value || pasting.value || !formatId.value || reviewed.value ||
      !rows.value.length || rows.value.length > limit) return
  const current = revision
  const input = { format_id: formatId.value, rows: rows.value.map(normalize) }
  action.value = 'preview'
  failure.value = ''
  // Check every row remotely so a date mistake doesn't hide conflicts elsewhere.
  const local = localErrors(input)
  problems.value = local
  try {
    const { errors } = await historyApi.preview(input)
    if (current !== revision) return
    problems.value = [...errors, ...local.filter(issue => !errors.some(e => e.row === issue.row))]
    if (!problems.value.length) reviewed.value = input
  } catch (error: any) {
    if (current === revision) failure.value = error?.response?.data?.error?.message || 'Önizleme alınamadı. Tekrar deneyin.'
  } finally {
    action.value = undefined
  }
}

async function save() {
  const input = reviewed.value
  if (!auth.isAdmin || busy.value || !input || problems.value.length) return
  const current = revision
  action.value = 'save'
  failure.value = ''
  try {
    // Reuse the same key and exact preview on retry if the first response was lost.
    requestId.value ||= crypto.randomUUID()
    const { errors, created } = await historyApi.save(input, requestId.value)
    if (current !== revision) return
    if (errors.length) {
      invalidate()
      problems.value = errors
      return
    }
    if (created !== input.rows.length) throw new Error('Kayıt sayısı doğrulanamadı.')
    action.value = 'done'
    emit('saved', created)
  } catch (error: any) {
    if (current !== revision) return
    failure.value = error?.response?.data?.error?.message ||
      'Kayıt sonucu doğrulanamadı. Aynı işlemi tekrar deneyin.'
  } finally {
    if (action.value === 'save') action.value = undefined
  }
}
</script>

<template>
  <n-modal v-if="auth.isAdmin" :show="true" preset="card" title="Geçmiş belge ekle"
    style="width: min(780px, calc(100vw - 28px))" :content-style="{ maxHeight: '64vh', overflow: 'auto' }"
    :closable="!busy" :close-on-esc="!busy" :mask-closable="false" @update:show="close">
    <n-space vertical size="large">
      <n-alert type="info">
        Sayaç değişmez. Üretim sırasında kayıtlı numaralar atlanır.
        Hatalı belgeyi iptal edip doğru numarayı ekleyebilirsiniz. İptal edilen numara ayrılmış kalır.
      </n-alert>
      <div>
        <label>Belge formatı</label>
        <n-select v-model:value="formatId" :options="formats" filterable :remote="remote"
          :disabled="busy" :loading="loading" :reset-menu-on-options-change="batch === 1"
          aria-label="Belge formatı" placeholder="Format seçin" @update:show="openFormatMenu"
          @search="remote && search({ search: $event })" @scroll="scrollFormats" />
        <n-text v-if="formatError" type="error" role="alert">
          Format listesi alınamadı. <n-button text @click="loadFormats">Yeniden yükle</n-button>
        </n-text>
      </div>
      <div class="toolbar">
        <strong>Belgeler ({{ rows.length }}/{{ limit }})</strong>
        <n-button v-if="!pasting" secondary size="small" :disabled="busy" @click="togglePaste(true)">
          <template #icon><n-icon :component="ClipboardOutline" /></template>Excel’den yapıştır
        </n-button>
      </div>
      <n-space v-if="pasting" vertical>
        <n-text>Excel’den önce numara, sonra tarih sütununu başlıklar olmadan kopyalayıp yapıştırın.</n-text>
        <n-input v-model:value="clipboard" type="textarea" :rows="4" :input-props="{ 'aria-label': 'Excel satırları' }"
          placeholder="000123    31.12.2024" @update:value="pasteError = ''" />
        <n-text v-if="pasteError" type="error" role="alert">{{ pasteError }}</n-text>
        <n-space justify="end">
          <n-button size="small" @click="togglePaste(false)">Vazgeç</n-button>
          <n-button size="small" type="primary" :disabled="!clipboard" @click="insertRows">Satırları ekle</n-button>
        </n-space>
      </n-space>
      <div v-else class="rows">
        <n-text depth="2">Tarih için GG.AA.YYYY veya YYYY-AA-GG kullanın.</n-text>
        <div v-for="(row, index) in rows" :key="index" class="row">
          <n-text depth="3">{{ index + 1 }}</n-text>
          <n-input v-model:value="row.number" :disabled="busy" placeholder="Belge numarası"
            :input-props="{ 'aria-label': (index + 1) + '. satır numara', onPaste: paste }" />
          <n-input v-model:value="row.date" :disabled="busy" placeholder="GG.AA.YYYY"
            :input-props="{ 'aria-label': (index + 1) + '. satır tarih' }" />
          <n-button quaternary circle :aria-label="(index + 1) + '. satırı kaldır'"
            :disabled="busy || rows.length === 1" @click="remove(index)">
            <template #icon><n-icon :component="TrashOutline" /></template>
          </n-button>
          <n-text v-if="byRow.has(index + 1)" class="problem" type="error">
            {{ byRow.get(index + 1)?.join(' ') }}
          </n-text>
          <n-text v-else-if="reviewed" class="problem" depth="2">
            {{ reviewed.rows[index].number }} · {{ displayDate(reviewed.rows[index].date) }}
          </n-text>
        </div>
        <n-button dashed block :disabled="busy || rows.length >= limit" @click="append">
          <template #icon><n-icon :component="AddOutline" /></template>Satır ekle
        </n-button>
      </div>
    </n-space>
    <template #footer>
      <n-space vertical>
        <n-alert v-if="failure" role="alert" type="error">{{ failure }}</n-alert>
        <n-text v-else-if="byRow.size" role="alert" type="error">{{ byRow.size }} satırı kontrol edin.</n-text>
        <n-text v-else-if="reviewed" role="status" type="success">{{ rows.length }} belge kayda hazır.</n-text>
        <n-space justify="end">
          <n-button :disabled="busy" @click="close">Kapat</n-button>
          <n-button v-if="!reviewed" type="primary" :disabled="busy || !formatId || pasting"
            :loading="action === 'preview'" @click="preview">Önizle</n-button>
          <n-button v-else type="primary" :disabled="busy" :loading="action === 'save'" @click="save">
            {{ requestId && failure ? 'Tekrar dene' : 'Kaydet' }}
          </n-button>
        </n-space>
      </n-space>
    </template>
  </n-modal>
</template>

<style scoped>
label { display: block; margin-bottom: 6px; }
.toolbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
.rows { display: grid; gap: 12px; grid-template-columns: minmax(0, 1fr); }
.row { display: grid; gap: 6px 10px; align-items: center; grid-template-columns: 2em minmax(0, 1fr) 154px auto; }
.problem { grid-column: 2 / -1; overflow-wrap: anywhere; font-size: 13px; }
@media (max-width: 560px) {
  .row { grid-template-columns: 2em minmax(0, 1fr) auto; gap: 6px; }
  .row > :nth-child(3) { grid-column: 2; grid-row: 2; }
  .row > :nth-child(4) { grid-column: 3; grid-row: 1; }
  .problem { grid-column: 1 / -1; }
}
</style>
