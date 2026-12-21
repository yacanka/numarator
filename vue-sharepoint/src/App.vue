<!-- src/App.vue -->
<script setup lang="ts">
import { computed } from 'vue'
import { NConfigProvider, NDialogProvider, NMessageProvider, darkTheme } from 'naive-ui'
import { usePreferencesStore } from '@/stores/preferences'
import { useDisplayModeStore } from '@/stores/displayMode'
import { useAuthStore } from '@/stores/auth'
import AccessHome from '@/views/AccessHome.vue'
import MaintenanceView from '@/views/MaintenanceView.vue'
import { maintenanceNotice, useMaintenanceWatch } from '@/stores/maintenance'
import { fetchNotice } from '@/api/maintenance'
import { sharePointRoot } from '@/host'

const auth = useAuthStore()
useMaintenanceWatch(() => auth.isAdmin, fetchNotice)
const shadow = sharePointRoot()
if (shadow) useDisplayModeStore()
const preferencesStore = usePreferencesStore()
const activeTheme = computed(() => preferencesStore.isDarkTheme ? darkTheme : null)
const themeOverrides = {
  common: {
    primaryColor: '#1890FF',
    primaryColorHover: '#40A9FF',
    primaryColorPressed: '#096DD9',
  },
}
</script>

<template>
  <n-config-provider
    :style-mount-target="shadow"
    :preflight-style-disabled="!!shadow"
    :theme="activeTheme"
    :theme-overrides="themeOverrides"
    :component-size="preferencesStore.componentSize"
  >
    <MaintenanceView v-if="maintenanceNotice" :notice="maintenanceNotice" />
    <n-message-provider v-else>
      <n-dialog-provider>
        <AccessHome v-if="auth.landing" :state="auth.landing" />
        <RouterView v-else />
      </n-dialog-provider>
    </n-message-provider>
  </n-config-provider>
</template>
