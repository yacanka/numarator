import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createVueHarness, deferred, flushPromises } from '../../test-support/vue.ts'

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

test('only the confirmed assignment and its versions are removed, with refresh on interruption', async context => {
  const requests: unknown[] = []
  const api = {
    roles: async () => ({ data: { data: catalog } }),
    users: context.mock.fn(async () => ({ data: { data: [account], defaultDomain: 'SITE', pagination: { total_pages: 1 } } })),
    remove: async (...args: unknown[]) => { requests.push(args); throw new Error('offline') },
  }
  const harness = createVueHarness({
    '@/api/accounts': { accountsApi: api },
    '@/stores/auth': { useAuthStore: () => ({ user: { id: 3, is_superuser: true } }) },
  })
  const view = harness.mount('@/views/UsersView.vue')
  context.after(view.unmount)
  await flushPromises()
  const state = view.state
  state.confirmRemoval({ ...account, id: 3 })
  assert.equal(state.removing, undefined)
  state.confirmRemoval(account)
  assert.equal(requests.length, 0)
  await state.remove()
  assert.equal(JSON.stringify(requests), JSON.stringify([[{ id: account.id, version: account.version }, catalog.version]]))
  assert.equal(state.removing, undefined)
  assert.equal(api.users.mock.callCount(), 2)
})

test('account input cancels stale suggestions, keeps manual text after errors and stops on close', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = deferred<unknown>()
  const person = { login: 'OTHER\\sample', name: 'Örnek Hesap', email: '' }
  const searchPeople = context.mock.fn(async (query: string, signal: AbortSignal) => {
    if (query === 'sam') return pending.promise
    if (query === 'manual') throw new Error('offline')
    return { data: [person] }
  })
  const harness = createVueHarness({ '@/api/accounts': { accountsApi: { searchPeople } } })
  const view = harness.mount('@/components/AccountPicker.vue', { value: '', domain: 'SITE' })
  assert.match(view.state.instructions, /SITE/)
  const enter = async (value: string, delay = 300) => {
    view.props.value = value
    await flushPromises()
    context.mock.timers.tick(delay)
    await flushPromises()
  }
  await enter(' sa ')
  await enter('saa', 100)
  await enter('sam', 100)
  assert.equal(searchPeople.mock.callCount(), 0)
  await enter('sam')
  assert.equal(searchPeople.mock.callCount(), 1)
  await enter('sample')
  assert.ok(searchPeople.mock.calls[0].arguments[1].aborted)
  pending.resolve({ data: [] })
  await flushPromises()
  const input = () => view.find('NAutoComplete')!.props
  assert.equal(input().options[0].label, person.login)
  input().onSelect(person.login)
  await enter(person.login)
  assert.equal(searchPeople.mock.callCount(), 2)
  assert.equal(input().options.length, 0)
  await enter('manual')
  assert.equal(input().value, 'manual')
  assert.equal(input().options.length, 0)
  assert.match(view.state.hint, /alınamadı/)
  await enter('Everyone', 100)
  assert.equal(input().options.length, 0)
  await enter('Everyone')
  assert.equal(input().options[0].value, 'c:0(.s|true')
  await enter('c:0(.s|true')
  assert.equal(input().options.length, 0)
  assert.match(view.state.hint, /Everyone/)
  assert.equal(searchPeople.mock.callCount(), 3)
  await enter('sam')
  view.unmount()
  assert.ok(searchPeople.mock.calls.at(-1)!.arguments[1].aborted)
})

test('Everyone aliases and pasted claim require fresh consent and cannot inherit a previously selected admin role', async context => {
  const saveGroup = context.mock.fn(async () => {})
  const assign = context.mock.fn(async () => {})
  const harness = createVueHarness({
    '@/api/accounts': { accountsApi: {
      roles: async () => ({ data: { data: catalog } }),
      users: async () => ({ data: { data: [], defaultDomain: 'SITE', pagination: { total_pages: 1 } } }),
      assign, saveGroup,
    } },
    '@/stores/auth': { useAuthStore: () => ({ user: { id: 3, is_superuser: true } }) },
  })
  const view = harness.mount('@/views/UsersView.vue')
  context.after(view.unmount)
  await flushPromises()
  const state = view.state
  state.open()
  state.role = 'admin'
  for (const text of ['EVERYONE', 'Herkes', ' c:0(.s|true ']) {
    state.login = text
    await flushPromises()
    assert.equal(state.groupMode, true)
    assert.equal(state.canSave, false)
    await state.save()
    state.confirmed = true
  }
  assert.equal(saveGroup.mock.callCount(), 0)
  await state.save()
  assert.equal(assign.mock.callCount(), 0)
  assert.deepEqual({ ...saveGroup.mock.calls[0].arguments[0] }, {
    kind: 'everyone', login: 'c:0(.s|true', role: 'viewer', is_active: true, confirmed: true, version: '',
  })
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
  view.state.confirmRemoval(account)
  assert.equal(view.state.removing, undefined)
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
