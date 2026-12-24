<!-- src/views/DashboardView.vue -->
<script setup lang="ts">
import { ref, onMounted } from 'vue'
import {
  NAlert, NButton, NGrid, NGi, NStatistic, NCard, NSpin, NNumberAnimation,
  NSpace, NText, NIcon, NTag, NEmpty,
  NList, NListItem, NThing,
} from 'naive-ui'
import {
  DocumentTextOutline, CheckmarkCircleOutline,
  TodayOutline, CalendarOutline, GridOutline,
} from '@vicons/ionicons5'
import ActivityCalendar from '@/components/ActivityCalendar.vue'
import RecentDocuments from '@/components/document/RecentDocuments.vue'
import { useAuthStore } from '@/stores/auth'
import { canOpenPage } from '@/router/management'
import { formatsApi } from '@/api/formats'
import { documentsApi } from '@/api/documents'
import { useDocumentStatuses } from '@/composables/useDocumentStatuses'
import type { DashboardStats, DocumentStats } from '@/types'
import { useRouter } from 'vue-router'

const router = useRouter()
const auth = useAuthStore()
const loading = ref(false)
const formatStats = ref<DashboardStats | null>(null)
const docStats = ref<DocumentStats | null>(null)
const { statuses, statusLabel, statusColor } = useDocumentStatuses()

function openDay(date: string) {
  if (auth.can('documents.view')) {
    void router.push({ path: '/documents', query: { date_from: date, date_to: date } })
  }
}

async function loadStats() {
  if (loading.value) return
  loading.value = true
  const [formats, documents] = await Promise.allSettled([
    formatsApi.getStats(), documentsApi.getStats(),
  ])
  formatStats.value = formats.status === 'fulfilled' ? formats.value.data.data : null
  docStats.value = documents.status === 'fulfilled' ? documents.value.data.data : null
  loading.value = false
}

onMounted(loadStats)
</script>

<template>
  <div>
    <n-space vertical size="large">
      <!-- Page Title -->
      <div>
        <n-text tag="h1" style="margin: 0; font-size: 24px; font-weight: 600">
          Dashboard
        </n-text>
        <n-text depth="3">Belge numarası sistemi genel durumu</n-text>
      </div>

      <n-alert v-if="!loading && (!formatStats || !docStats)" type="error" role="alert">
        {{ !formatStats && !docStats ? 'İstatistikler' : !formatStats ? 'Format istatistikleri' : 'Belge istatistikleri' }}
        yüklenemedi.
        <n-button size="small" @click="loadStats">Tekrar dene</n-button>
      </n-alert>
      <!-- Stats Cards -->
      <n-spin :show="loading">
        <n-grid :cols="4" :x-gap="16" :y-gap="16" responsive="screen" :item-responsive="true">
          <n-gi v-if="formatStats" span="4 m:2 l:1">
            <n-card>
              <n-statistic label="Toplam Format">
                <template #prefix>
                  <n-icon :component="GridOutline" color="#1890ff" />
                </template>
                <n-number-animation :from="0" :to="formatStats?.total_formats || 0" />
              </n-statistic>
              <div style="margin-top: 8px">
                <n-tag type="success" size="small">
                  {{ formatStats?.active_formats || 0 }} Aktif
                </n-tag>
              </div>
            </n-card>
          </n-gi>

          <n-gi v-if="docStats" span="4 m:2 l:1">
            <n-card>
              <n-statistic label="Toplam Belge">
                <template #prefix>
                  <n-icon :component="DocumentTextOutline" color="#52c41a" />
                </template>
                <n-number-animation :from="0" :to="docStats?.total_generated || 0" />
              </n-statistic>
              <div style="margin-top: 8px">
                <n-tag size="small" :color="{ borderColor: statusColor('active') }">
                  {{ docStats?.active_count || 0 }} {{ statusLabel('active') }}
                </n-tag>
              </div>
            </n-card>
          </n-gi>

          <n-gi v-if="docStats" span="4 m:2 l:1">
            <n-card>
              <n-statistic label="Bugün Oluşturulan">
                <template #prefix>
                  <n-icon :component="TodayOutline" color="#faad14" />
                </template>
                <n-number-animation :from="0" :to="docStats?.today_count || 0" />
              </n-statistic>
              <div style="margin-top: 8px">
                <n-tag size="small">Bu Hafta: {{ docStats?.this_week_count || 0 }}</n-tag>
              </div>
            </n-card>
          </n-gi>

          <n-gi v-if="docStats" span="4 m:2 l:1">
            <n-card>
              <n-statistic label="Bu Ay">
                <template #prefix>
                  <n-icon :component="CalendarOutline" color="#722ed1" />
                </template>
                <n-number-animation :from="0" :to="docStats?.this_month_count || 0" />
              </n-statistic>
              <div style="margin-top: 8px">
                <n-tag size="small" :color="{ borderColor: statusColor('cancelled') }">
                  {{ docStats?.cancelled_count || 0 }} {{ statusLabel('cancelled') }}
                </n-tag>
              </div>
            </n-card>
          </n-gi>
        </n-grid>

      <n-space v-if="docStats && statuses.some(item => !item.system)" aria-label="Duruma göre belgeler" style="margin-top: 16px">
        <span v-for="item in statuses" :key="item.code" class="status-label" :style="{ '--status-color': item.color }">
          {{ item.name }} · {{ item.document_count }}
        </span>
      </n-space>

      </n-spin>

      <recent-documents v-if="auth.user && auth.can('dashboard.view') && auth.can('documents.view')"
        :key="auth.user.id" />

      <!-- Bottom Row -->
      <n-spin :show="loading">
        <n-grid v-if="docStats" :cols="2" :x-gap="16" :y-gap="16" responsive="screen" :item-responsive="true">
          <n-gi v-if="docStats.activity?.length" span="2" style="min-width: 0">
            <n-card title="Günlük aktivite">
              <activity-calendar :days="docStats.activity" :can-open="auth.can('documents.view')" @select="openDay" />
            </n-card>
          </n-gi>
          <!-- Top Formats -->
          <n-gi span="2">
            <n-card title="En Çok Kullanılan Formatlar">
              <template #header-extra>
                <n-button v-if="canOpenPage(auth.can, 'formats.view')" text type="primary"
                  @click="router.push('/formats')"
                >
                  Tümünü Gör
                </n-button>
              </template>

              <template v-if="docStats?.by_format?.length">
                <n-list>
                  <n-list-item
                    v-for="item in docStats.by_format.slice(0, 5)"
                    :key="item.format__code"
                  >
                    <n-thing :title="item.format__name">
                      <template #description>
                        <n-tag size="small" style="font-family: monospace">
                          {{ item.format__code }}
                        </n-tag>
                      </template>
                      <template #header-extra>
                        <n-text strong style="color: #1890ff">
                          {{ item.count.toLocaleString() }}
                        </n-text>
                      </template>
                    </n-thing>
                  </n-list-item>
                </n-list>
              </template>
              <n-empty v-else description="Henüz veri yok" />
            </n-card>
          </n-gi>

        </n-grid>
      </n-spin>
    </n-space>
  </div>
</template>
