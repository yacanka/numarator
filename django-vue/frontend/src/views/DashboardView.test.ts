import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createVueHarness, deferred, flushPromises } from '../../test-support/vue.ts'
import { getStatuses } from '../../test-support/fixtures.ts'

test('recent tabs discard stale responses, copy the selected number and retry independently', async context => {
  const mine = deferred<any>()
  const copied: string[] = []
  const calls: string[] = []
  const result = (number: string) => ({ data: { data: [
    { id: number, document_number: number, generated_at: '2026-01-02T10:00:00Z' },
  ] } })
  const harness = createVueHarness({
    '@/api/documents': { documentsApi: { async getRecent(scope: string) {
      calls.push(scope)
      if (calls.length === 1) return mine.promise
      if (calls.length === 3) throw new Error('offline')
      return result(scope === 'mine' ? 'MAN-1' : 'API-2')
    } } },
  }, { AbortController, navigator: { clipboard: { writeText: (text: string) => copied.push(text) } } })
  const view = harness.mount('@/components/document/RecentDocuments.vue')
  context.after(view.unmount)
  view.state.scope = 'all'
  await flushPromises()
  mine.resolve(result('MAN-1'))
  await flushPromises()
  assert.equal(view.find('strong')?.text, 'API-2')
  await view.state.copy(view.state.rows[0].document_number)
  assert.deepEqual(copied, ['API-2'])
  view.state.scope = 'mine'
  await flushPromises()
  assert.equal(view.find('strong'), undefined)
  assert.equal(view.state.failed, true)
  view.state.retry++
  await flushPromises()
  assert.equal(view.find('strong')?.text, 'MAN-1')
  assert.deepEqual(calls, ['mine', 'all', 'mine', 'mine'])
})

test('a failed document count does not replace the format count with zero and can be retried', async context => {
  let offline = true
  const harness = createVueHarness({
    '@/stores/auth': { useAuthStore: () => ({ can: () => true }) },
    'vue-router': { useRouter: () => ({}) },
    '@/api/formats': { formatsApi: { getStats: async () => ({ data: { data: { total_formats: 3 } } }) } },
    '@/api/documents': { documentsApi: { getStatuses, async getStats() {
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
  assert.equal(view.state.statusLabel('active'), 'Geçerli')
  assert.equal(view.state.statusColor('active'), '#2476bc')
  assert.equal(view.find('NAlert'), undefined)
})

test('calendar starts in the correct weekday, includes empty days and supports keyboard navigation', async context => {
  const days = [0, 1, 2, 3, 4].map((count, i) => ({ date: '2026-01-0' + (i + 1), count }))
  const view = createVueHarness().mount('@/components/ActivityCalendar.vue', { days })
  context.after(view.unmount)
  assert.equal(view.state.cells[0].row, 5)
  assert.equal(view.state.cells[4].column, 3)
  assert.equal(view.state.total, 10)
  assert.deepEqual(Array.from(view.state.cells, (cell: any) => cell.level), [0, 1, 2, 3, 4])
  view.state.navigate({ key: 'ArrowUp', preventDefault() {} })
  await flushPromises()
  assert.equal(view.state.cursor, 3)
})
