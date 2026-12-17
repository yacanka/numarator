<!-- src/components/layout/AppLayout.vue -->
<script setup lang="ts">
import { h, ref, computed, watch, provide, shallowRef } from 'vue'
import { beforeLogoutKey } from '@/composables/useFormatGuard'
import { useRouter, useRoute } from 'vue-router'
import {
  NLayout, NLayoutSider, NLayoutContent, NLayoutHeader,
  NIcon, NText, NAvatar, NDropdown, NSpace, NButton, NAlert,
  NBreadcrumb, NBreadcrumbItem, NTag,
} from 'naive-ui'
import {
  GridOutline, DocumentTextOutline, SettingsOutline, BarcodeOutline, PricetagsOutline,
  BarChartOutline, LogOutOutline, PersonOutline,
  ChevronDownOutline, KeyOutline, PeopleOutline,
} from '@vicons/ionicons5'
import { useNarrowScreen } from '@/composables/useNarrowScreen'
import { useAuthStore } from '@/stores/auth'

const router = useRouter()
const route = useRoute()
const authStore = useAuthStore()

const collapsed = ref(false)
const narrow = useNarrowScreen()
const drawer = ref<HTMLDialogElement>()
const signingOut = ref(false)
const logoutError = ref(false)
watch(() => route.fullPath, () => {
  if (narrow.value) drawer.value?.close()
})

const menuOptions = computed(() => [
  ...(authStore.can('dashboard.view') ? [{
    label: 'Dashboard',
    key: '/',
    icon: () => h(NIcon, null, { default: () => h(BarChartOutline) }),
  }] : []),
  ...(authStore.can('numbers.generate') ? [{
    label: 'Üretim',
    key: '/production',
    icon: () => h(NIcon, null, { default: () => h(BarcodeOutline) }),
  }] : []),
  ...(authStore.can('formats.view') ? [{
    label: 'Format Yönetimi',
    key: '/formats',
    icon: () => h(NIcon, null, { default: () => h(GridOutline) }),
  }] : []),
  ...(authStore.can('categories.view') ? [{
    label: 'Kategoriler ve Durumlar',
    key: '/categories',
    icon: () => h(NIcon, null, { default: () => h(PricetagsOutline) }),
  }] : []),
  ...(authStore.can('documents.view') ? [{
    label: 'Belgeler',
    key: '/documents',
    icon: () => h(NIcon, null, { default: () => h(DocumentTextOutline) }),
  }] : []),
  ...(authStore.isAdmin ? [{
    label: 'Kullanıcılar',
    key: '/settings/users',
    icon: () => h(NIcon, null, { default: () => h(PeopleOutline) }),
  }, {
    label: 'Entegrasyonlar',
    key: '/settings/integrations',
    icon: () => h(NIcon, null, { default: () => h(KeyOutline) }),
  }] : []),
  {
    label: 'Sistem ve kurtarma',
    key: '/system',
    icon: () => h(NIcon, null, { default: () => h(BarChartOutline) }),
  },
  {
    label: 'Ayarlar',
    key: '/settings',
    icon: () => h(NIcon, null, { default: () => h(SettingsOutline) }),
  },
])

const beforeLogout = shallowRef<() => Promise<boolean>>()
provide(beforeLogoutKey, beforeLogout)

const userDropdownOptions = [
  { label: 'Profil', key: 'profile', icon: () => h(NIcon, null, { default: () => h(PersonOutline) }) },
  { type: 'divider', key: 'd1' },
  { label: 'Uygulamadan çık', key: 'logout', icon: () => h(NIcon, null, { default: () => h(LogOutOutline) }) },
]

async function handleUserAction(key: string) {
  if (key === 'profile') return router.push('/settings')
  if (key !== 'logout' || signingOut.value) return

  logoutError.value = false
  signingOut.value = true
  try {
    if (beforeLogout.value && !await beforeLogout.value()) return
    await authStore.logout()
    await router.replace('/system')
  } catch {
    logoutError.value = true
  } finally {
    signingOut.value = false
  }
}
</script>

<template>
  <n-layout has-sider style="height: 100dvh">
    <component
      :is="narrow ? 'dialog' : NLayoutSider"
      ref="drawer"
      class="sidebar"
      v-bind="narrow ? {} : { bordered: true, collapseMode: 'width', collapsedWidth: 64, width: 240, collapsed }"
    >
      <div class="sidebar-logo" :class="{ collapsed: collapsed && !narrow }">
        <n-button v-if="narrow" @click="drawer?.close()">Kapat</n-button>
        <n-button v-else quaternary :aria-label="collapsed ? 'Menüyü genişlet' : 'Menüyü daralt'"
          :aria-expanded="!collapsed" @click="collapsed = !collapsed">☰</n-button>
        <img v-if="!collapsed || narrow" src="../../assets/numarator.svg" width="28" height="28" alt="" />
        <n-text v-if="!collapsed || narrow" strong>Numarator</n-text>
      </div>
      <nav aria-label="Ana menü">
        <RouterLink
          v-for="item in menuOptions" :key="item.key" :to="item.key"
          :title="item.label" :aria-label="item.label"
          @click="narrow && drawer?.close()"
        >
          <component :is="item.icon" />
          <span v-if="!collapsed || narrow">{{ item.label }}</span>
        </RouterLink>
      </nav>
    </component>

    <!-- Main Content Area -->
    <n-layout>
      <!-- Header -->
      <n-layout-header
        bordered
        class="app-header"
      >
        <n-button v-if="narrow" aria-label="Menüyü aç" @click="drawer?.showModal()">☰</n-button>
        <n-breadcrumb v-else>
          <n-breadcrumb-item>Ana Sayfa</n-breadcrumb-item>
          <n-breadcrumb-item>{{ route.meta.title }}</n-breadcrumb-item>
        </n-breadcrumb>

        <n-space align="center">
          <n-tag v-if="!narrow" type="success" size="small">v1.3.0</n-tag>
          <n-dropdown
            :options="userDropdownOptions"
            @select="handleUserAction"
            trigger="click"
          >
            <button type="button" class="account" aria-label="Kullanıcı menüsü" :disabled="signingOut">
              <n-avatar round size="small" style="background: #1890ff">
                {{ authStore.fullName?.[0]?.toUpperCase() || 'U' }}
              </n-avatar>
              <n-text class="account-name">{{ authStore.fullName }}</n-text>
              <n-icon :component="ChevronDownOutline" size="14" />
            </button>
          </n-dropdown>
        </n-space>
      </n-layout-header>

      <!-- Page Content -->
      <n-layout-content
        content-style="padding: clamp(12px, 3vw, 24px); background: var(--app-content-bg); min-height: calc(100vh - 64px)"
      >
        <n-alert v-if="logoutError" type="error" role="alert" style="margin-bottom: 16px">
          Çıkış doğrulanamadı. Oturumunuz açık olabilir.
          <n-button @click="handleUserAction('logout')">Çıkışı tekrar dene</n-button>
        </n-alert>
        <RouterView />
      </n-layout-content>
    </n-layout>
  </n-layout>
</template>

<style scoped>
.app-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 64px;
  padding: 0 24px;
  background: var(--app-surface-bg);
}

.sidebar-logo {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 20px 18px;
  border-bottom: 1px solid rgba(255,255,255,0.1);
  overflow: hidden;
  white-space: nowrap;
}

.sidebar-logo.collapsed {
  justify-content: center;
  padding: 20px 0;
}

dialog.sidebar {
  margin: 0;
  border: 0;
  padding: 0;
  height: 100dvh;
  max-height: 100dvh;
  width: min(280px, 86vw);
  background: var(--app-surface-bg);
  color: var(--app-text-color);
}
dialog::backdrop { background: rgb(0 0 0 / 45%); }
nav a, .account {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--app-text-color);
  border-radius: 6px;
  min-height: 44px;
}
nav a {
  margin: 4px 8px;
  padding: 0 14px;
  text-decoration: none;
}
nav a:hover, nav .router-link-exact-active, .account:hover { background: rgb(24 144 255 / 14%); }
.account { border: none; background: transparent; cursor: pointer; font: inherit; }
.account-name { max-width: min(40vw, 230px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
nav a:focus-visible, .account:focus-visible { outline: 2px solid #1677d2; }
@media (max-width: 800px) {
  .app-header { padding: 0 12px; }
}
</style>
