<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { NAlert, NButton, NCard, NEmpty, NIcon, NSpin, NText } from 'naive-ui'
import { RefreshOutline } from '@vicons/ionicons5'
import { getAnalysis } from '@/api/analytics'
import AnalysisFilters from '@/components/analytics/AnalysisFilters.vue'
import ActivityCharts from '@/components/analytics/ActivityCharts.vue'
import ReportDetails from '@/components/analytics/ReportDetails.vue'
import { change, displayRange, duration, number, today, type DateRange } from '@/components/analytics/periods'
import type { AnalysisFilters as Filters, AnalysisReport } from '@/types/analytics'

interface Query {
  filters: Filters
  range: DateRange | null
  comparison: DateRange | null
}

const query = shallowRef<Query>()
const report = shallowRef<AnalysisReport>()
const previous = ref<number>()
const loading = ref(false)
const failed = ref(false)
let active: AbortController | undefined
const days = computed<DateRange>(() => query.value?.range ?? [report.value?.first_day ?? today(), today()])
const periodLabel = computed(() => query.value?.range ? displayRange(query.value.range) : 'Tüm zamanlar')
function fetchPeriod(filters: Filters, range: DateRange | null, signal: AbortSignal) {
  return getAnalysis({ ...filters, date_from: range?.[0], date_to: range?.[1] }, signal)
}

async function apply(filters: Filters, range: DateRange | null, comparison: DateRange | null) {
  active?.abort()
  const request = new AbortController()
  active = request
  query.value = { filters, range, comparison }
  loading.value = true
  failed.value = false
  report.value = undefined
  previous.value = undefined
  try {
    const [data, baseline] = await Promise.all([
      fetchPeriod(filters, range, request.signal),
      comparison ? fetchPeriod(filters, comparison, request.signal) : undefined,
    ])
    if (request.signal.aborted) return
    previous.value = baseline?.total
    report.value = data
  } catch {
    if (request.signal.aborted) return
    request.abort()
    failed.value = true
  } finally {
    if (active === request) loading.value = false
  }
}

function refresh() {
  const current = query.value
  if (current) void apply(current.filters, current.range, current.comparison)
}
onBeforeUnmount(() => active?.abort())
</script>

<template>
  <section class="analysis">
    <header>
      <div>
        <h1>Kullanım Analizi</h1>
        <n-text depth="3">Üretim hacmi, formatlar ve kullanım yoğunluğu</n-text>
      </div>
      <n-button aria-label="Yenile" :loading="loading" @click="refresh">
        <template #icon><n-icon :component="RefreshOutline" /></template><span class="refresh-label">Yenile</span>
      </n-button>
    </header>
    <AnalysisFilters @apply="apply" />
    <n-alert v-if="failed" type="error" role="alert">
      Rapor yüklenemedi. Filtreleri kontrol edip tekrar deneyin.
      <n-button size="small" @click="refresh">Tekrar dene</n-button>
    </n-alert>
    <div v-else-if="loading" class="loading" role="status"><n-spin size="medium" /> Rapor hazırlanıyor…</div>
    <template v-else-if="report && query">
      <div class="period">
        <h2>Genel bakış</h2>
        <span>{{ periodLabel }}{{ query.filters.generated_by ? ' · Yalnızca arayüz' : '' }}</span>
      </div>
      <div class="metrics">
        <n-card size="small">
          <n-text depth="2">Toplam üretim</n-text><strong>{{ number(report.total) }}</strong>
          <n-text depth="3">İptaller dahil</n-text>
        </n-card>
        <n-card size="small">
          <n-text depth="2">Günlük ortalama</n-text><strong>{{ number(report.total / duration(days)) }}</strong>
          <n-text depth="3">{{ number(duration(days)) }} gün</n-text>
        </n-card>
        <template v-if="query.comparison && previous !== undefined">
          <n-card size="small">
            <n-text depth="2">Karşılaştırma dönemi</n-text><strong>{{ number(previous) }}</strong>
            <n-text depth="3">{{ displayRange(query.comparison) }}</n-text>
          </n-card>
          <n-card size="small">
            <n-text depth="2">Üretim değişimi</n-text>
            <strong><n-text :type="report.total > previous ? 'success' : report.total < previous ? 'error' : 'default'">
              {{ change(report.total, previous) }}
            </n-text></strong>
            <n-text depth="3">{{ previous ? 'Toplam üretime göre' : 'Önceki dönemde üretim yok' }}</n-text>
          </n-card>
        </template>
      </div>
      <n-card v-if="!report.total"><n-empty description="Seçilen filtrelere uygun üretim bulunamadı." /></n-card>
      <div v-else class="charts">
        <ActivityCharts :report="report" :range="days" />
        <ReportDetails :report="report" />
      </div>
    </template>
  </section>
</template>

<style scoped>
.analysis { display: grid; gap: 16px; grid-template-columns: minmax(0, 1fr); font-variant-numeric: tabular-nums; }
header, .period { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; }
h1 { margin: 0; font-size: 24px; font-weight: 600; }
h2 { margin: 0; font-size: 18px; }
.period span { font-size: 13px; opacity: .82; }
.metrics, .charts { display: grid; gap: 14px; }
.metrics { grid-template-columns: repeat(auto-fit, minmax(min(100%, 204px),1fr)); }
.charts { grid-template-columns: repeat(auto-fit,minmax(min(100%, 420px), 1fr)); }
.metrics strong { font-size: 28px; font-weight: 650; display: block; line-height: 1.6; }
.metrics :deep(.n-card:first-child) { border-top: 3px solid #4786ed; }
.metrics :deep(.n-card__content > .n-text:last-child) { font-size: 13px; }
.loading { display: flex; gap: 14px; align-items: center; justify-content: center; padding: 56px 0; }
@media (max-width: 540px) {
  header { flex-wrap: nowrap; }
  .refresh-label { display: none; }
  .metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .metrics strong { font-size: 21px; overflow-wrap: anywhere; }
  .metrics :deep(.n-card__content) { padding: 10px; }
}
</style>
