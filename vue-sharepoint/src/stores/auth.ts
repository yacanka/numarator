// src/stores/auth.ts
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { fetchCurrentUser, logoutSession, updateCurrentUser } from '@/api/auth'
import type { User, UserProfileUpdate } from '@/types'

export const useAuthStore = defineStore('auth', () => {
  const user = ref<User | null>(null)
  const sessionReady = ref(false)
  let checkedAnnouncements = false

  // Only suppress repeat checks on reload or layout remount. Acknowledgements live on the account.
  function beginAnnouncementCheck() {
    if (!user.value || checkedAnnouncements) return false
    checkedAnnouncements = true
    try {
      const id = String(user.value.id)
      const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
      const previous = sessionStorage.getItem('numarator_announcement_entry')
      sessionStorage.setItem('numarator_announcement_entry', id)
      return navigation?.type !== 'reload' || previous !== id
    } catch {
      return true
    }
  }
  const landing = ref<'denied' | 'offline' | 'signed-out' | null>(null)
  const systemDenied = ref(false)

  const isAuthenticated = computed(() => sessionReady.value)
  const isAdmin = computed(() => user.value?.is_staff === true)
  function can(code: string) {
    return isAdmin.value || user.value?.permissions?.includes(code) === true
  }
  const canManageFormats = computed(() => can('formats.edit'))
  const canWriteNumbers = computed(() => can('numbers.generate'))
  const fullName = computed(() => {
    if (!user.value) return ''
    return `${user.value.first_name} ${user.value.last_name}`.trim() || user.value.username
  })

  async function fetchUser() {
    const response = await fetchCurrentUser()
    user.value = response.data.data
    sessionReady.value = true
    landing.value = null
  }

  async function updateProfile(payload: UserProfileUpdate) {
    const response = await updateCurrentUser(payload)
    user.value = response.data.data
  }

  async function logout() {
    const response = await logoutSession()
    if (!response.data?.success) throw new Error('Çıkış doğrulanamadı')
    clearSession()
    landing.value = 'signed-out'
  }

  function clearSession() {
    checkedAnnouncements = false
    try { sessionStorage.removeItem('numarator_announcement_entry') } catch { /* Storage may be disabled. */ }
    user.value = null
    sessionReady.value = false
  }

  return { user, landing, systemDenied, isAuthenticated, isAdmin, can, canManageFormats, canWriteNumbers,
    beginAnnouncementCheck, fullName, logout, clearSession, fetchUser, updateProfile }
})
