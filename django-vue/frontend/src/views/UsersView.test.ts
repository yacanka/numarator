import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createVueHarness, flushPromises } from '../../test-support/vue.ts'

const viewer = { code: 'reader', name: 'Okur', is_default: true, permissions: ['documents.view'], user_count: 1, invite_count: 0 }
const creator = { code: 'author', name: 'Yazar', permissions: ['documents.view', 'files.view'], user_count: 2, invite_count: 1 }
const catalog = {
  roles: [viewer, creator],
  grants: { 'documents.view': 'Belgeler', 'files.view': 'Ekler', 'files.download': 'İndir' },
  requires: { 'files.view': ['documents.view'], 'files.download': ['documents.view', 'files.view'] },
}

test('the user page uses server roles and reveals a pending link without issuing a new one', async context => {
  const api = {
    roles: async () => ({ data: { data: catalog } }),
    users: async () => ({ data: { data: [], pagination: { total_pages: 1 } } }),
    reveal: async (id: string) => {
      assert.equal(id, 'test')
      return { data: { data: { email: 'member@example.org', token: 'example', expires_at: '2030-01-01' } } }
    },
  }
  const harness = createVueHarness({
    '@/api/accounts': { accountsApi: api },
    '@/stores/auth': { useAuthStore: () => ({ user: { id: 3, is_superuser: false } }) },
  }, { window: { location: { origin: 'https://example.org' } } })
  const page = harness.mount('@/views/UsersView.vue')
  context.after(page.unmount)
  await flushPromises()
  const state = page.state
  state.openInvite()
  assert.equal(state.role, 'reader')
  assert.deepEqual(Array.from(state.roleOptions, (r: any) => r.value), ['reader', 'author'])
  state.closeInvite()
  await state.reveal('test')
  assert.equal(state.link, 'https://example.org/register#example')
  assert.equal(state.inviteOpen, true)
  assert.equal(state.email, 'member@example.org')
  state.closeInvite()
  assert.equal(state.link, '')
})

test('account removal requires an editable selection and returns to the previous page if empty', async context => {
  const account = { id: 8, is_staff: false, is_superuser: false }
  const remove = context.mock.fn(async (_id: number) => {})
  const api = {
    roles: async () => ({ data: { data: catalog } }),
    users: async () => ({ data: { data: [account], pagination: { total_pages: 2 } } }),
    remove,
  }
  const harness = createVueHarness({
    '@/api/accounts': { accountsApi: api },
    '@/stores/auth': { useAuthStore: () => ({ user: { id: 3, is_superuser: false }, isAdmin: true }) },
  })
  const view = harness.mount('@/views/UsersView.vue')
  context.after(view.unmount)
  await flushPromises()
  const state = view.state
  await state.load(2)
  for (const changes of [{ id: 3 }, { is_staff: true }, { is_superuser: true }]) {
    state.removing = { ...account, ...changes }
    await state.remove()
  }
  assert.equal(remove.mock.callCount(), 0)
  state.removing = account
  await state.remove()
  assert.deepEqual([...remove.mock.calls[0].arguments], [8])
  assert.equal(state.removing, undefined)
  assert.equal(state.page, 1)
})

test('copy edits a new role and required grants follow the selected permissions', async context => {
  const calls: any[] = []
  const harness = createVueHarness({ '@/api/accounts': { accountsApi: {
    createRole: async (payload: any) => calls.push(payload),
    removeRole: async (...args: any[]) => calls.push(args),
  } } })
  const page = harness.mount('@/components/RoleManager.vue', { catalog })
  context.after(page.unmount)
  const state = page.state
  state.open(creator, true)
  assert.equal(state.name, 'Yazar (Kopya)')
  state.toggle('documents.view', false)
  assert.equal(state.permissions.length, 0)
  state.toggle('files.download', true)
  await state.save()
  assert.deepEqual([...calls[0].permissions], ['documents.view', 'files.view', 'files.download'])
  assert.deepEqual(creator.permissions, ['documents.view', 'files.view'])
  state.confirmRemoval(creator)
  assert.equal(state.transfer, true)
  assert.deepEqual(Array.from(state.targets, (r: any) => r.value), ['reader'])
  state.replacement = 'reader'
  await state.save()
  assert.deepEqual(calls[1], ['author', 'reader'])
})
