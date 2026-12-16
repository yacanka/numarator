<script setup lang="ts">
import { onMounted, ref } from 'vue'
import {
  NButton, NCard, NCheckbox, NCheckboxGroup, NDatePicker, NForm, NFormItem, NInput,
  NPopconfirm, NSelect, NSpace, NTag, NText, useMessage,
} from 'naive-ui'
import { session } from '../runtime'
import { integrationList, registerIntegration, revokeIntegration, scopes } from '../domain/integration'
import { fetchActiveFormats } from '../api/integrations'
const message = useMessage()
const records = ref<Awaited<ReturnType<typeof integrationList>>>([])
const options = ref<{label:string;value:string}[]>([])
const name = ref('')
const selected = ref<(keyof typeof scopes)[]>(['formats:read'])
const allowed = ref<string[]>([])
const all = ref(false)
const expiry = ref<number|null>(null)
const busy = ref(false)
async function refresh() {
  records.value = await integrationList(await session())
  options.value = (await fetchActiveFormats()).map(f=>({label:f.code+' · '+f.name,value:f.id}))
}
async function run(action:()=>Promise<void>) {
  if (busy.value) return
  busy.value = true
  try { await action() }
  catch(error) { message.error(error instanceof Error?error.message:'İşlem tamamlanamadı.') }
  finally { busy.value = false }
}
async function save() {
  await registerIntegration(await session(),{name:name.value,scopes:selected.value,allowed_formats:allowed.value,
    all_formats:all.value,expires_at:expiry.value===null?null:new Date(expiry.value).toISOString()})
  name.value = ''
  all.value = false
  allowed.value = []
  expiry.value = null
  selected.value = ['formats:read']
  await refresh()
  message.success('Entegrasyon tanımlandı.')
}
async function revoke(id:string) {
  await revokeIntegration(await session(),id)
  await refresh()
}
onMounted(()=>run(refresh))
</script>

<template>
  <n-space vertical size="large">
    <n-card title="Yeni entegrasyon">
      <p>Entegrasyon kimliği, uygulamanın erişebileceği işlemleri belirler. Her işlem oturum açan SharePoint kullanıcısının yetkileriyle çalışır.</p>
      <n-form @submit.prevent="run(save)">
        <n-form-item label="Uygulama adı">
          <n-input v-model:value="name" placeholder="Ör. AW Center" :maxlength="100" />
        </n-form-item>
        <n-form-item label="İşlem izinleri">
          <n-checkbox-group v-model:value="selected">
            <n-space vertical>
              <n-checkbox v-for="(label,code) in scopes" :key="code" :value="code">{{ label }}</n-checkbox>
            </n-space>
          </n-checkbox-group>
        </n-form-item>
        <n-form-item label="İzin verilen formatlar">
          <n-space vertical style="width:100%">
            <n-checkbox v-model:checked="all">Mevcut ve gelecekteki tüm formatlar</n-checkbox>
            <n-select v-if="!all" v-model:value="allowed" multiple filterable :options="options" placeholder="Format seçin" />
          </n-space>
        </n-form-item>
        <n-form-item label="Geçerlilik sonu">
          <n-date-picker v-model:value="expiry" clearable type="datetime" placeholder="Süresiz" />
        </n-form-item>
        <n-button type="primary" attr-type="submit" :loading="busy">Entegrasyon oluştur</n-button>
      </n-form>
    </n-card>
    <n-card v-for="item in records" :key="item.id" :title="item.name">
      <n-space vertical>
        <code style="overflow-wrap:anywhere">{{ item.id }}</code>
        <n-space><n-tag v-for="scope in item.scopes" :key="scope">{{ scope }}</n-tag></n-space>
        <n-text>{{ item.all_formats?'Tüm formatlar':item.allowed_formats.map(id=>options.find(o=>o.value===id)?.label??id).join(', ') }}</n-text>
        <n-text>{{ item.expires_at ? new Date(item.expires_at).toLocaleString('tr-TR') : 'Süresiz' }}</n-text>
        <n-tag v-if="item.revoked_at" type="error">İptal edildi</n-tag>
        <n-popconfirm v-else @positive-click="run(()=>revoke(item.id))">
          <template #trigger><n-button type="error" secondary :disabled="busy">Erişimi iptal et</n-button></template>
          Bu entegrasyonu kalıcı olarak devre dışı bırakmak istiyor musunuz?
        </n-popconfirm>
      </n-space>
    </n-card>
  </n-space>
</template>
