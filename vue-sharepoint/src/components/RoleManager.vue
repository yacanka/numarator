<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  NButton, NCheckbox, NForm, NFormItem, NInput, NModal, NSelect, NSpace, NTag, NText, useMessage,
} from 'naive-ui'
import { accountsApi, type AccessRole, type RoleCatalog } from '@/api/accounts'

const props = defineProps<{ catalog: RoleCatalog; readOnly?: boolean }>()
const emit = defineEmits<{ changed: [] }>()
const message = useMessage()
const groups: Record<string, string> = {
  dashboard: 'Panel', documents: 'Belgeler', numbers: 'Numaralar',
  files: 'Dosyalar', formats: 'Formatlar', categories: 'Kategoriler ve durumlar',
}
const sections = computed(() => Object.entries(groups).map(([key, title]) => ({
  title, codes: Object.keys(props.catalog.grants).filter(code => code.startsWith(key + '.')),
})))
const editor = ref(false)
const saving = ref(false)
const editing = ref<string>()
const name = ref('')
const permissions = ref<string[]>([])
const removing = ref<AccessRole>()
const replacement = ref<string>()
const targets = computed(() => props.catalog.roles
  .filter(role => role.code !== removing.value?.code)
  .map(role => ({ label: role.name, value: role.code })))
const transfer = computed(() => removing.value && (
  removing.value.is_default || removing.value.user_count > 0
))
const version = ref('')

function open(role?: AccessRole, copy = false) {
  if (props.readOnly && (!role || copy)) return
  version.value = props.catalog.version
  editing.value = copy ? undefined : role?.code
  name.value = copy ? (role?.name.slice(0, 72) + ' (Kopya)') : (role?.name ?? '')
  permissions.value = [...(role?.permissions ?? [])]
  editor.value = true
}

function toggle(code: string, checked: boolean) {
  const requires = props.catalog.requires
  if (checked) {
    permissions.value = Array.from(new Set([...permissions.value, ...(requires[code] ?? []), code]))
  } else {
    permissions.value = permissions.value.filter(entry => entry !== code && !requires[entry]?.includes(code))
  }
}

function confirmRemoval(role: AccessRole) {
  if (props.readOnly) return
  version.value = props.catalog.version
  replacement.value = undefined
  removing.value = role
}

async function save() {
  if (saving.value || props.readOnly) return
  saving.value = true
  try {
    const values = { name: name.value.trim(), permissions: permissions.value }
    if (removing.value) {
      await accountsApi.removeRole(removing.value.code, replacement.value, version.value)
    } else if (editing.value) {
      await accountsApi.updateRole(editing.value, values, version.value)
    } else {
      await accountsApi.createRole(values, version.value)
    }
    message.success(removing.value ? 'Rol kaldırıldı.' : 'Rol kaydedildi.')
    removing.value = undefined
    editor.value = false
    emit('changed')
  } catch (err: any) {
    message.error(err.response?.data?.error?.message || 'Rol işlemi tamamlanamadı.')
    if (err.uncertain || err.response?.status === 409) {
      removing.value = undefined
      editor.value = false
      emit('changed')
    }
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <n-space align="center" justify="space-between">
    <n-text depth="3">Yönetici ve site sahibi yetkileri korumalıdır.</n-text>
    <n-button v-if="!readOnly" type="primary" @click="open()">Yeni rol</n-button>
  </n-space>
  <div v-for="role in catalog.roles" :key="role.code" class="role">
    <div>
      <strong>{{ role.name }}</strong>
      <n-tag v-if="role.is_default" type="info" size="small">Varsayılan</n-tag>
      <div><n-text depth="3">
        {{ role.user_count }} kullanıcı · {{ role.permissions.length }} izin
      </n-text></div>
    </div>
    <n-button v-if="readOnly" size="small" @click="open(role)">İzinleri göster</n-button>
    <n-space v-else>
      <n-button size="small" @click="open(role)">Düzenle</n-button>
      <n-button size="small" @click="open(role, true)">Kopyala</n-button>
      <n-button size="small" type="error" secondary :disabled="catalog.roles.length === 1"
        @click="confirmRemoval(role)">Kaldır</n-button>
    </n-space>
  </div>

  <n-modal v-model:show="editor" preset="card" :title="readOnly ? 'Rol izinleri' : editing ? 'Rolü düzenle' : 'Yeni rol'"
    :style="{ width: 'min(600px, calc(100vw - 32px))' }" :closable="!saving"
    :mask-closable="false" :close-on-esc="!saving">
    <n-form :disabled="saving || readOnly" @submit.prevent="save">
      <n-form-item label="Rol adı">
        <n-input v-model:value="name" :maxlength="80" placeholder="Örn. Belge sorumlusu" />
      </n-form-item>
      <n-text v-if="!readOnly" depth="3">Gerekli izinler otomatik seçilir. Bir izni kaldırdığınızda ona bağlı izinler de kaldırılır.</n-text>
      <div v-if="editing && !readOnly"><n-text depth="3">Değişiklikler bu roldeki kullanıcıların erişim gruplarına da uygulanır.</n-text></div>
      <div class="sections">
        <section v-for="section in sections" :key="section.title">
          <strong>{{ section.title }}</strong>
          <n-checkbox v-for="code in section.codes" :key="code" :checked="permissions.includes(code)"
            @update:checked="toggle(code, $event)">{{ catalog.grants[code] }}</n-checkbox>
        </section>
      </div>
      <n-space v-if="!readOnly" justify="end">
        <n-button :disabled="saving" @click="editor = false">Vazgeç</n-button>
        <n-button attr-type="submit" type="primary" :loading="saving" :disabled="!name.trim()">Kaydet</n-button>
      </n-space>
    </n-form>
  </n-modal>

  <n-modal :show="!!removing" preset="card" title="Rolü kaldır" :style="{ width: 'min(440px, calc(100vw - 32px))' }"
    :closable="!saving" :mask-closable="!saving" :close-on-esc="!saving" @update:show="removing = undefined">
    <n-space v-if="removing" vertical size="large">
      <div><strong>{{ removing.name }}</strong> rolü kaldırılacak.</div>
      <template v-if="transfer">
        <div>{{ removing.user_count }} kullanıcı seçilen role aktarılacak. Erişim grupları güncellenecek.
          <strong v-if="removing.is_default">Bu rol ayrıca varsayılan rol olacak.</strong>
        </div>
        <n-select v-model:value="replacement" placeholder="Hedef rol seçin" :options="targets" :disabled="saving" />
      </template>
      <n-space justify="end">
        <n-button :disabled="saving" @click="removing = undefined">Vazgeç</n-button>
        <n-button type="error" :disabled="!!transfer && !replacement" :loading="saving" @click="save">Kaldır</n-button>
      </n-space>
    </n-space>
  </n-modal>
</template>

<style scoped>
.role { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap;
  padding: 16px 0; gap: 12px; border-bottom: 1px solid var(--n-border-color); overflow-wrap: anywhere; }
.role strong { margin-right: 8px; }
.sections { display: grid; gap: 18px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr)); margin: 20px 0; }
section { display: grid; align-content: start; gap: 6px; }
</style>
