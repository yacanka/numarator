<!-- src/App.vue -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NButton, NConfigProvider, NDialogProvider, NGlobalStyle, NMessageProvider, darkTheme } from 'naive-ui'
import { useAuthStore } from '@/stores/auth'
import { maintenanceNotice, useMaintenanceWatch } from '@/stores/maintenance'
import { fetchNotice } from '@/api/maintenance'
import MaintenanceView from '@/views/MaintenanceView.vue'
import LoginView from '@/views/LoginView.vue'
import { usePreferencesStore } from '@/stores/preferences'

const preferencesStore = usePreferencesStore()
const auth = useAuthStore()
const adminLogin = ref(false)
watch(maintenanceNotice, () => { adminLogin.value = false })
useMaintenanceWatch(() => auth.isAdmin, fetchNotice)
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
    :theme="activeTheme"
    :theme-overrides="themeOverrides"
    :component-size="preferencesStore.componentSize"
  >
    <n-global-style />
    <MaintenanceView v-if="maintenanceNotice && !adminLogin" :notice="maintenanceNotice">
      <n-button text @click="adminLogin = true">Yönetici girişi</n-button>
    </MaintenanceView>
    <n-message-provider v-else>
      <n-dialog-provider>
        <LoginView v-if="maintenanceNotice" maintenance @back="adminLogin = false" />
        <RouterView v-else />
      </n-dialog-provider>
    </n-message-provider>
  </n-config-provider>
</template>
