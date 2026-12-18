import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createVueHarness, flushPromises } from '../../test-support/vue.ts'

const viewer = { code: 'reader', name: 'Okur', is_default: true, permissions: ['documents.view'], user_count: 1 }
const creator = { code: 'author', name: 'Yazar', permissions: ['documents.view', 'files.view'], user_count: 2 }
const catalog = {
  roles: [viewer, creator], version: '"3"',
  grants: { 'documents.view': 'Belgeler', 'files.view': 'Ekler', 'files.download': 'İndir' },
  requires: { 'files.view': ['documents.view'], 'files.download': ['documents.view', 'files.view'] },
}
const account = { id: 8, username: 'DOMAIN\\member', is_active: true, role: 'author', version: '"9"', pending: true }

test('the owner assigns Windows users and can reconcile an account using its displayed version', async context => {
  const calls: any[] = []
  const api = {
    roles: async () => ({ data: { data: catalog } }),
    users: async () => ({ data: { data: [account], defaultDomain: 'SITE', pagination: { total_pages: 1 } } }),
    assign: async (...args: any[]) => calls.push(args),
    update: async (...args: any[]) => calls.push(args),
  }
  const harness = createVueHarness({
    '@/api/accounts': { accountsApi: api },
    '@/stores/auth': { useAuthStore: () => ({ user: { id: 3, is_superuser: true } }) },
  })
  const view = harness.mount('@/views/UsersView.vue')
  context.after(view.unmount)
  await flushPromises()
  const state = view.state
  state.open()
  assert.equal(state.role, 'reader')
  state.login = '  DOMAIN\\new-user '
  await state.save()
  assert.deepEqual(calls[0], ['DOMAIN\\new-user', 'reader', catalog.version, 'SITE'])
  assert.equal(state.editor, false)
  state.open(account)
  assert.equal(state.login, 'member')
  state.active = false
  await state.save()
  assert.deepEqual({ ...calls[1][0] }, { id: 8, version: '"9"', role: 'author', is_active: false })
  assert.equal(calls[1][1], catalog.version)
  assert.equal(state.editor, false)
})

test('the settings page keeps group controls locked without site owner rights', async context => {
  const harness = createVueHarness({
    '@/api/accounts': { accountsApi: {
      roles: async () => ({ data: { data: catalog } }),
      users: async () => ({ data: { data: [account], defaultDomain: 'SITE', pagination: { total_pages: 1 } } }),
    } },
    '@/stores/auth': { useAuthStore: () => ({ user: { id: 3, is_superuser: false } }) },
  })
  const view = harness.mount('@/views/UsersView.vue')
  context.after(view.unmount)
  await flushPromises()
  view.state.open(account)
  assert.equal(view.state.editor, false)
  assert.equal(view.state.canManage, false)
  const roles = harness.mount('@/components/RoleManager.vue', { catalog, readOnly: true })
  context.after(roles.unmount)
  roles.state.open()
  assert.equal(roles.state.editor, false)
  roles.state.open(creator)
  assert.equal(roles.state.editor, true)
  assert.deepEqual([...roles.state.permissions], creator.permissions)
  roles.state.confirmRemoval(creator)
  assert.equal(roles.state.removing, undefined)
  await roles.state.save()
  assert.deepEqual(harness.messages, [])
})

test('role copy follows prerequisites and removal transfers users using the catalog version', async context => {
  const calls: any[] = []
  const harness = createVueHarness({ '@/api/accounts': { accountsApi: {
    createRole: async (...args: any[]) => calls.push(args),
    removeRole: async (...args: any[]) => calls.push(args),
  } } })
  const view = harness.mount('@/components/RoleManager.vue', { catalog })
  context.after(view.unmount)
  const state = view.state
  state.open(creator, true)
  assert.equal(state.name, 'Yazar (Kopya)')
  state.toggle('documents.view', false)
  assert.equal(state.permissions.length, 0)
  state.toggle('files.download', true)
  await state.save()
  assert.deepEqual([...calls[0][0].permissions], ['documents.view', 'files.view', 'files.download'])
  assert.equal(calls[0][1], catalog.version)
  assert.deepEqual(creator.permissions, ['documents.view', 'files.view'])
  state.confirmRemoval(creator)
  assert.equal(state.transfer, true)
  assert.deepEqual(Array.from(state.targets, (r: any) => r.value), ['reader'])
  state.replacement = 'reader'
  await state.save()
  assert.deepEqual(calls[1], ['author', 'reader', catalog.version])
})
