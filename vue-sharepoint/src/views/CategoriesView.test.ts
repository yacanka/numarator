import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createVueHarness, flushPromises } from '../../test-support/vue.ts'
import { getStatuses } from '../../test-support/fixtures.ts'

function setup(context: any, grants: string[], categories = true) {
  const calls: any[] = []
  const category = { id: 'c1', revision: 4, name: 'Yapım', code: 'YPM', icon: '', color: '#2476bc', order: 2,
    format_count: 3, document_count: 109 }
  const capture = async (...args: unknown[]) => { calls.push(JSON.parse(JSON.stringify(args))) }
  const harness = createVueHarness({
    '@/stores/auth': { useAuthStore: () => ({ can: (code: string) => grants.includes(code) }) },
    '@/api/documents': { documentsApi: { getStatuses, deleteStatus: capture, editStatus: capture, createStatus: capture } },
    '@/api/formats': { formatsApi: {
      getCategories: async () => ({ data: { data: [category] } }),
      deleteCategory: capture, updateCategory: capture, createCategory: capture,
    } },
  })
  const view = harness.mount('@/views/CategoriesView.vue', { categories })
  context.after(view.unmount)
  return { state: view.state, category, calls }
}

test('deleting a linked category requires an explicit destination and passes confirmed counts', async t => {
  const { state, category, calls } = setup(t, ['categories.manage'])
  await flushPromises()
  state.confirmRemoval(state.entries[0])
  await state.remove()
  assert.equal(calls.length, 0)
  assert.equal(state.destinations.length, 1)
  assert.equal(state.destinations[0].label, 'Kategorisiz')
  state.replacement = state.destinations[0].value
  await state.remove()
  assert.deepEqual(calls, [[category.id, 4, { replacement: null, expected_format_count: 3, expected_document_count: 109 }]])
})

test('system codes are protected and transfers cannot bypass cancellation permissions', async t => {
  const { state, calls } = setup(t, ['categories.manage', 'numbers.cancel'], false)
  await flushPromises()
  const active = state.entries[0]
  state.confirmRemoval(active)
  assert.equal(state.removing, undefined)
  state.open(active)
  state.draft.name = 'Açık'
  await state.save()
  assert.deepEqual(calls[0], ['active', { name: 'Açık', color: '#2476bc', order: 0, revision: 1 }])
  const custom = state.entries.at(-1)
  state.confirmRemoval(custom)
  assert.equal(state.destinations.length, 1)
  state.replacement = 'used'
  await state.remove()
  assert.equal(calls.length, 1)
  state.replacement = 'cancelled'
  state.reason = '  Eksik  '
  await state.remove()
  assert.deepEqual(calls[1], [custom.code, {
    revision: 1, expected_document_count: 2, replacement: 'cancelled', reason: 'Eksik',
  }])
})

test('readers have no management actions', async t => {
  const { state, category, calls } = setup(t, ['categories.view'])
  await flushPromises()
  assert.equal(state.canManage, false)
  state.open(category)
  await state.save()
  state.confirmRemoval(category)
  state.replacement = state.destinations[0].value
  await state.remove()
  assert.deepEqual(calls, [])
})

test('icon search supports Turkish, unknown stored icons survive unrelated edits', async t => {
  const { state, category, calls } = setup(t, ['categories.manage'])
  state.open({ ...category, icon: '📁' })
  await state.save()
  assert.equal(calls[0][1].icon, '📁')
  state.open(category)
  state.draft.icon = 'ion:folder'
  await state.save()
  assert.equal(calls[1][1].icon, 'ion:folder')
  const picker = createVueHarness().mount('@/components/format/CategoryIconPicker.vue', { value: 'ion:folder', disabled: false })
  t.after(picker.unmount)
  assert.equal(picker.state.selected.label, 'Klasör')
  picker.state.search = 'FİNANS'
  assert.deepEqual(Array.from(picker.state.matches, (item: any) => item.key), ['ion:cash'])
  picker.props.value = 'constructor'
  await flushPromises()
  assert.equal(picker.state.selected, undefined)
})
