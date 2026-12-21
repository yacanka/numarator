import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createVueHarness, deferred, flushPromises } from '../../test-support/vue.ts'

const slides = [1, 2, 3].map(i => ({
  id: String(i), revision: 'v' + i, title: 'Duyuru ' + i, description: 'Açıklama', kind: 'info',
}))
const original = {
  ...slides[0], active: true, users: [2], roles: [], audience: 'users', frequency: 'daily',
  starts_at: '2026-12-10T11:00:00Z', ends_at: null,
}
const dialog = '@/components/announcements/AnnouncementDialog.vue'
const admin = '@/views/AnnouncementsView.vue'

function setup(t: any, file: string, override = {}, isAdmin = true) {
  const calls: any[] = []
  const capture = async (...args: any[]) => { calls.push(JSON.parse(JSON.stringify(args))) }
  const harness = createVueHarness({
    '@/stores/auth': { useAuthStore: () => ({ isAdmin, user: { id: 7 } }) },
    '@/api/accounts': { accountsApi: {
      roles: async () => ({ data: { data: { roles: [{ name: 'Operatör', code: 'operator' }] } } }),
      users: async (page: number) => ({ data: {
        data: [{ id: page, username: 'test' + page, is_active: true }], pagination: { total_pages: 2 },
      } }),
    } },
    '@/api/announcements': {
      listAnnouncements: async () => [original],
      createAnnouncement: capture, updateAnnouncement: capture,
      pendingAnnouncements: async () => slides,
      acknowledgeAnnouncements: capture, ...override,
    },
  })
  const view = harness.mount(file)
  t.after(view.unmount)
  return { ...view, messages: harness.messages, calls }
}

test('opening or dismissing a slide never sends receipts', async t => {
  const { state, calls } = setup(t, dialog)
  await flushPromises()
  assert.equal(state.slides.length, 3)
  state.move(1)
  state.dismiss()
  assert.equal(state.slides.length, 0)
  await state.acknowledge()
  assert.equal(calls.length, 0)
})

test('receipts require viewing all slides and confirming from the last one', async t => {
  const { state, calls } = setup(t, dialog)
  await flushPromises()
  state.move(2)
  await state.acknowledge()
  assert.equal(calls.length, 0)
  state.move(1)
  await state.acknowledge()
  assert.equal(calls.length, 0)
  state.move(2)
  await state.acknowledge()
  assert.deepEqual(calls, [[slides.map(({ id, revision }) => ({ id, revision }))]])
  assert.equal(state.slides.length, 0)
})

test('single slide can be confirmed immediately, failure allows retry without duplicate submissions', async t => {
  const pending = deferred<void>()
  let count = 0
  const { state } = setup(t, dialog, {
    pendingAnnouncements: async () => slides.slice(0, 1),
    acknowledgeAnnouncements: async () => { if (++count === 1) await pending.promise },
  })
  await flushPromises()
  const first = state.acknowledge()
  await state.acknowledge()
  assert.equal(count, 1)
  pending.reject(new Error('offline'))
  await first
  assert.equal(state.slides.length, 1)
  await state.acknowledge()
  assert.equal(state.slides.length, 0)
  assert.equal(count, 2)
})

test('announcement administration is unavailable to non-admin users', async t => {
  const { state, calls } = setup(t, admin, {}, false)
  await flushPromises()
  assert.equal(state.entries.length, 0)
  state.open()
  await state.toggle(original)
  assert.equal(calls.length, 0)
  assert.equal(state.editor, false)
})

test('validates dates and target selection before saving a trimmed announcement', async t => {
  const { state, calls } = setup(t, admin)
  await flushPromises()
  state.open()
  Object.assign(state.draft, {
    title: '   ', description: ' Not ', audience: 'roles', frequency: 'once', kind: 'success',
    starts_at: '2026-12-12 13:00', ends_at: '2026-12-12 12:59',
  })
  await state.save()
  state.draft.title = ' Başlık '
  state.draft.roles = ['operator']
  await state.save()
  state.draft.ends_at = '2026-12-12 13:00'
  await state.save()
  state.draft.starts_at = '2026-12-12 12:00'
  state.draft.roles = []
  await state.save()
  assert.equal(calls.length, 0)
  state.draft.users = [2]
  state.draft.roles = ['operator']
  await state.save()
  assert.deepEqual(calls, [[{
    title: 'Başlık', description: 'Not', frequency: 'once', active: true, kind: 'success',
    roles: ['operator'], users: [], audience: 'roles',
    starts_at: '2026-12-12T09:00:00.000Z', ends_at: '2026-12-12T10:00:00.000Z',
  }]])
})

test('editing and toggling preserve the target and send the original revision', async t => {
  const { state, calls } = setup(t, admin)
  await flushPromises()
  state.open(original)
  await flushPromises()
  assert.equal(state.draft.starts_at, '2026-12-10 14:00')
  assert.equal(state.users.find((user: any) => user.value === 2).label, 'test2')
  state.draft.frequency = 'always'
  await state.save()
  assert.equal(calls[0][0], original.id)
  assert.equal(calls[0][1].revision, original.revision)
  assert.deepEqual(calls[0][1].users, [2])
  assert.equal(calls[0][1].frequency, 'always')
  await state.toggle(original)
  const { id, ...values } = original
  assert.deepEqual(calls[1], [id, { ...values, active: false }])
})

test('switching target clears unrelated ids and admin can select multiple roles', async t => {
  const { state, calls } = setup(t, admin)
  await flushPromises()
  state.open(original)
  state.draft.audience = 'roles'
  await flushPromises()
  assert.deepEqual(Array.from(state.roles, (role: any) => role.value), ['operator', 'admin'])
  state.draft.roles = ['operator', 'admin']
  await state.save()
  assert.deepEqual(calls[0][1].roles, ['operator', 'admin'])
  assert.deepEqual(calls[0][1].users, [])
})

test('stale revisions refresh administration without overwriting a concurrent change', async t => {
  const updated = { ...original, title: 'Yeni başlık', revision: 'v2' }
  let count = 0
  const { state, messages } = setup(t, admin, {
    listAnnouncements: async () => [count++ ? updated : original],
    updateAnnouncement: async () => { throw { response: { status: 409 } } },
  })
  await flushPromises()
  state.open(state.entries[0])
  await state.save()
  assert.equal(state.editor, false)
  assert.equal(state.entries[0].title, updated.title)
  assert.equal(messages.at(-1)?.[0], 'error')
})

test('pending request failure and empty results do not block the app', async t => {
  const failed = setup(t, dialog, { pendingAnnouncements: async () => { throw new Error('offline') } })
  const empty = setup(t, dialog, { pendingAnnouncements: async () => [] })
  await flushPromises()
  assert.equal(failed.state.slides.length, 0)
  assert.equal(failed.messages.at(-1)?.[0], 'warning')
  assert.equal(empty.state.slides.length, 0)
  assert.equal(empty.state.complete, false)
})
