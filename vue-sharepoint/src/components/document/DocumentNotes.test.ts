import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createVueHarness, deferred, flushPromises } from '../../../test-support/vue.ts'

const initial = {
  note: '<script>plain text</script>\nsecond line', note_revision: 4,
  note_updated_by_username: 'test', note_updated_at: '2026-01-01T00:00:00Z',
}

function setup(context: any, editor: boolean) {
  const calls: unknown[][] = []
  const api = {
    async getDocument() {
      return { data: { data: { ...initial, note: 'updated', note_revision: 5 } } }
    },
    async updateNote(id: string, note: string, revision: number): Promise<any> {
      calls.push([id, note, revision])
      return { data: { data: { ...initial, note, note_revision: revision + 1 } } }
    },
  }
  const harness = createVueHarness({
    '@/stores/auth': { useAuthStore: () => ({ can: (key: string) => key === 'numbers.status' && editor }) },
    '@/api/documents': { documentsApi: api },
  }, { AbortController })
  const view = harness.mount('@/components/document/DocumentNotes.vue', {
    documentId: '7', initial, formatDate: (value: string) => value,
  })
  context.after(view.unmount)
  return { ...view, api, calls, messages: harness.messages }
}

test('readers see only plain text and cannot edit', async context => {
  const { find, state, calls } = setup(context, false)
  assert.equal(find('p')?.text, initial.note)
  assert.equal(find('NButton'), undefined)
  state.edit()
  state.draft = 'unauthorized'
  await state.save()
  assert.equal(find('NInput'), undefined)
  assert.deepEqual(calls, [])
})

test('cancel restores the saved version, and saving enforces the Unicode limit and prevents double submits', async context => {
  const { find, state, api, calls } = setup(context, true)
  state.edit()
  state.draft = 'discard'
  state.cancel()
  state.edit()
  assert.equal(state.draft, initial.note)
  state.draft = 'x'.repeat(2001)
  await state.save()
  assert.deepEqual(calls, [])
  assert.equal(find('NInput')?.props.maxlength, 2000)
  const note = '🌍'.repeat(2000)
  state.draft = note
  const pending = deferred<void>()
  const save = api.updateNote
  api.updateNote = async (...args) => { const result = save(...args); await pending.promise; return result }
  const first = state.save()
  await state.save()
  state.cancel()
  assert.equal(state.editing, true)
  pending.resolve()
  await first
  assert.deepEqual(calls, [['7', note, 4]])
  assert.equal(state.current.note_revision, 5)
  assert.equal(find('p')?.text, note)
  state.edit()
  state.draft = ''
  await state.save()
  assert.deepEqual(calls[1], ['7', '', 5])
})

test('a conflict shows the current note alongside the draft without retrying or discarding input', async context => {
  const { find, state, api, calls } = setup(context, true)
  state.edit()
  state.draft = 'draft'
  const save = api.updateNote
  api.updateNote = async () => { throw { response: { status: 409 } } }
  await state.save()
  await flushPromises()
  assert.equal(find('p')?.text, 'updated')
  assert.equal(find('NInput')?.props.value, 'draft')
  assert.equal(state.conflict, true)
  assert.deepEqual(calls, [])
  api.updateNote = save
  await state.save()
  assert.deepEqual(calls, [['7', 'draft', 5]])
  assert.equal(state.editing, false)
})
