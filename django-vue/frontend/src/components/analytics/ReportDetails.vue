<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NCard, NEmpty, NPagination, NRadioButton, NRadioGroup } from 'naive-ui'
import type { AnalysisReport } from '@/types/analytics'
import { number, percent } from './periods'

const props = defineProps<{ report: AnalysisReport }>()
const order = ref<'high' | 'low'>('high')
const formatPage = ref(1)
const userPage = ref(1)
const pageSize = 6
const formats = computed(() => {
  const rows = props.report.formats.filter(row => row.count > 0)
  return rows.sort((a, b) => (order.value === 'high' ? b.count - a.count : a.count - b.count) ||
    a.code.localeCompare(b.code, 'tr'))
})
const ranked = computed(() => formats.value.slice((formatPage.value - 1) * pageSize, formatPage.value * pageSize))
const users = computed(() => props.report.users.slice((userPage.value - 1) * pageSize, userPage.value * pageSize))
const max = computed(() => Math.max(1, ...ranked.value.map(row => row.count)))
const date = new Intl.DateTimeFormat('tr-TR', { timeZone: 'Europe/Istanbul', dateStyle: 'short', timeStyle: 'short' })
watch(order, () => { formatPage.value = 1 })
watch(() => props.report, () => { formatPage.value = userPage.value = 1 })
const ring = computed(() => {
  let offset = 0
  const stops = props.report.statuses.filter(s => s.count).map(s => {
    const start = offset
    offset += (s.count / props.report.total) * 100
    return s.color + ' ' + start + '% ' + offset + '%'
  })
  return 'conic-gradient(' + stops.join(', ') + ')'
})
</script>

<template>
  <n-card size="small">
    <h2>Durum dağılımı</h2>
    <div class="distribution">
      <div class="ring" :style="{ background: ring }" aria-hidden="true">
        <div><strong>{{ number(report.total) }}</strong><span>Numara</span></div>
      </div>
      <div class="legend">
        <div v-for="item in report.statuses" :key="item.code" class="item">
          <i :style="{ backgroundColor: item.color }" /><span>{{ item.name }}</span>
          <b>{{ number(item.count) }}</b><span>{{ percent(item.count, report.total) }}</span>
        </div>
      </div>
    </div>
  </n-card>
  <n-card size="small">
    <h2>Entegrasyon analizi</h2>
    <div class="sources">
      <span>Arayüz<b>{{ percent(report.manual, report.total) }}</b></span>
      <span>Entegrasyon<b>{{ percent(report.integration, report.total) }}</b></span>
    </div>
    <div class="split"><div :style="{ width: (100 * report.manual / report.total) + '%' }" /></div>
    <div class="sources">
      <span>{{ number(report.manual) }} numara</span>
      <span>{{ number(report.integration) }} numara</span>
    </div>
  </n-card>
  <n-card size="small">
    <div class="heading">
      <h2>Format analizi</h2>
      <n-radio-group v-model:value="order" size="small" aria-label="Format sıralaması">
        <n-radio-button value="high">En çok</n-radio-button>
        <n-radio-button value="low">En az</n-radio-button>
      </n-radio-group>
    </div>
    <div v-for="item in ranked" :key="item.id" class="rank">
      <div class="heading">
        <span><strong>{{ item.code }}</strong> · {{ item.name }}</span>
        <b>{{ number(item.count) }}</b>
      </div>
      <div class="track"><div :style="{ width: (item.count / max * 100) + '%' }" /></div>
    </div>
    <n-pagination v-if="formats.length > pageSize" v-model:page="formatPage" simple :page-count="Math.ceil(formats.length / pageSize)" />
  </n-card>
  <n-card size="small">
    <h2>Kullanıcı analizi</h2>
    <p>Yalnızca arayüzden yapılan üretimler</p>
    <n-empty v-if="!users.length" description="Arayüzden üretim bulunamadı." />
    <template v-else>
      <table>
        <thead><tr><th>Kullanıcı</th><th>Son üretim</th><th>Adet</th></tr></thead>
        <tbody>
          <tr v-for="item in users" :key="item.id">
            <td>{{ item.username || 'Kullanıcı #' + item.id }}</td>
            <td>{{ date.format(new Date(item.last_at)) }}</td>
            <td>{{ number(item.count) }}</td>
          </tr>
        </tbody>
      </table>
      <n-pagination v-if="report.users.length > pageSize" v-model:page="userPage" simple :page-count="Math.ceil(report.users.length / pageSize)" />
    </template>
  </n-card>
</template>

<style scoped>
h2 { margin: 0; font-size: 17px; }
p { opacity: .72; font-size: 13px; margin: 4px 0 10px; }
.distribution { display: flex; flex-wrap: wrap; gap: 24px; align-items: center; justify-content: center; margin-top: 18px; }
.ring { width: 134px; height: 134px; padding: 15px; box-sizing: border-box; border-radius: 50%; }
.ring div { width: 100%; height: 100%; display: grid; align-content: center; text-align: center;
  background: var(--app-surface-bg); border-radius: inherit; font-size: 12px; }
.ring strong { font-size: 17px; overflow-wrap: anywhere; }
.legend { flex: 1 1 200px; min-width: 0; }
.item { display: grid; gap: 8px; grid-template-columns: 9px 1fr auto minmax(54px,auto); align-items: center; padding: 5px 0; }
.item i { width: 9px; height: 9px; border-radius: 50%; }
.item span:last-child { text-align: right; opacity: .8; }
.sources, .heading { display: flex; gap: 8px; justify-content: space-between; align-items: center; flex-wrap: wrap; }
.sources { margin-top: 12px; font-size: 13px; }
.sources span:last-child { text-align: right; }
.sources b { display: block; font-size: 23px; margin-top: 6px; }
.split, .track { background: #0b9e8f; margin-top: 12px; height: 14px; border-radius: 9px; overflow: hidden; }
.split div, .track div { height: 100%; background: #4786ed; }
.rank { margin: 14px 0; font-size: 13px; }
.track { height: 5px; background: #8495ad2a; margin-top: 5px; }
.track div { min-width: 2px; border-radius: inherit; }
span, td { overflow-wrap: anywhere; }
table { width: 100%; text-align: left; border-collapse: collapse; font-size: 13px; margin-bottom: 10px; }
th, td { padding: 8px 4px; border-bottom: 1px solid #8595a72b; }
th { opacity: .75; font-weight: 500; }
th:last-child, td:last-child { text-align: right; font-weight: 600; }
</style>
