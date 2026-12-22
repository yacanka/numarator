// src/router/index.ts
import { createRouter, createWebHashHistory } from 'vue-router'
import { canOpenPage, managementTabs } from './management'
import { useAuthStore } from '@/stores/auth'
import { maintenanceNotice } from '@/stores/maintenance'
import { isSiteOwner } from '@/runtime'
import { SpError } from '@/sharepoint/store'

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: '/system',
      name: 'System',
      component: () => import('@/views/SystemView.vue'),
      meta: { requiresAdmin: true },
    },
    {
      path: '/',
      component: () => import('@/components/layout/AppLayout.vue'),
      meta: { requiresAuth: true },
      children: [
        {
          path: '',
          name: 'Dashboard',
          component: () => import('@/views/DashboardView.vue'),
          meta: { title: 'Dashboard' },
        },
        {
          path: 'production',
          name: 'Production',
          component: () => import('@/views/ProductionView.vue'),
          meta: { title: 'Üretim', permission: 'numbers.generate' },
        },
        ...managementTabs.map(({ name, path, permission }) => ({
          path, name,
          component: () => import('@/views/ManagementView.vue'),
          meta: { title: 'Yönetim', permission },
        })),
        {
          path: 'formats/:id/versions',
          name: 'Versions',
          component: () => import('@/views/FormatDetailView.vue'),
          meta: { title: 'Sürüm geçmişi', permission: 'formats.view' },
        },
        {
          path: 'formats/new',
          name: 'FormatNew',
          component: () => import('@/views/FormatBuilderView.vue'),
          meta: { title: 'Yeni Format', permission: 'formats.create' },
        },
        {
          path: 'formats/:id/edit',
          name: 'FormatEdit',
          component: () => import('@/views/FormatBuilderView.vue'),
          meta: { title: 'Format Düzenle', permission: 'formats.edit' },
        },
        {
          path: 'documents',
          name: 'Documents',
          component: () => import('@/views/DocumentsView.vue'),
          meta: { title: 'Belgeler', permission: 'documents.view' },
        },
        {
          path: 'documents/:id',
          name: 'DocumentDetail',
          component: () => import('@/views/DocumentDetailView.vue'),
          meta: { title: 'Belge Detayı', permission: 'documents.view' },
        },
        {
          path: 'settings/announcements',
          name: 'Announcements',
          component: () => import('@/views/AnnouncementsView.vue'),
          meta: { title: 'Duyurular', requiresAdmin: true },
        },
        {
          path: 'settings/analytics',
          name: 'Analytics',
          component: () => import('@/views/AnalyticsView.vue'),
          meta: { title: 'Kullanım Analizi', requiresAdmin: true },
        },
        {
          path: 'settings/users',
          name: 'Users',
          component: () => import('@/views/UsersView.vue'),
          meta: { title: 'Kullanıcılar', requiresAdmin: true },
        },
        {
          path: 'settings/integrations',
          alias: '/settings/api-keys',
          name: 'Integrations',
          component: () => import('@/views/IntegrationsView.vue'),
          meta: { title: 'Entegrasyonlar', requiresAdmin: true },
        },
        {
          path: 'feedback',
          name: 'Feedback',
          component: () => import('@/views/FeedbackView.vue'),
          meta: { title: 'Geri Bildirim' },
        },
        {
          path: 'settings',
          name: 'Settings',
          component: () => import('@/views/SharePointSettingsView.vue'),
          meta: { title: 'Ayarlar' },
        },
      ],
    },
  ],
})

router.beforeEach(async (to) => {
  const authStore = useAuthStore()
  const home = to.name === 'Dashboard'
  const system = to.name === 'System'
  if (!home) authStore.systemDenied = false
  const redirectHome = { name: 'Dashboard', replace: true }

  // A blocked home must never mount the dashboard or retry a failed login in a redirect loop.
  if (authStore.landing) return home || redirectHome
  if (!authStore.user || system) {
    try {
      await authStore.fetchUser()
    } catch (error) {
      authStore.clearSession()
      if (maintenanceNotice.value) return
      const status = error instanceof SpError ? error.status : 0
      if (system || status === 404 || status === 503) {
        try {
          if (await isSiteOwner()) return system || { name: 'System', replace: true }
        } catch {
          // Ownership could not be verified. Do not reveal the setup screen.
        }
      }
      authStore.landing = [401, 403, 404].includes(status) ? 'denied' : 'offline'
      return home || redirectHome
    }
  }
  if (to.name === 'Feedback' && authStore.isAdmin && !authStore.user?.is_superuser) {
    return { name: 'Dashboard', replace: true }
  }
  if (to.meta.requiresAdmin && !authStore.isAdmin) {
    authStore.systemDenied = system
    return redirectHome
  }
  if (typeof to.meta.permission === 'string' && !canOpenPage(authStore.can, to.meta.permission)) {
    const formats = canOpenPage(authStore.can, 'formats.view')
    if (to.meta.permission.startsWith('formats.') && formats) return { name: 'Formats' }
    if (authStore.can('numbers.generate') && !formats) return { name: 'Production' }
    if (authStore.can('dashboard.view')) return { name: 'Dashboard' }
    if (formats) return { name: 'Formats' }
    if (authStore.can('documents.view')) return { name: 'Documents' }
    return { name: 'Settings' }
  }
})

export default router
