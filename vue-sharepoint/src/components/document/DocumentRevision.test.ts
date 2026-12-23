import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createVueHarness, deferred, flushPromises } from '../../../test-support/vue.ts'
import { document } from '../../../test-support/fixtures.ts'

function setup(t: any, component: string, api: any = {}, doc = {}, grants = ['documents.view', 'numbers.status', 'numbers.generate']) {
  const routes: any[] = []
  const harness = createVueHarness({
    '@/stores/auth': { useAuthStore: () => ({ can: (key: string) => grants.includes(key) }) },
    'vue-router': { useRouter: () => ({ push: (to: any) => routes.push(to) }) },
    '@/api/documents': { documentsApi: api },
  }, { AbortController })
  const view = harness.mount('@/components/document/' + component + '.vue', {
    document: { ...document('7', 'Q-01'), revision_number: 1, is_latest: true, ...doc },
  })
  t.after(view.unmount)
  return { ...view, routes, dialogs: harness.dialogs }
}

test('a single document has no badge, including when the first revision is shown on a filtered page', async t => {
  const { find, props } = setup(t, 'RevisionBadge')
  assert.equal(find('span'), undefined)
  props.document.is_latest = false
  await flushPromises()
  assert.equal(find('span')?.text, 'Rev. 1')
  props.document = { ...props.document, revision_number: 2, is_latest: true }
  await flushPromises()
  assert.equal(find('span')?.text, 'Rev. 2')
})

test('a name conflict keeps the draft, requires review and reuses the refreshed version', async t => {
  const calls: any[] = []
  const { state } = setup(t, 'DocumentName', {
    async updateName(...args: any[]) {
      calls.push(args)
      if (calls.length === 1) throw { response: { status: 409 } }
      return { data: { data: { document_name: args[1], name_revision: args[2] + 1 } } }
    },
    async getDocument() { return { data: { data: { document_name: 'Başka ad', name_revision: 4 } } } },
  })
  state.draft = 'a'.repeat(201)
  await state.save()
  assert.equal(calls.length, 0)
  state.draft = '  Taslak  '
  await state.save()
  assert.equal(state.draft, '  Taslak  ')
  assert.equal(state.conflict, true)
  assert.equal(state.savedName, 'Başka ad')
  await state.save()
  state.draft = ''
  await state.save()
  assert.deepEqual(calls, [['7', 'Taslak', 0], ['7', 'Taslak', 4], ['7', '', 5]])
})

test('read-only viewers cannot rename or revise a document', async t => {
  const grants = ['documents.view']
  const name = setup(t, 'DocumentName', {}, { document_name: 'Test' }, grants)
  assert.equal(name.find('NInput'), undefined)
  assert.equal(setup(t, 'DocumentRevisions', {}, {}, grants).find('NButton'), undefined)
})

test('only the latest non-cancelled revision can advance, after confirmation, once', async t => {
  for (const values of [{ status: 'cancelled' }, { is_latest: false }]) {
    const { state, dialogs } = setup(t, 'DocumentRevisions', {}, values)
    state.confirmRevision()
    assert.equal(dialogs.length, 0)
  }
  let count = 0
  const pending = deferred<any>()
  const { state, dialogs, routes } = setup(t, 'DocumentRevisions', {
    revise(id: string) { count++; assert.equal(id, '7'); return pending.promise },
  }, { is_historical: true, sequence_value: null }, ['documents.view', 'numbers.generate'])
  state.confirmRevision()
  assert.equal(count, 0)
  const saving = dialogs[0].onPositiveClick()
  await state.revise()
  assert.equal(count, 1)
  pending.resolve({ data: { data: { id: 9, revision_number: 2 } } })
  await saving
  assert.equal(routes[0].params.id, '9')
  assert.equal(routes[0].query.result, 'revision')
})

test('a stale revision reloads the family without attempting another creation', async t => {
  const { state, routes } = setup(t, 'DocumentRevisions', {
    async revise() { throw { response: { status: 409 } } },
    async getRevisions() { return { data: { data: [{ id: '8', revision_number: 2 }, { id: '7', revision_number: 1 }] } } },
  })
  await state.revise()
  assert.equal(state.history.length, 2)
  assert.equal(state.canRevise, false)
  assert.equal(routes.length, 0)
})
