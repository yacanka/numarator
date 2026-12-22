<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  NAlert, NButton, NCard, NEmpty, NForm, NFormItem, NIcon, NInput, NModal, NPagination,
  NRadio, NRadioGroup, NSpace, NSpin, NTag, NText, useDialog, useMessage,
} from 'naive-ui'
import { RefreshOutline, SendOutline, TrashOutline } from '@vicons/ionicons5'
import { feedbackApi } from '@/api/feedback'
import { useAuthStore } from '@/stores/auth'
import { feedbackKinds, replyMessages, type FeedbackItem, type FeedbackKind, type ReplyCode } from '@/types/feedback'

const auth = useAuthStore()
const toast = useMessage()
const dialog = useDialog()
const manager = computed(() => auth.user?.is_superuser === true)
const allowed = computed(() => !!auth.user && (manager.value || !auth.user.is_staff))
const kind = ref<FeedbackKind>('request')
const draft = ref('')
const target = ref<FeedbackItem>()
const replyCode = ref<ReplyCode>()
const entries = ref<FeedbackItem[]>([])
const pageSize = 20
const page = ref(1)
const total = ref(0)
const loading = ref(false)
const saving = ref(false)
const failure = ref('')
const busy = computed(() => loading.value || saving.value)
const count = (text: string) => Array.from(text).length
const valid = computed(() => !!draft.value.trim() && count(draft.value.trim()) <= 2000)
const date = new Intl.DateTimeFormat('tr-TR', {
  timeZone: 'Europe/Istanbul', dateStyle: 'short', timeStyle: 'short',
})
const colors = { request: 'info', complaint: 'warning', bug: 'error', suggestion: 'success' } as const
let session = 0

function notifyLayout() {
  window.dispatchEvent(new Event('feedback-changed'))
}

async function load(next: number) {
  if (!allowed.value || loading.value) return
  const current = session
  loading.value = true
  failure.value = ''
  try {
    let result = await feedbackApi.list(next)
    // Another owner may have removed the last item since this page was opened.
    if (current === session && next > 1 && !result.results.length) {
      next = 1
      result = await feedbackApi.list(next)
    }
    if (current !== session) return
    entries.value = result.results
    total.value = result.count
    page.value = next
  } catch {
    if (current !== session) return
    entries.value = []
    failure.value = 'Geri bildirimler yüklenemedi. Tekrar deneyin.'
  } finally {
    if (current === session) loading.value = false
  }
}

watch([() => auth.user?.id, manager, allowed], () => {
  session++
  entries.value = []
  target.value = undefined
  draft.value = ''
  kind.value = 'request'
  loading.value = saving.value = false
  page.value = 1
  total.value = 0
  void load(1)
}, { immediate: true })
onBeforeUnmount(() => { session++ })

function refresh() {
  if (busy.value) return
  notifyLayout()
  return load(failure.value ? 1 : page.value)
}

async function persist(action: () => Promise<void>, success: string, next: number) {
  if (!allowed.value || busy.value) return
  const current = session
  const managing = manager.value
  saving.value = true
  try {
    await action()
    if (managing) notifyLayout()
    if (current !== session) return
    target.value = undefined
    draft.value = ''
    toast.success(success)
    await load(next)
  } catch (error: any) {
    if (current !== session) return
    if (error?.uncertain || [404, 409, 412].includes(error?.response?.status ?? error?.status)) {
      target.value = undefined
      toast.warning('İşlem doğrulanamadı. Tekrar denemeden önce güncel listeyi kontrol edin.')
      notifyLayout()
      await load(1)
    } else {
      toast.error(error?.response?.data?.error?.message || 'İşlem tamamlanamadı. Tekrar deneyin.')
    }
  } finally {
    if (current === session) saving.value = false
  }
}

function submit() {
  if (manager.value || !valid.value) return
  return persist(() => feedbackApi.create(kind.value, draft.value.trim()), 'Geri bildiriminiz gönderildi.', 1)
}

function canManage(item: FeedbackItem) {
  return manager.value && !busy.value && entries.value.includes(item)
}

function markRead(item: FeedbackItem) {
  if (!canManage(item) || item.read) return
  return persist(() => feedbackApi.markRead(item), 'Okundu olarak işaretlendi.', page.value)
}

function openReply(item: FeedbackItem) {
  if (!canManage(item)) return
  replyCode.value = undefined
  target.value = item
}

function reply() {
  const item = target.value
  const code = replyCode.value
  if (!item || !canManage(item) || !code || !Object.prototype.hasOwnProperty.call(replyMessages, code)) return
  return persist(() => feedbackApi.reply(item, code), 'Yanıt gönderildi.', page.value)
}

function confirmRemove(item: FeedbackItem) {
  if (!canManage(item)) return
  dialog.warning({
    title: 'Geri bildirim silinsin mi?',
    content: 'Mesaj ve yanıtları her iki listeden de silinecek. Bekleyen bildirimler iptal edilecek.',
    positiveText: 'Sil',
    negativeText: 'Vazgeç',
    positiveButtonProps: { type: 'error' },
    onPositiveClick: () => {
      if (!canManage(item)) return
      const next = entries.value.length === 1 && page.value > 1 ? page.value - 1 : page.value
      return persist(() => feedbackApi.remove(item), 'Geri bildirim silindi.', next)
    },
  })
}
</script>

<template>
  <n-space v-if="allowed" vertical size="large">
    <div>
      <h1>{{ manager ? 'Geri bildirimler' : 'Geri bildirim' }}</h1>
      <n-text depth="2">{{ manager ? 'En yeni gönderiler önce gösterilir.' :
        'Mesajınızı yalnızca siz ve yetkili yöneticiler görebilir.' }}</n-text>
    </div>
    <n-card v-if="!manager">
      <n-form :show-feedback="false" :disabled="saving" @submit.prevent="submit">
        <n-form-item label="Geri bildirim türü">
          <n-radio-group v-model:value="kind" aria-label="Geri bildirim türü">
            <n-space>
              <n-radio v-for="(label, key) in feedbackKinds" :key="key" :value="key">{{ label }}</n-radio>
            </n-space>
          </n-radio-group>
        </n-form-item>
        <n-form-item label="Mesajınız" required>
          <n-input v-model:value="draft" type="textarea" :maxlength="2000" :count-graphemes="count" show-count
            :input-props="{ 'aria-label': 'Mesajınız' }" :autosize="{ minRows: 4, maxRows: 9 }"
            placeholder="Geri bildiriminizi yazın" />
        </n-form-item>
        <n-button type="primary" attr-type="submit" :disabled="!valid || busy" :loading="saving">
          <template #icon><n-icon :component="SendOutline" /></template>Gönder
        </n-button>
      </n-form>
    </n-card>
    <n-card>
      <div class="toolbar">
        <h2>{{ manager ? 'Gelen kutusu' : 'Gönderilerim' }}</h2>
        <n-button secondary size="small" :loading="loading" :disabled="busy" @click="refresh">
          <template #icon><n-icon :component="RefreshOutline" /></template>Yenile
        </n-button>
      </div>
      <n-alert v-if="failure" role="alert" type="error">{{ failure }}</n-alert>
      <n-spin v-else :show="loading">
        <n-empty v-if="!entries.length && !loading" class="empty"
          :description="manager ? 'Henüz geri bildirim yok.' : 'Henüz geri bildirim göndermediniz.'" />
        <article v-for="item in entries" :key="item.id">
          <div class="metadata">
            <n-tag size="small" round :bordered="false" :type="colors[item.kind]">{{ feedbackKinds[item.kind] }}</n-tag>
            <strong v-if="manager">{{ item.username }}</strong>
            <n-text depth="2"><time :datetime="item.created_at">{{ date.format(new Date(item.created_at)) }}</time></n-text>
            <n-tag v-if="manager && !item.read" size="small" type="info">Okunmadı</n-tag>
          </div>
          <p>{{ item.message }}</p>
          <div v-for="answer in item.replies" :key="answer.id" class="answer">
            <div class="metadata">
              <strong>Yönetici yanıtı</strong>
              <n-text depth="2"><time :datetime="answer.created_at">{{ date.format(new Date(answer.created_at)) }}</time></n-text>
            </div>
            <div>{{ replyMessages[answer.code] }}</div>
          </div>
          <div v-if="manager" class="actions">
            <n-button secondary type="primary" size="small" :disabled="busy" @click="openReply(item)">Yanıtla</n-button>
            <n-button v-if="!item.read" size="small" :disabled="busy" @click="markRead(item)">Okundu olarak işaretle</n-button>
            <n-button quaternary type="error" size="small" :disabled="busy" @click="confirmRemove(item)">
              <template #icon><n-icon :component="TrashOutline" /></template>Sil
            </n-button>
          </div>
        </article>
        <n-pagination v-if="total > pageSize" :page="page" :page-size="pageSize" :item-count="total"
          :disabled="busy" simple @update:page="load" />
      </n-spin>
    </n-card>
  </n-space>
  <n-modal v-if="manager && target" :show="true" preset="card" title="Geri bildirimi yanıtla"
    style="width: min(520px, calc(100vw - 28px))" :closable="!saving" :close-on-esc="!saving"
    :mask-closable="false" @update:show="target = undefined">
    <n-space vertical size="large">
      <strong>{{ target.username }}</strong>
      <p class="excerpt">{{ target.message }}</p>
      <n-radio-group v-model:value="replyCode" :disabled="saving" aria-label="Hazır yanıt">
        <n-space vertical>
          <n-radio v-for="(text, key) in replyMessages" :key="key" :value="key">{{ text }}</n-radio>
        </n-space>
      </n-radio-group>
      <n-space justify="end">
        <n-button :disabled="saving" @click="target = undefined">Vazgeç</n-button>
        <n-button type="primary" :loading="saving" :disabled="!replyCode || busy" @click="reply">Yanıt gönder</n-button>
      </n-space>
    </n-space>
  </n-modal>
</template>

<style scoped>
h1 { margin: 0; font-size: 24px; font-weight: 600; }
h2 { margin: 0; font-size: 17px; font-weight: 600; }
.n-form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
.n-form .n-button { justify-self: end; }
.empty { padding: 40px 0; }
.toolbar, .metadata, .actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; }
.toolbar { justify-content: space-between; margin-bottom: 14px; }
article { padding: 18px 0; border-top: 1px solid var(--n-border-color); overflow-wrap: anywhere; }
article:last-child { padding-bottom: 0; }
.metadata { font-size: 13px; }
p { white-space: pre-wrap; margin: 10px 0 0; overflow-wrap: anywhere; }
.excerpt { margin: 0; max-height: 20vh; overflow: auto; }
.answer { border-left: 3px solid var(--n-border-color); padding-left: 12px; margin-top: 14px; }
.actions { margin-top: 16px; }
.actions .n-button:last-child { margin-left: auto; }
.n-pagination { justify-content: center; margin-top: 12px; }
@media (max-width: 560px) {
  .n-form .n-button { justify-self: stretch; }
  .actions { gap: 8px; }
}
</style>
