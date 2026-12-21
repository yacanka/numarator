<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  NAlert, NButton, NCard, NDatePicker, NEmpty, NForm, NFormItem, NIcon, NInput,
  NModal, NSelect, NSpace, NSpin, NSwitch, NTag, NText, useMessage,
} from 'naive-ui'
import { AddOutline, CalendarOutline, PeopleOutline, RefreshOutline, RepeatOutline } from '@vicons/ionicons5'
import { createAnnouncement, listAnnouncements, updateAnnouncement } from '@/api/announcements'
import { kinds } from '@/components/announcements/kinds'
import { useAudience } from '@/components/announcements/useAudience'
import { useAuthStore } from '@/stores/auth'
import type { Announcement, AnnouncementInput } from '@/types/announcements'

const auth = useAuthStore()
const message = useMessage()
const entries = ref<Announcement[]>([])
const loading = ref(false)
const saving = ref(false)
const failure = ref('')
const editor = ref(false)
const editing = ref<Announcement>()
const draft = ref<AnnouncementInput>(blank())
const {
  roles, users, loading: audienceLoading, error: audienceError, reload, searchUsers, scrollUsers,
} = useAudience(editor, draft)
const frequencies = { once: 'Bir kez', daily: 'Günde bir kez', always: 'Her girişte' }
const audiences = { all: 'Tüm kullanıcılar', roles: 'Roller', users: 'Kullanıcılar' }
const kindOptions = Object.entries(kinds).map(([value, { label }]) => ({ value, label }))
const frequencyOptions = Object.entries(frequencies).map(([value, label]) => ({ value, label }))
const audienceOptions = Object.entries(audiences).map(([value, label]) => ({ value, label }))
const dateOptions = { timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const
const inputDate = new Intl.DateTimeFormat('sv-SE', dateOptions)
const summaryDate = new Intl.DateTimeFormat('tr-TR', dateOptions)
let request = 0

function blank(): AnnouncementInput {
  return { title: '', description: '', kind: 'info', frequency: 'once', audience: 'all',
    users: [], roles: [], active: true, starts_at: null, ends_at: null }
}

function localDate(iso: string | null) {
  return iso ? inputDate.format(new Date(iso)) : null
}

function isoDate(value: string | null) {
  if (!value) return null
  // The date picker emits a wall time in Istanbul, independent of the browser zone.
  const date = new Date(value.replace(' ', 'T') + ':00+03:00')
  return Number.isFinite(date.getTime()) && inputDate.format(date) === value ? date.toISOString() : null
}

function schedule(item: Announcement) {
  const start = item.starts_at && summaryDate.format(new Date(item.starts_at))
  const end = item.ends_at && summaryDate.format(new Date(item.ends_at))
  if (start && end) return start + ' – ' + end
  if (start) return 'Başlangıç ' + start
  if (end) return 'Bitiş ' + end
  return 'Tarih sınırı yok'
}

const dateError = computed(() => {
  const { starts_at, ends_at } = draft.value
  if ((starts_at && !isoDate(starts_at)) || (ends_at && !isoDate(ends_at))) return 'Tarih ve saati kontrol edin.'
  if (starts_at && ends_at && starts_at >= ends_at) return 'Bitiş, başlangıçtan sonra olmalı.'
  return ''
})
const valid = computed(() => {
  const { title, description, audience, users, roles } = draft.value
  if (!title.trim() || !description.trim() || title.length > 160 || description.length > 4000 || dateError.value) return false
  return audience === 'all' || (audience === 'roles' ? roles.length > 0 : users.length > 0)
})

async function load() {
  if (!auth.isAdmin) return
  const id = ++request
  loading.value = true
  failure.value = ''
  try {
    const result = await listAnnouncements()
    if (id === request) entries.value = result
  } catch {
    if (id === request) failure.value = 'Duyurular yüklenemedi. Tekrar deneyin.'
  } finally {
    if (id === request) loading.value = false
  }
}
onMounted(load)
onBeforeUnmount(() => { request++ })

function open(item?: Announcement) {
  if (!auth.isAdmin || saving.value || loading.value) return
  editing.value = item
  draft.value = item ? {
    title: item.title, description: item.description, kind: item.kind, frequency: item.frequency,
    audience: item.audience, roles: [...item.roles], users: [...item.users], active: item.active,
    starts_at: localDate(item.starts_at), ends_at: localDate(item.ends_at),
  } : blank()
  editor.value = true
}

async function persist(action: () => Promise<Announcement>, success: string) {
  if (!auth.isAdmin || saving.value || loading.value) return
  saving.value = true
  const id = request
  try {
    await action()
    if (id !== request) return
    editor.value = false
    message.success(success)
    await load()
  } catch (error: any) {
    if (id !== request) return
    if (error.uncertain || [404, 409, 412].includes(error.response?.status ?? error.status)) {
      editor.value = false
      message.error('Duyuru değişmiş olabilir. Güncel listeyi kontrol edin.')
      await load()
    } else {
      message.error(error.response?.data?.error?.message || 'Duyuru kaydedilemedi. Alanları kontrol edin.')
    }
  } finally {
    saving.value = false
  }
}

function save() {
  if (!editor.value || !valid.value) return
  const item = editing.value
  const form = draft.value
  const input = {
    ...form, title: form.title.trim(), description: form.description.trim(),
    roles: form.audience === 'roles' ? [...form.roles] : [],
    users: form.audience === 'users' ? [...form.users] : [],
    starts_at: isoDate(form.starts_at), ends_at: isoDate(form.ends_at),
  }
  return persist(() => item
    ? updateAnnouncement(item.id, { ...input, revision: item.revision })
    : createAnnouncement(input), 'Duyuru kaydedildi.')
}

function toggle(item: Announcement) {
  const { id, ...input } = item
  return persist(() => updateAnnouncement(id, { ...input, active: !input.active }),
    input.active ? 'Duyuru pasife alındı.' : 'Duyuru etkinleştirildi.')
}
</script>

<template>
  <n-space v-if="auth.isAdmin" vertical size="large">
    <div class="toolbar">
      <div>
        <h1>Duyurular</h1>
        <n-text depth="2">Kullanıcıların girişte göreceği duyuruları yönetin.</n-text>
      </div>
      <n-button type="primary" :disabled="loading || saving || !!failure" @click="open()">
        <template #icon><n-icon :component="AddOutline" /></template>Yeni duyuru
      </n-button>
    </div>
    <n-card>
      <div class="toolbar">
        <n-text depth="3">Saatler İstanbul saatine göredir.</n-text>
        <n-button secondary size="small" :loading="loading" :disabled="saving" @click="load">
          <template #icon><n-icon :component="RefreshOutline" /></template>Yenile
        </n-button>
      </div>
      <n-alert v-if="failure" role="alert" type="error">{{ failure }}</n-alert>
      <n-spin v-else :show="loading">
        <n-empty v-if="!entries.length && !loading" description="Henüz duyuru yok." class="empty" />
        <article v-for="item in entries" :key="item.id" class="entry">
          <div class="content">
            <div class="badges">
              <n-tag round size="small" :type="item.kind" :bordered="false">
                <template #icon><n-icon :component="kinds[item.kind].icon" /></template>
                {{ kinds[item.kind].label }}
              </n-tag>
              <n-tag size="small" :type="item.active ? 'success' : 'default'">{{ item.active ? 'Aktif' : 'Pasif' }}</n-tag>
            </div>
            <h2>{{ item.title }}</h2>
            <n-text class="summary" depth="2">{{ item.description }}</n-text>
            <n-text class="metadata" depth="2">
              <span><n-icon :component="PeopleOutline" />{{ item.audience === 'all' ? audiences.all :
                item.audience === 'roles' ? item.roles.length + ' rol' : item.users.length + ' kullanıcı' }}</span>
              <span><n-icon :component="RepeatOutline" />{{ frequencies[item.frequency] }}</span>
              <span><n-icon :component="CalendarOutline" />{{ schedule(item) }}</span>
            </n-text>
          </div>
          <n-space>
            <n-button size="small" :disabled="loading || saving" @click="open(item)">Düzenle</n-button>
            <n-button size="small" secondary :type="item.active ? 'default' : 'primary'"
              :disabled="loading || saving" @click="toggle(item)">{{ item.active ? 'Pasife al' : 'Etkinleştir' }}</n-button>
          </n-space>
        </article>
      </n-spin>
    </n-card>
  </n-space>

  <n-modal v-if="auth.isAdmin" v-model:show="editor" preset="card"
    :title="editing ? 'Duyuruyu düzenle' : 'Yeni duyuru'" style="width: min(630px, calc(100vw - 28px))"
    :closable="!saving" :close-on-esc="!saving" :mask-closable="false">
    <n-form :disabled="saving" :show-feedback="false" class="form" @submit.prevent="save">
      <n-form-item label="Başlık" required>
        <n-input v-model:value="draft.title" :maxlength="160" :input-props="{ 'aria-label': 'Başlık' }" placeholder="Duyuru başlığı" />
      </n-form-item>
      <n-form-item label="Açıklama" required>
        <n-input v-model:value="draft.description" :maxlength="4000" show-count type="textarea"
          :input-props="{ 'aria-label': 'Açıklama' }" :autosize="{ minRows: 3, maxRows: 7 }" placeholder="Duyuru metni" />
      </n-form-item>
      <div class="pair">
        <n-form-item label="Tür">
          <n-select v-model:value="draft.kind" :options="kindOptions" aria-label="Tür" />
        </n-form-item>
        <n-form-item label="Gösterim sıklığı">
          <n-select v-model:value="draft.frequency" :options="frequencyOptions" aria-label="Gösterim sıklığı" />
        </n-form-item>
      </div>
      <n-form-item label="Hedef kitle">
        <n-select v-model:value="draft.audience" :options="audienceOptions" aria-label="Hedef kitle" />
      </n-form-item>
      <n-text v-if="draft.audience !== 'all'" depth="2">
        Hedef kitle girişte kimlerin duyuruyu göreceğini belirler. SharePoint listesine erişimi olanlar da metni okuyabilir.
      </n-text>
      <n-form-item v-if="draft.audience === 'roles'" label="Roller" required>
        <n-select v-model:value="draft.roles" multiple filterable :options="roles" :loading="audienceLoading"
          aria-label="Roller" placeholder="Rol seçin" />
      </n-form-item>
      <n-form-item v-if="draft.audience === 'users'" label="Kullanıcılar" required>
        <n-select v-model:value="draft.users" multiple remote filterable :options="users" :loading="audienceLoading"
          :reset-menu-on-options-change="false" @search="searchUsers" @scroll="scrollUsers"
          aria-label="Kullanıcılar" placeholder="Kullanıcı ara" />
      </n-form-item>
      <n-alert v-if="audienceError" type="error" role="alert">
        {{ audienceError }} <n-button text @click="reload">Tekrar dene</n-button>
      </n-alert>
      <div class="pair">
        <n-form-item label="Başlangıç">
          <n-date-picker v-model:formatted-value="draft.starts_at" type="datetime" clearable
            value-format="yyyy-MM-dd HH:mm" format="dd.MM.yyyy HH:mm" placeholder="Hemen" />
        </n-form-item>
        <n-form-item label="Bitiş">
          <n-date-picker v-model:formatted-value="draft.ends_at" type="datetime" clearable
            value-format="yyyy-MM-dd HH:mm" format="dd.MM.yyyy HH:mm" placeholder="Süresiz" />
        </n-form-item>
      </div>
      <n-text v-if="dateError" type="error" role="alert">{{ dateError }}</n-text>
      <n-text depth="2">Tarihler isteğe bağlıdır. İstanbul saatini kullanın.</n-text>
      <n-alert v-if="editing" type="info">Güncellenen duyuru, daha önce okuyanlara da yeniden gösterilir.</n-alert>
      <div class="toolbar">
        <label class="enabled"><n-switch v-model:value="draft.active" aria-label="Aktif" />Aktif</label>
        <n-space>
          <n-button :disabled="saving" @click="editor = false">Vazgeç</n-button>
          <n-button attr-type="submit" type="primary" :disabled="!valid" :loading="saving">Kaydet</n-button>
        </n-space>
      </div>
    </n-form>
  </n-modal>
</template>

<style scoped>
h1 { margin: 0; font-size: 24px; font-weight: 600; }
h2 { margin: 8px 0 4px; font-size: 17px; line-height: 1.4; }
.empty { padding: 40px 0; }
.toolbar, .entry, .badges, .enabled, .metadata, .metadata span {
  display: flex; align-items: center; flex-wrap: wrap; gap: 8px;
}
.toolbar, .entry { justify-content: space-between; gap: 16px; }
.entry { margin-top: 16px; border-top: 1px solid var(--n-border-color); padding-top: 16px; }
.content { flex: 1 1 340px; min-width: 0; overflow-wrap: anywhere; }
.summary { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; white-space: pre-wrap; }
.metadata { font-size: 13px; gap: 6px 18px; margin-top: 10px; }
.metadata span { gap: 5px; }
.form, .pair { display: grid; gap: 14px; grid-template-columns: minmax(0, 1fr); }
.pair { grid-template-columns: repeat(2, minmax(0, 1fr)); }
@media (max-width: 560px) {
  .pair { grid-template-columns: minmax(0, 1fr); }
}
</style>
