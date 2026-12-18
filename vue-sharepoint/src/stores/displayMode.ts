import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { useAuthStore } from './auth'
import { applicationRoot, displayModeKey, setWindowed, sharePointRoot } from '../host'

export const useDisplayModeStore = defineStore('displayMode', () => {
  const auth = useAuthStore()
  const web = sharePointRoot() ? applicationRoot()?.dataset.webUrl : undefined
  const key = computed(() => displayModeKey(web, auth.user))
  const windowed = ref(false)

  function apply(value: boolean) {
    setWindowed(value)
    windowed.value = value
  }

  watch(key, current => {
    let saved = false
    try {
      saved = !!current && localStorage.getItem(current) === 'window'
    } catch {
      // If site storage is unavailable keep the default full-page layout.
    }
    apply(saved)
  }, { immediate: true })

  function select(mode: 'full' | 'window') {
    if (!key.value) return false
    apply(mode === 'window')
    try {
      localStorage.setItem(key.value, mode)
      return true
    } catch {
      return false
    }
  }

  return {
    available: computed(() => !!key.value),
    mode: computed(() => windowed.value ? 'window' : 'full'),
    select,
  }
})
