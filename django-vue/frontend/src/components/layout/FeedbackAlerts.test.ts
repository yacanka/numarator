import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createVueHarness, deferred, flushPromises } from '../../../test-support/vue.ts'

const path = '@/components/layout/FeedbackAlerts.vue'
const first = { id: '1', code: 'thanks' }
const second = { id: '2', code: 'resolved' }

test('receipts wait for announcements and a rendered alert, deletion cancels the next alert', async t => {
  const seen: string[] = []
  let pending = [first, second]
  let expire: () => void
  const harness = createVueHarness({ '@/api/feedback': { feedbackApi: {
    pending: async () => pending,
    acknowledge: async (reply: typeof first) => seen.push(reply.id),
  } } }, { setTimeout: (fn: () => void, delay: number) => {
    assert.equal(delay, 5000)
    expire = fn
  } })
  const view = harness.mount(path, { ready: false, manager: false })
  t.after(view.unmount)
  await flushPromises()
  assert.deepEqual(seen, [])
  view.props.ready = true
  await flushPromises()
  assert.equal(view.state.current.id, '1')
  assert.deepEqual(seen, ['1'])
  pending = []
  expire!()
  await flushPromises()
  assert.equal(view.state.current, undefined)
  assert.deepEqual(seen, ['1'])
})

test('logout before pending resolves sends no receipt', async () => {
  const load = deferred<any[]>()
  let seen = 0
  const harness = createVueHarness({ '@/api/feedback': { feedbackApi: {
    pending: () => load.promise, acknowledge: async () => seen++,
  } } })
  const view = harness.mount(path, { ready: true, manager: false })
  view.unmount()
  load.resolve([first])
  await flushPromises()
  assert.equal(seen, 0)
})
