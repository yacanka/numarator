<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  NAlert, NButton, NCard, NEmpty, NForm, NFormItem, NInput, NModal, NPagination,
  NPopconfirm, NSelect, NSpace, NSpin, NTab, NTabs, NTag, NText, useMessage,
} from 'naive-ui'
import { accountsApi, type Account, type Invitation, type RoleCatalog } from '@/api/accounts'
import RoleManager from '@/components/RoleManager.vue'
import { useAuthStore } from '@/stores/auth'
import type { Role } from '@/types'

const auth = useAuthStore()
const message = useMessage()
const catalog = ref<RoleCatalog>({ roles: [], grants: {}, requires: {} })
const roleOptions = computed(() => [
  ...catalog.value.roles.map(role => ({ value: role.code, label: role.name })),
  ...(auth.user?.is_superuser ? [{ value: 'admin', label: 'Yönetici' }] : []),
])
function roleLabel(code: Role) {
  if (code === 'admin') return 'Yönetici'
  return catalog.value.roles.find(role => role.code === code)?.name ?? 'Kaldırılmış rol'
}
const tab = ref<'users' | 'invites' | 'roles'>('users')
const query = ref('')
const users = ref<Account[]>([])
const invites = ref<Invitation[]>([])
const page = ref(1)
const pages = ref(1)
const loading = ref(false)
const saving = ref(false)
const failure = ref('')
const inviteOpen = ref(false)
const email = ref('')
const role = ref<Role>('viewer')
const link = ref('')
const expiresAt = ref('')
const editing = ref<Account | null>(null)
const removing = ref<Account>()
const active = ref(false)
const modalStyle = { width: 'min(430px, calc(100vw - 32px))' }
let requestId = 0

function formatDate(value: string | null) {
  return value ? new Date(value).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' }) : '—'
}

function inviteState(invite: Invitation) {
  if (invite.accepted_at) return 'Kullanıldı'
  if (Date.parse(invite.expires_at) <= Date.now() && !invite.revoked_at) return 'Süresi doldu'
  if (invite.revoked_at) return 'İptal edildi'
  return 'Bekliyor'
}

function canEdit(user: Account) {
  return auth.isAdmin && user.id !== auth.user?.id && !user.is_superuser && (!user.is_staff || auth.user?.is_superuser)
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
      pages.value = data.pagination.total_pages
    } else if (tab.value === 'invites') {
      const { data } = await accountsApi.invitations(target)
      if (id !== requestId) return
      invites.value = data.data
      pages.value = data.pagination.total_pages
    } else {
      pages.value = 1
    }
    page.value = target
  } catch (err: any) {
    if (id === requestId) failure.value = err.response?.data?.error?.message || 'Liste alınamadı.'
  } finally {
    if (id === requestId) loading.value = false
  }
}

onMounted(() => load())

function openInvite() {
  email.value = ''
  role.value = catalog.value.roles.find(item => item.is_default)!.code
  link.value = ''
  inviteOpen.value = true
}

function closeInvite() {
  inviteOpen.value = false
  link.value = ''
  expiresAt.value = ''
}

function edit(user: Account) {
  editing.value = user
  role.value = user.role
  active.value = user.is_active
}

async function save(action: () => Promise<void>) {
  if (saving.value) return
  saving.value = true
  try {
    await action()
  } catch (err: any) {
    message.error(err.response?.data?.error?.message || 'İşlem tamamlanamadı. Listeyi yenileyin.')
  } finally {
    saving.value = false
  }
}

function invite() {
  return save(async () => {
    const { data } = await accountsApi.invite(email.value.trim(), role.value)
    showLink(data.data)
    tab.value = 'invites'
    await load()
  })
}

function showLink(item: Invitation & { token: string }) {
  email.value = item.email
  expiresAt.value = item.expires_at
  link.value = new URL('/register#' + item.token, window.location.origin).href
  inviteOpen.value = true
}

function reveal(id: string) {
  return save(async () => {
    const { data } = await accountsApi.reveal(id)
    showLink(data.data)
  })
}

async function copy() {
  try {
    await navigator.clipboard.writeText(link.value)
    message.success('Davet bağlantısı kopyalandı.')
  } catch {
    message.error('Bağlantıyı metin alanından seçip kopyalayın.')
  }
}

function update() {
  const account = editing.value
  if (!account) return
  return save(async () => {
    const changes: Partial<Pick<Account, 'role' | 'is_active'>> = {}
    if (account.role !== role.value) changes.role = role.value
    if (account.is_active !== active.value) changes.is_active = active.value
    await accountsApi.update(account.id, changes)
    editing.value = null
    message.success('Kullanıcı güncellendi.')
    await load(page.value)
  })
}

function remove() {
  const account = removing.value
  if (!account || !canEdit(account)) return
  return save(async () => {
    await accountsApi.remove(account.id)
    removing.value = undefined
    message.success('Kullanıcı kaldırıldı.')
    await load(users.value.length === 1 ? Math.max(1, page.value - 1) : page.value)
  })
}

function revoke(id: string) {
  return save(async () => {
    await accountsApi.revoke(id)
    message.success('Davet iptal edildi.')
    await load(page.value)
  })
}
</script>

<template>
  <n-space vertical size="large">
    <n-space align="center" justify="space-between">
      <div>
        <h1>Kullanıcılar</h1>
        <n-text depth="3">Hesapları, erişim yetkilerini ve davetleri yönetin.</n-text>
      </div>
      <n-button type="primary" :disabled="saving || loading || !catalog.roles.length" @click="openInvite">Kullanıcı davet et</n-button>
    </n-space>
    <n-card>
      <n-tabs :value="tab" @update:value="value => { tab = value; load() }">
        <n-tab name="users">Kullanıcılar</n-tab>
        <n-tab name="invites">Davetler</n-tab>
        <n-tab name="roles">Roller ve Yetkiler</n-tab>
      </n-tabs>
      <form class="filter-row" @submit.prevent="load()">
        <template v-if="tab === 'users'">
          <n-input v-model:value="query" clearable placeholder="Ad, kullanıcı adı veya e-posta ara" style="width: 310px"
            @clear="query = ''; load()" />
          <n-button attr-type="submit" :disabled="loading">Ara</n-button>
        </template>
        <n-button :loading="loading" @click="load(page)">Yenile</n-button>
      </form>
      <n-alert v-if="failure" type="error" role="alert">{{ failure }}</n-alert>
      <n-spin v-else :show="loading">
        <template v-if="tab === 'users'">
          <n-empty v-if="!users.length && !loading" description="Kullanıcı bulunamadı" />
          <div v-for="user in users" :key="user.id" class="entry">
            <div>
              <strong>{{ user.username }}</strong>
              <div>{{ user.first_name }} {{ user.last_name }}</div>
              <n-text depth="3">{{ user.email }}</n-text>
            </div>
            <div>{{ user.is_superuser ? 'Süper yönetici' : roleLabel(user.role) }}</div>
            <div><n-tag size="small" :type="user.is_active ? 'success' : 'default'">{{ user.is_active ? 'Aktif' : 'Pasif' }}</n-tag></div>
            <div><n-text depth="3">Son giriş</n-text><br />{{ formatDate(user.last_login) }}</div>
            <n-space v-if="canEdit(user)" justify="end">
              <n-button size="small" :disabled="saving" @click="edit(user)">Düzenle</n-button>
              <n-button size="small" type="error" secondary :disabled="saving" @click="removing = user">Kaldır</n-button>
            </n-space>
          </div>
        </template>
        <template v-else-if="tab === 'invites'">
          <n-empty v-if="!invites.length && !loading" description="Henüz davet yok" />
          <div v-for="item in invites" :key="item.id" class="entry">
            <strong>{{ item.email }}</strong>
            <div>{{ roleLabel(item.role) }}</div>
            <div><n-tag size="small">{{ inviteState(item) }}</n-tag></div>
            <div><n-text depth="3">Son geçerlilik</n-text><br />{{ formatDate(item.expires_at) }}</div>
            <n-space v-if="inviteState(item) === 'Bekliyor' && (item.role !== 'admin' || auth.user?.is_superuser)" justify="end">
              <n-button size="small" :disabled="saving" @click="reveal(item.id)">Göster</n-button>
              <n-popconfirm
                positive-text="İptal et" negative-text="Vazgeç" @positive-click="revoke(item.id)">
                <template #trigger><n-button size="small" :disabled="saving">İptal et</n-button></template>
                Bu davet bağlantısı iptal edilsin mi?
              </n-popconfirm>
            </n-space>
          </div>
        </template>
        <role-manager v-else :catalog="catalog" @changed="load()" />
        <n-pagination v-if="pages > 1" :page="page" :page-count="pages" :page-slot="5" @update:page="load" />
      </n-spin>
    </n-card>
  </n-space>

  <n-modal :show="!!removing" preset="card" title="Kullanıcıyı kaldır" :style="modalStyle"
    :closable="!saving" :mask-closable="!saving" :close-on-esc="!saving" @update:show="removing = undefined">
    <n-space v-if="removing" vertical size="large">
      <div><strong>{{ removing.username }}</strong> hesabı arşivlenecek. Belgeler ve işlem geçmişi korunacak.</div>
      <div>Hesaba erişim kapanacak. API anahtarları ve gönderdiği bekleyen davetler iptal edilecek.</div>
      <div>Aynı e-posta adresine yeni davet gönderebilirsiniz. Yeni hesap için farklı bir kullanıcı adı gerekir.</div>
      <n-space justify="end">
        <n-button :disabled="saving" @click="removing = undefined">Vazgeç</n-button>
        <n-button type="error" :loading="saving" @click="remove">Kaldır</n-button>
      </n-space>
    </n-space>
  </n-modal>

  <n-modal :show="inviteOpen" preset="card" :style="modalStyle" :mask-closable="false"
    :closable="!saving" :close-on-esc="!saving && !link" @update:show="closeInvite"
    :title="link ? 'Davet bağlantısı hazır' : 'Kullanıcı davet et'">
    <n-space v-if="link" vertical>
      <n-alert type="warning">Bu bağlantı {{ formatDate(expiresAt) }} tarihine kadar bir kez kullanılabilir.</n-alert>
      <div>Bağlantıyı yalnızca <strong>{{ email }}</strong> ile paylaşın.</div>
      <n-input type="textarea" :value="link" readonly :autosize="{ minRows: 3 }"
        :input-props="{ 'aria-label': 'Davet bağlantısı', spellcheck: false }" />
      <n-space justify="end">
        <n-button @click="closeInvite">Kapat</n-button>
        <n-button type="primary" @click="copy">Bağlantıyı kopyala</n-button>
      </n-space>
    </n-space>
    <n-form v-else :disabled="saving" @submit.prevent="invite">
      <n-form-item label="E-posta">
        <n-input v-model:value="email" placeholder="E-posta adresi" :maxlength="254" :input-props="{ type: 'email' }" />
      </n-form-item>
      <n-form-item label="Rol"><n-select v-model:value="role" :options="roleOptions" /></n-form-item>
      <n-button block type="primary" attr-type="submit" :loading="saving" :disabled="!email.trim()">Bağlantı oluştur</n-button>
    </n-form>
  </n-modal>

  <n-modal :show="!!editing" preset="card" title="Kullanıcıyı düzenle" :style="modalStyle" :closable="!saving"
    :mask-closable="!saving" :close-on-esc="!saving" @update:show="editing = null">
    <n-form v-if="editing" :disabled="saving" @submit.prevent="update">
      <strong>{{ editing.username }}</strong>
      <n-form-item label="Rol"><n-select v-model:value="role" :options="roleOptions" /></n-form-item>
      <n-form-item label="Hesap durumu">
        <n-select :value="active ? 'active' : 'inactive'" @update:value="active = $event === 'active'"
          :options="[{ label: 'Aktif', value: 'active' }, { label: 'Pasif', value: 'inactive' }]" />
      </n-form-item>
      <n-alert v-if="editing.is_staff && role !== 'admin'" type="warning" style="margin-bottom: 16px">
        Yönetici yetkisi kaldırıldığında mevcut API anahtarları aktif hesaplarda çalışmaya devam eder.
      </n-alert>
      <n-alert v-if="editing.is_staff && (role !== 'admin' || !active)" type="warning" style="margin-bottom: 16px">
        Kullanıcının bekleyen davetleri iptal edilecek.
      </n-alert>
      <n-alert v-if="editing.is_staff && !active" type="warning" style="margin-bottom: 16px">
        Hesap pasifken bu kullanıcının API anahtarları da çalışmaz.
      </n-alert>
      <n-button type="primary" block attr-type="submit" :loading="saving"
        :disabled="role === editing.role && active === editing.is_active">Kaydet</n-button>
    </n-form>
  </n-modal>
</template>

<style scoped>
h1 { font-size: 24px; margin: 0 0 6px; }
.filter-row { margin-block: 16px; }
.entry { display: grid; grid-template-columns: 2fr 1.3fr 1fr 1.4fr 160px; align-items: center; gap: 12px;
  padding: 16px 0; border-top: 1px solid var(--n-border-color); overflow-wrap: anywhere; }
.entry > :last-child { text-align: right; }
@media (max-width: 1040px) {
  .entry { grid-template-columns: 1fr auto; gap: 8px; }
  .entry > :first-child { grid-column: 1 / -1; }
}
</style>
