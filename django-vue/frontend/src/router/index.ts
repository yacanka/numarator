// src/router/index.ts
import { createRouter, createWebHistory } from 'vue-router'
import { canOpenPage, managementTabs } from './management'
import { useAuthStore } from '@/stores/auth'
import { fetchNotice } from '@/api/maintenance'
import { maintenanceNotice } from '@/stores/maintenance'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/register',
      name: 'Register',
      component: () => import('@/views/RegisterView.vue'),
      meta: { public: true },
    },
    {
      path: '/login',
      name: 'Login',
      component: () => import('@/views/LoginView.vue'),
      meta: { public: true },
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
          meta: { title: 'Dashboard', permission: 'dashboard.view' },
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
          path: 'settings/api-keys',
          name: 'ApiKeys',
          component: () => import('@/views/ApiKeysView.vue'),
          meta: { title: 'API Anahtarları', requiresAdmin: true },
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
          component: () => import('@/views/SettingsView.vue'),
          meta: { title: 'Ayarlar' },
        },
      ],
    },
  ],
})

router.beforeEach(async (to) => {
  const authStore = useAuthStore()
  if (to.meta.public && !authStore.isAdmin) {
    try {
      maintenanceNotice.value = await fetchNotice()
    } catch {
      // Login and registration still enforce maintenance on the server.
    }
    if (maintenanceNotice.value || to.name === 'Register') return
  }

  if (!authStore.user) {
    try {
      await authStore.fetchUser()
    } catch {
      // The notice replaces RouterView. Preserve the original URL for a retry.
      if (maintenanceNotice.value) return
      if (!to.meta.public) return { name: 'Login', query: { redirect: to.fullPath } }
    }
  }

  if (!to.meta.public && !authStore.isAuthenticated) {
    return { name: 'Login', query: { redirect: to.fullPath } }
  }

  if (to.name === 'Feedback' && authStore.isAdmin && !authStore.user?.is_superuser) {
    return { name: 'Dashboard', replace: true }
  }
  if (to.meta.requiresAdmin && !authStore.isAdmin) {
    return { name: 'Dashboard' }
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
