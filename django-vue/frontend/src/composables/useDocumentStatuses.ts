import { computed } from 'vue'
import { useAuthStore } from '@/stores/auth'

export const documentStatusOptions = [
  { label: 'Aktif', value: 'active' },
  { label: 'Kullanıldı', value: 'used' },
  { label: 'İptal', value: 'cancelled' },
  { label: 'Süresi Doldu', value: 'expired' },
]

export function useDocumentStatuses() {
  const auth = useAuthStore()
  function maySetStatus(status: string) {
    return auth.can(status === 'cancelled' ? 'numbers.cancel' : 'numbers.status')
  }
  const allowedStatuses = computed(() => documentStatusOptions.filter(item => maySetStatus(item.value)))
  return { maySetStatus, allowedStatuses }
}
