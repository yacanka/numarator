<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  NAlert, NButton, NCard, NCheckbox, NEmpty, NForm, NFormItem, NInput, NModal, NPagination,
  NSelect, NSpace, NSpin, NTab, NTabs, NTag, NText, useMessage,
} from 'naive-ui'
import { accountsApi, type Account, type GroupAccess, type RoleCatalog } from '@/api/accounts'
import { everyone, isEveryone, matchesEveryone } from '@/sharepoint/principals'
import { creatorName } from '@/files/creator'
import AccountPicker from '@/components/AccountPicker.vue'
import RoleManager from '@/components/RoleManager.vue'
import { useAuthStore } from '@/stores/auth'

const auth = useAuthStore()
const message = useMessage()
const canManage = computed(() => auth.user?.is_superuser === true)
const catalog = ref<RoleCatalog>({ roles: [], grants: {}, requires: {}, version: '' })
const roleOptions = computed(() => [
  ...catalog.value.roles.map(role => ({ value: role.code, label: role.name })),
  { value: 'admin', label: 'Yönetici' },
])
const tab = ref<'users' | 'roles'>('users')
const query = ref('')
const users = ref<Account[]>([])
const page = ref(1)
const pages = ref(1)
const loading = ref(false)
const saving = ref(false)
const failure = ref('')
const editor = ref(false)
const editing = ref<Account>()
const removing = ref<Account>()
const groupAccess = ref<GroupAccess>()
const editingGroup = ref<GroupAccess>()
const confirmed = ref(false)
const login = ref('')
const defaultDomain = ref('')
const editorDomain = ref('')
const role = ref('')
const active = ref(true)
const version = ref('')
const groupMode = computed(() => !editing.value && isEveryone(login.value))
const duplicateGroup = computed(() => groupMode.value && !!groupAccess.value && !editingGroup.value)
const canSave = computed(() => groupMode.value
  ? confirmed.value && !duplicateGroup.value
  : !!login.value.trim() && !!role.value && !/^c:/i.test(login.value.trim()))
const showGroup = computed(() => page.value === 1 && groupAccess.value && matchesEveryone(query.value))
watch([login, active], () => { confirmed.value = false })
let requestId = 0

function roleLabel(code: string) {
  return roleOptions.value.find(role => role.value === code)?.label ?? 'Kaldırılmış rol'
}

async function load(target = 1) {
  const id = ++requestId
  failure.value = ''
  loading.value = true
  try {
    const roles = await accountsApi.roles()
    if (id !== requestId) return
    catalog.value = roles.data.data
    if (tab.value === 'users') {
      const { data } = await accountsApi.users(target, query.value.trim())
      if (id !== requestId) return
      users.value = data.data
      groupAccess.value = data.groupAccess
      defaultDomain.value = data.defaultDomain
      pages.value = data.pagination.total_pages
    } else {
      pages.value = 1
    }
    page.value = target
  } catch (error: any) {
    if (id === requestId) failure.value = error.response?.data?.error?.message || 'Liste alınamadı.'
  } finally {
    if (id === requestId) loading.value = false
  }
}

onMounted(() => load())

function open(account?: Account, group?: GroupAccess) {
  if (!canManage.value || saving.value || account?.id === auth.user?.id) return
  editing.value = account
  editingGroup.value = group
  confirmed.value = false
  editorDomain.value = defaultDomain.value
  login.value = group?.principal.login ?? creatorName(account?.username ?? null) ?? ''
  role.value = account?.role ?? catalog.value.roles.find(item => item.is_default)?.code ?? ''
  active.value = group?.is_active ?? account?.is_active ?? true
  version.value = catalog.value.version
  editor.value = true
}

function confirmRemoval(user: Account) {
  if (!canManage.value || saving.value || user.id === auth.user?.id) return
  version.value = catalog.value.version
  removing.value = user
}

async function remove() {
  const account = removing.value
  if (!account || !canManage.value || saving.value || account.id === auth.user?.id) return
  saving.value = true
  try {
    await accountsApi.remove({ id: account.id, version: account.version }, version.value)
    message.success('Kullanıcı kaldırıldı.')
  } catch (error: any) {
    message.error(error.response?.data?.error?.message || 'Kullanıcı kaldırılamadı. Listeyi kontrol edin.')
  } finally {
    // The assignment may have changed before a group operation failed.
    removing.value = undefined
    await load(users.value.length === 1 ? Math.max(1, page.value - 1) : page.value)
    saving.value = false
  }
}

async function save() {
  if (!canManage.value || saving.value || !canSave.value) return
  saving.value = true
  try {
    const account = editing.value
    if (groupMode.value) {
      await accountsApi.saveGroup({ ...everyone, role: 'viewer', is_active: active.value,
        confirmed: confirmed.value, version: editingGroup.value?.version ?? '' }, version.value)
      query.value = ''
      tab.value = 'users'
    } else if (account) {
      await accountsApi.update({
        id: account.id, version: account.version, role: role.value, is_active: active.value,
      }, version.value)
    } else {
      await accountsApi.assign(login.value.trim(), role.value, version.value, editorDomain.value)
      query.value = ''
      tab.value = 'users'
    }
    editor.value = false
    message.success(groupMode.value ? 'Everyone erişimi güncellendi.' : 'Kullanıcı ve erişim grubu üyelikleri güncellendi.')
    await load(account ? page.value : 1)
  } catch (error: any) {
    message.error(error.response?.data?.error?.message || 'İşlem tamamlanamadı. Listeyi yenileyin.')
    if (error.uncertain || error.response?.status === 409) {
      editor.value = false
      tab.value = 'users'
      if (!editing.value) query.value = ''
      await load(groupMode.value ? 1 : page.value)
    }
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <n-space vertical size="large">
    <n-space align="center" justify="space-between">
      <div>
        <h1>Kullanıcılar</h1>
        <n-text depth="3">Windows hesaplarının uygulama rollerini ve erişim grubu üyeliklerini yönetin.</n-text>
      </div>
      <n-button v-if="canManage" type="primary" :disabled="saving || loading || !!failure || !catalog.roles.length"
        @click="open()">Kullanıcı ekle</n-button>
    </n-space>
    <n-alert v-if="!canManage" type="info">Atama ve grup değişikliklerini site sahibi yapabilir.</n-alert>
    <n-card>
      <n-tabs :value="tab" @update:value="value => { tab = value; load() }">
        <n-tab name="users">Kullanıcılar</n-tab>
        <n-tab name="roles">Roller ve Yetkiler</n-tab>
      </n-tabs>
      <form class="filter-row" @submit.prevent="load()">
        <template v-if="tab === 'users'">
          <n-input v-model:value="query" clearable placeholder="Ad veya kullanıcı adı ara"
            :input-props="{ 'aria-label': 'Kullanıcı ara' }" style="width: min(310px, 100%)"
            @clear="query = ''; load()" />
          <n-button attr-type="submit" :disabled="loading">Ara</n-button>
        </template>
        <n-button :loading="loading" @click="load(page)">Yenile</n-button>
      </form>
      <n-alert v-if="failure" type="error" role="alert">{{ failure }}</n-alert>
      <n-spin v-else :show="loading">
        <template v-if="tab === 'users'">
          <div v-if="showGroup && groupAccess" class="entry">
            <div><strong>Everyone</strong><div>Kimliği doğrulanmış tüm kullanıcılar</div></div>
            <div>{{ roleLabel('viewer') }}</div>
            <div>
              <n-tag v-if="groupAccess.pending" size="small" type="warning">Eşitleme bekliyor</n-tag>
              <n-tag v-else size="small" :type="groupAccess.is_active ? 'success' : 'default'">
                {{ groupAccess.is_active ? 'Aktif' : 'Pasif' }}
              </n-tag>
            </div>
            <div><n-button v-if="canManage" size="small" @click="open(undefined, groupAccess)">
              {{ groupAccess.pending ? 'Eşitle' : 'Düzenle' }}
            </n-button></div>
          </div>
          <n-empty v-if="!users.length && !showGroup && !loading"
            :description="query ? 'Kullanıcı bulunamadı' : 'Henüz bir Windows hesabına rol atanmadı.'" />
          <div v-for="user in users" :key="user.id" class="entry">
            <div>
              <strong>{{ creatorName(user.username) }}</strong>
              <n-text v-if="user.duplicate" depth="3"> · ID {{ user.id }}</n-text>
              <div v-if="user.display_name && creatorName(user.display_name) !== creatorName(user.username)">{{ creatorName(user.display_name) }}</div>
            </div>
            <div>{{ roleLabel(user.role) }}</div>
            <div>
              <n-tag v-if="user.pending" size="small" type="warning">Eşitleme bekliyor</n-tag>
              <n-tag v-else size="small" :type="user.is_active ? 'success' : 'default'">
                {{ user.is_active ? 'Aktif' : 'Pasif' }}
              </n-tag>
            </div>
            <n-space v-if="canManage && user.id !== auth.user?.id" justify="end">
              <n-button size="small" :disabled="saving" @click="open(user)">
                {{ user.pending ? 'Eşitle' : 'Düzenle' }}
              </n-button>
              <n-button size="small" type="error" secondary :disabled="saving" @click="confirmRemoval(user)">Kaldır</n-button>
            </n-space>
          </div>
        </template>
        <role-manager v-else :catalog="catalog" :read-only="!canManage" @changed="load()" />
        <n-pagination v-if="pages > 1" :page="page" :page-count="pages" :page-slot="5" @update:page="load" />
      </n-spin>
    </n-card>
  </n-space>

  <n-modal :show="!!removing" preset="card" title="Kullanıcıyı kaldır" :style="{ width: 'min(430px, calc(100vw - 32px))' }"
    :closable="!saving" :mask-closable="!saving" :close-on-esc="!saving" @update:show="removing = undefined">
    <n-space v-if="removing" vertical size="large">
      <div><strong>{{ creatorName(removing.username) }}</strong><span v-if="removing.duplicate"> (ID {{ removing.id }})</span>
        hesabının bireysel rolü ve Numaratör grup üyelikleri kaldırılacak.</div>
      <div>Windows hesabı, belgeler, işlem geçmişi ve site sahibi yetkileri korunacak.</div>
      <n-alert type="warning">Everyone etkinse kullanıcı İzleyici olarak giriş yapabilir.
        Bunu engellemek için hesabı pasife alın.</n-alert>
      <n-space justify="end">
        <n-button :disabled="saving" @click="removing = undefined">Vazgeç</n-button>
        <n-button type="error" :loading="saving" @click="remove">Kaldır</n-button>
      </n-space>
    </n-space>
  </n-modal>

  <n-modal v-model:show="editor" preset="card" :title="editingGroup ? 'Everyone erişimi' : editing ? 'Kullanıcıyı düzenle' : 'Kullanıcı ekle'"
    :style="{ width: 'min(470px, calc(100vw - 32px))' }" :mask-closable="false" :closable="!saving" :close-on-esc="!saving">
    <n-form :disabled="saving" @submit.prevent="save">
      <n-form-item label="Kurumsal hesap">
        <n-input v-if="editing || editingGroup" :value="login" disabled />
        <account-picker v-else-if="editor && canManage" v-model:value="login" :domain="editorDomain" :disabled="saving" />
      </n-form-item>
      <n-text v-if="editing?.duplicate" depth="3">SharePoint ID {{ editing.id }}</n-text>
      <n-form-item label="Rol">
        <n-input v-if="groupMode" :value="roleLabel('viewer')" disabled />
        <n-select v-else v-model:value="role" :options="roleOptions" />
      </n-form-item>
      <n-form-item v-if="editing || editingGroup" label="Hesap durumu">
        <n-select :value="active ? 'active' : 'inactive'" @update:value="active = $event === 'active'"
          :options="[{ label: 'Aktif', value: 'active' }, { label: 'Pasif', value: 'inactive' }]" />
      </n-form-item>
      <n-space vertical size="large">
        <n-alert v-if="duplicateGroup" type="info">Everyone zaten kayıtlı. Kullanıcılar listesinden düzenleyin.</n-alert>
        <template v-else-if="groupMode">
          <n-alert type="warning">
            <template v-if="active">
              Oturum açan herkes ayrı kayıt olmadan İzleyici olarak girebilir. Kişisel roller korunur.
              Pasif hesaplar uygulamaya giremez. Ancak onlar da dahil herkes NUM_Readers grubuna açık listeleri doğrudan okuyabilir.
            </template>
            <template v-else>Everyone, NUM_Readers grubundan çıkarılacak. Bireysel atamalar korunacak.</template>
          </n-alert>
          <n-checkbox v-model:checked="confirmed">
            {{ active ? 'Herkese İzleyici erişimi vermeyi onaylıyorum.' : 'Everyone erişimini kapatmayı onaylıyorum.' }}
          </n-checkbox>
        </template>
        <n-alert v-else :type="active && role !== 'admin' ? 'info' : 'warning'">
          <template v-if="!active">
            Hesabın bireysel Numaratör grup üyelikleri kaldırılacak.
            <template v-if="groupAccess?.is_active || groupAccess?.pending">
              Everyone üzerinden verilen SharePoint liste izinleri korunur.
            </template>
          </template>
          <template v-else-if="role === 'admin'">Hesaba tüm Numaratör listelerinde yazma yetkisi verilecek.</template>
          <template v-else>Hesabın Numaratör grup üyelikleri seçilen role göre güncellenecek.</template>
          Site sahibinin mevcut yetkileri korunur.
        </n-alert>
        <n-space justify="end">
          <n-button :disabled="saving" @click="editor = false">Vazgeç</n-button>
          <n-button type="primary" attr-type="submit" :loading="saving" :disabled="!canSave">
            Kaydet ve eşitle
          </n-button>
        </n-space>
      </n-space>
    </n-form>
  </n-modal>
</template>

<style scoped>
h1 { font-size: 24px; margin: 0 0 6px; }
.filter-row { margin-block: 16px; display: flex; flex-wrap: wrap; gap: 8px; }
.entry { display: grid; grid-template-columns: 2fr 1.3fr 1fr 160px; align-items: center; gap: 12px;
  padding: 16px 0; border-top: 1px solid var(--n-border-color); overflow-wrap: anywhere; }
.entry > :last-child { text-align: right; }
@media (max-width: 850px) {
  .entry { grid-template-columns: 1fr auto; gap: 8px; }
  .entry > :first-child { grid-column: 1 / -1; }
}
</style>
