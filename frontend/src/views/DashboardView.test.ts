import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createVueHarness, flushPromises } from '../../test-support/vue.ts'

test('a failed document count does not replace the format count with zero and can be retried', async context => {
  let offline = true
  const harness = createVueHarness({
    '@/stores/auth': { useAuthStore: () => ({ can: () => true }) },
    'vue-router': { useRouter: () => ({}) },
    '@/api/formats': { formatsApi: { getStats: async () => ({ data: { data: { total_formats: 3 } } }) } },
    '@/api/documents': { documentsApi: { async getStats() {
      if (offline) throw new Error('unavailable')
      return { data: { data: { total_generated: 12 } } }
    } } },
  })
  const view = harness.mount('@/views/DashboardView.vue')
  context.after(view.unmount)
  await flushPromises()
  assert.equal(view.state.formatStats.total_formats, 3)
  assert.equal(view.state.docStats, null)
  assert.ok(view.find('NAlert'))
  offline = false
  await view.state.loadStats()
  await flushPromises()
  assert.equal(view.state.docStats.total_generated, 12)
  assert.equal(view.find('NAlert'), undefined)
})
