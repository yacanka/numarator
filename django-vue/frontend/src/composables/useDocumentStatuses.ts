import { computed, h, onBeforeUnmount, onMounted, ref } from 'vue'
import { useMessage, type SelectOption, type SelectGroupOption } from 'naive-ui'
import { documentsApi } from '@/api/documents'
import { useAuthStore } from '@/stores/auth'
import type { DocumentStatus } from '@/types'

export function renderStatusOption(option: SelectOption | SelectGroupOption) {
  const label = String(option.label ?? '')
  if (typeof option.color !== 'string') return label
  return h('span', { class: 'status-label', style: { '--status-color': option.color }, title: label }, label)
}

export function useDocumentStatuses() {
  const auth = useAuthStore()
  const message = useMessage()
  const statuses = ref<DocumentStatus[]>([])
  const byCode = computed(() => new Map(statuses.value.map(item => [item.code, item])))
  const documentStatusOptions = computed(() => statuses.value.map(({ code, name, color }) => (
    { label: name, value: code, color }
  )))
  let version = 0

  async function refreshStatuses() {
    const current = ++version
    try {
      const { data } = await documentsApi.getStatuses()
      if (current === version) statuses.value = data.data
    } catch {
      if (current === version) message.error('Belge durumları alınamadı. Sayfayı yenileyin.')
    }
  }
  onMounted(() => {
    refreshStatuses()
    if (typeof window !== 'undefined') window.addEventListener('focus', refreshStatuses)
  })
  onBeforeUnmount(() => {
    version++
    if (typeof window !== 'undefined') window.removeEventListener('focus', refreshStatuses)
  })

  function statusLabel(code: string) {
    return byCode.value.get(code)?.name ?? code
  }
  function statusColor(code: string) {
    return byCode.value.get(code)?.color ?? '#888888'
  }
  function maySetStatus(status: string) {
    return byCode.value.has(status) && auth.can(status === 'cancelled' ? 'numbers.cancel' : 'numbers.status')
  }
  const allowedStatuses = computed(() => documentStatusOptions.value.filter(item => maySetStatus(item.value)))
  return { statuses, documentStatusOptions, maySetStatus, allowedStatuses, statusLabel, statusColor, refreshStatuses }
}
