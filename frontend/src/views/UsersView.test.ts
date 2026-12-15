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
