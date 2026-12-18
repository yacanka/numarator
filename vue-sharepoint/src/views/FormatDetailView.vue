<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NButton, NCard, NSpace, NText, useMessage } from 'naive-ui'
import { creatorName } from '../files/creator'
import { formatsApi } from '../api/formats'
import type { DocumentFormat } from '../types'

const route = useRoute()
const router = useRouter()
const message = useMessage()
const records = ref<{version:number;created_at:string;created_by:string;config:DocumentFormat}[]>([])
watch(()=>route.params.id,async(id,_,cleanup)=>{
  let stale = false
  cleanup(()=>{stale=true})
  records.value = []
  try {
    const response = await formatsApi.getVersions(String(id))
    if (!stale) records.value = response.data.data
  } catch { if (!stale) message.error('Sürüm geçmişi alınamadı.') }
},{immediate:true})
</script>

<template>
  <n-space vertical size="large">
    <n-button @click="router.push('/formats')">Formatlara dön</n-button>
    <n-card v-for="r in records" :key="r.version" :title="r.config.name+' · Sürüm '+r.version">
      <n-text depth="3">{{ creatorName(r.created_by) || '—' }} · {{ new Date(r.created_at).toLocaleString('tr-TR') }}</n-text>
      <p>{{ r.config.description }}</p>
      <details>
        <summary>Format ayarları ve segmentler</summary>
        <pre style="overflow:auto">{{ JSON.stringify(r.config,null,2) }}</pre>
      </details>
    </n-card>
  </n-space>
</template>
