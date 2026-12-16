<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { NButton, NCard, NForm, NFormItem, NInput, NInputNumber, NPopconfirm, NSpace, NTag, useMessage } from 'naive-ui'
import { formatsApi } from '../api/formats'
import { useAuthStore } from '../stores/auth'
import type { FormatCategory } from '../types'

const auth = useAuthStore()
const message = useMessage()
const empty = () => ({id:'',name:'',code:'',order:0,icon:'',color:'#1890ff'})
const draft = ref<FormatCategory>(empty())
const items = ref<FormatCategory[]>([])
const busy = ref(false)
async function refresh() {
  items.value = (await formatsApi.getCategories()).data.data
}
async function run(action:()=>Promise<unknown>) {
  if (busy.value) return
  busy.value = true
  try {
    await action()
    draft.value = empty()
    await refresh()
  } catch(error) {
    message.error(error instanceof Error?error.message:'Kategoriler alınamadı.')
  } finally { busy.value = false }
}
function save() {
  const item = {...draft.value,code:draft.value.code.trim().toUpperCase()}
  return run(()=>item.id?formatsApi.updateCategory(item.id,item):formatsApi.createCategory(item))
}
onMounted(()=>run(async()=>{}))
</script>

<template>
  <n-space vertical size="large">
    <n-card v-if="auth.can('categories.manage')" :title="draft.id?'Kategoriyi düzenle':'Yeni kategori'">
      <n-form @submit.prevent="save">
        <n-space align="end">
          <n-form-item label="Ad"><n-input v-model:value="draft.name" :maxlength="100" placeholder="Kategori adı" /></n-form-item>
          <n-form-item label="Kod"><n-input v-model:value="draft.code" :maxlength="50" placeholder="Ör. EVRAK" /></n-form-item>
          <n-form-item label="Sıra"><n-input-number v-model:value="draft.order" :precision="0" /></n-form-item>
          <n-form-item label="Renk"><input v-model="draft.color" type="color" aria-label="Kategori rengi" /></n-form-item>
          <n-form-item label="Simge"><n-input v-model:value="draft.icon" placeholder="İsteğe bağlı" /></n-form-item>
          <n-form-item>
            <n-space>
              <n-button type="primary" :loading="busy" attr-type="submit">Kaydet</n-button>
              <n-button v-if="draft.id" @click="draft=empty()">Vazgeç</n-button>
            </n-space>
          </n-form-item>
        </n-space>
      </n-form>
    </n-card>
    <n-card title="Kategoriler">
      <p v-if="!busy && !items.length">Henüz kategori yok.</p>
      <n-space v-for="item in items" :key="item.id" justify="space-between" align="center" style="padding: 10px 0">
        <n-space align="center">
          <n-tag :color="{borderColor:item.color}">{{ item.code }}</n-tag>
          <strong>{{ item.icon }} {{ item.name }}</strong>
        </n-space>
        <n-space v-if="auth.can('categories.manage')">
          <n-button :disabled="busy" @click="draft={...item}">Düzenle</n-button>
          <n-popconfirm @positive-click="run(()=>formatsApi.deleteCategory(item.id, item.revision))">
            <template #trigger><n-button :disabled="busy" type="error" secondary>Sil</n-button></template>
            {{ item.name }} kategorisi kaldırılsın mı?
          </n-popconfirm>
        </n-space>
      </n-space>
    </n-card>
  </n-space>
</template>
