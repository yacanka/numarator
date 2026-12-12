import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPinia } from 'pinia'
import { createVueHarness, deferred } from '../../test-support/vue.ts'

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
