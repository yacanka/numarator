// src/router/index.ts
import { createRouter, createWebHashHistory } from 'vue-router'
import { useAuthStore } from '@/stores/auth'

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: '/system',
      name: 'System',
      component: () => import('@/views/SystemView.vue'),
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
        {
          path: 'formats',
          name: 'Formats',
          component: () => import('@/views/FormatsView.vue'),
          meta: { title: 'Format Yönetimi', permission: 'formats.view' },
        },
        {
          path: 'categories',
          name: 'Categories',
          component: () => import('@/views/CategoriesView.vue'),
          meta: { title: 'Kategoriler ve Durumlar', permission: 'categories.view' },
        },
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
  if (to.meta.public) return
  const authStore = useAuthStore()

  if (!authStore.user) {
    try {
      await authStore.fetchUser()
    } catch {
      return { name: 'System' }
    }
  }

  if (!to.meta.public && !authStore.isAuthenticated) {
    return { name: 'System' }
  }

  if (to.meta.requiresAdmin && !authStore.isAdmin) {
    return { name: 'Dashboard' }
  }
  if (typeof to.meta.permission === 'string' && !authStore.can(to.meta.permission)) {
    if (to.meta.permission.startsWith('formats.') && authStore.can('formats.view')) return { name: 'Formats' }
    if (authStore.can('dashboard.view')) return { name: 'Dashboard' }
    if (authStore.can('formats.view')) return { name: 'Formats' }
    if (authStore.can('documents.view')) return { name: 'Documents' }
    return { name: 'Settings' }
  }
})

export default router
