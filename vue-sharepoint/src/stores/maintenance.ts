import { onMounted, onUnmounted, shallowRef } from 'vue'

export type Notice = { title: string; description: string }
export const maintenanceNotice = shallowRef<Notice | null>(null)

/** Catch idle tabs too. Interactive requests enforce the same check independently. */
export function useMaintenanceWatch(isAdmin: () => boolean, fetchNotice: () => Promise<Notice | null>) {
  let timer: number
  let pending = false
  async function check() {
    if (document.hidden || pending || isAdmin() || maintenanceNotice.value) return
    pending = true
    try {
      const notice = await fetchNotice()
      if (notice && !isAdmin()) maintenanceNotice.value = notice
    } catch {
      // A transient outage is not a maintenance announcement. Retry on the next tick.
    } finally {
      pending = false
    }
  }
  onMounted(() => {
    timer = window.setInterval(check, 30000)
    document.addEventListener('visibilitychange', check)
  })
  onUnmounted(() => {
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', check)
  })
}
