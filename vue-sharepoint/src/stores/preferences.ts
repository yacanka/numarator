// src/stores/preferences.ts
import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { applicationRoot } from '../host.ts'
import type { ThemePreference } from '@/types'

const THEME_STORAGE_KEY = 'numarator_theme'

function readThemePreference(): ThemePreference {
  // Preserve saved preferences from installations using the former application name.
  const storedTheme = localStorage.getItem(THEME_STORAGE_KEY) ?? localStorage.getItem('docnumber_theme')
  return storedTheme === 'dark' ? 'dark' : 'light'
}

export const usePreferencesStore = defineStore('preferences', () => {
  const theme = ref<ThemePreference>(readThemePreference())
  const isDarkTheme = computed(() => theme.value === 'dark')

  watch(theme, (nextTheme) => {
    localStorage.setItem(THEME_STORAGE_KEY, nextTheme)
    const root = applicationRoot()
    if (root) root.dataset.theme = nextTheme
  }, { immediate: true })

  function setTheme(nextTheme: ThemePreference) {
    theme.value = nextTheme
  }

  return { theme, isDarkTheme, setTheme }
})
