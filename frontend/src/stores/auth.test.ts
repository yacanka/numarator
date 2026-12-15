import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPinia } from 'pinia'
import { createVueHarness, deferred } from '../../test-support/vue.ts'

test('dashboard and number access follow current grants, independent of the role name', async () => {
  const user = { role: 'format_manager', permissions: ['documents.view'], is_staff: false }
  const api = { fetchCurrentUser: async () => ({ data: { data: { ...user } } }) }
  const harness = createVueHarness({ '@/api/auth': api })
  const auth = harness.loadModule('@/stores/auth').useAuthStore(createPinia())
  assert.equal(auth.can('documents.view'), false)
  await auth.fetchUser()
  assert.equal(auth.can('documents.view'), true)
  assert.equal(auth.can('dashboard.view'), false)
  assert.equal(auth.can('numbers.generate'), false)
  user.permissions = ['dashboard.view']
  await auth.fetchUser()
  assert.equal(auth.can('documents.view'), false)
  assert.equal(auth.can('dashboard.view'), true)
  user.is_staff = true
  await auth.fetchUser()
  assert.equal(auth.can('numbers.generate'), true)
})

test('logout preserves the session while pending and after a failed request until a retry succeeds', async () => {
  const pending = deferred<void>()
  let calls = 0
  const api = {
    fetchCurrentUser: async () => ({ data: { data: { username: 'operator' } } }),
    logoutSession: async () => {
      if (++calls === 1) await pending.promise
      return { data: { success: true } }
    },
  }
  const harness = createVueHarness({ '@/api/auth': api })
  const auth = harness.loadModule('@/stores/auth').useAuthStore(createPinia())
  await auth.fetchUser()
  const attempt = auth.logout()
  assert.equal(auth.isAuthenticated, true)
  pending.reject(new Error('offline'))
  await assert.rejects(attempt, /offline/)
  assert.equal(auth.user.username, 'operator')
  assert.equal(auth.isAuthenticated, true)
  await auth.logout()
  assert.equal(auth.user, null)
  assert.equal(auth.isAuthenticated, false)
})
