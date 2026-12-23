import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reactive, shallowRef } from 'vue'
import { createVueHarness, deferred, flushPromises } from '../../test-support/vue.ts'
import { format } from '../../test-support/fixtures.ts'

function setup(context: any, actions = {}, canManageCategories = true) {
  const route = reactive({ params: { id: 'format-a' as string | undefined } })
  const first = deferred<any>()
  const second = deferred<any>()
  const guards: any = {}
  const beforeLogout = shallowRef()
  const replacements: string[] = []
  const browser = new EventTarget()
  const harness = createVueHarness({
    '@/stores/auth': { useAuthStore: () => ({
      isAuthenticated: true, can: (permission: string) => permission !== 'categories.manage' || canManageCategories,
    }) },
    'vue-router': {
      useRoute: () => route, useRouter: () => ({ push() {}, replace: (to: string) => replacements.push(to) }),
      onBeforeRouteLeave: (guard: any) => guards.leave = guard,
      onBeforeRouteUpdate: (guard: any) => guards.update = guard,
    },
    '@/api/segmentFavorites': { segmentFavoritesApi: { list: async () => ({ data: { data: [] } }) } },
    '@/api/savedLists': { savedListsApi: { list: async () => ({ data: { data: [] } }) } },
    '@/stores/formats': { useFormatsStore: () => ({
      categories: [], segmentTypes: [], fetchCategories: async () => {}, fetchSegmentTypes: async () => {},
      fetchFormat: (id: string) => id === 'format-a' ? first.promise : second.promise,
      ...actions,
    }) },
    '@/api/formats': { formatsApi: { previewFormat: async () => ({ data: { data: { preview: '' } } }) } },
  }, { window: browser })
  const view = harness.mount('@/views/FormatBuilderView.vue', {}, [
    (app: any) => app.provide(harness.loadModule('@/composables/useFormatGuard').beforeLogoutKey, beforeLogout),
  ])
  context.after(view.unmount)
  return { ...view, route, first, second, guards, browser, beforeLogout, replacements,
    messages: harness.messages, dialogs: harness.dialogs }
}

const loadedFormat = (id: string, code: string) => ({ ...format(id, code), segments_config: [] })

test('category search enables creation only without matches and selects the result once', async context => {
  const pending = deferred<any>()
  const calls: any[] = []
  const { state, first } = setup(context, {
    categories: [{ id: 1, name: 'İş Belgeleri', code: 'IS_BELGELERI' }],
    createCategory(data: any) { calls.push(data); return pending.promise },
  })
  first.resolve({ ...loadedFormat('format-a', 'A'), category: 1 })
  await flushPromises()
  for (const query of ['', '  ', ' iş ', 'İŞ BELGELERİ', 'Is Belgeleri']) {
    state.categorySearch = query
    assert.equal(state.canCreateCategory, false, query)
    await state.handleCreateCategory()
  }
  assert.equal(calls.length, 0)
  state.categorySearch = '  Satın Alma  '
  assert.equal(state.canCreateCategory, true)
  const saving = state.handleCreateCategory()
  assert.equal(state.canCreateCategory, false)
  await state.handleCreateCategory()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'Satın Alma')
  assert.equal(calls[0].code, 'SATIN_ALMA')
  assert.equal(state.form.category, 1)
  pending.resolve({ id: 2 })
  await saving
  assert.equal(state.form.category, 2)
  assert.equal(state.categorySearch, '')
  assert.equal(state.canCreateCategory, false)
})

test('searching without category management permission cannot create a category', async context => {
  let calls = 0
  const { state, first } = setup(context, { createCategory() { calls++ } }, false)
  first.resolve(loadedFormat('format-a', 'A'))
  await flushPromises()
  state.categorySearch = 'Yeni Birim'
  assert.equal(state.canCreateCategory, false)
  await state.handleCreateCategory()
  assert.equal(calls, 0)
})

test('grouping needs a sequence and locks after generating without reopening the editor', async context => {
  const { state, first, find } = setup(context)
  const project = { type: 'select', order: 0, config: { key: 'project', group_sequence: true,
    options: [{ label: 'Alfa', code: 'A' }] } }
  first.resolve({ ...format(), total_generated: 0, segments_config: [project, { type: 'sequence', order: 1, config: {} }] })
  await flushPromises()
  assert.equal(state.groupingLocked, false)
  state.formRef = { validate: async () => {} }
  const seq = state.segments.pop()
  assert.equal(await state.validateBeforeSave(), false)
  state.segments.push(seq)
  state.recordGeneration([{}])
  await flushPromises()
  assert.equal(state.groupingLocked, true)
  assert.equal(state.removalLocked(state.segments[0]), true)
  assert.equal(state.removalLocked(seq), true)
  state.editSegment(0)
  await flushPromises()
  assert.equal(find('NCheckbox')!.props.disabled, true)
})

test('new lists are empty with independent keys and cannot be saved until configured', async context => {
  const { state, route, find } = setup(context)
  route.params.id = undefined
  state.addSegment('select')
  state.addSegment('select')
  await flushPromises()
  assert.equal(state.segments[0].config.options.length, 0)
  assert.equal(state.segments[1].config.key, 'birim2')
  state.formRef = { validate: async () => {} }
  assert.equal(await state.validateBeforeSave(), false)
  assert.equal(state.editingSegmentIndex, 0)
  state.closeSegmentEditor()
  state.segments[0].config.options = [{ label: 'Bir', code: 'X' }]
  state.segments[1].config.options = [{ label: 'İki', code: 'Y' }]
  state.formRef = { validate: async () => {} }
  assert.equal(await state.validateBeforeSave(), true)
  const update = find('NDynamicInput')!.props['onUpdate:value']
  update([state.segments[1], state.segments[0]])
  assert.equal(state.segments[0].config.key, 'birim2')
  assert.equal(state.segments[0].order, 0)
  assert.equal(state.segments[1].order, 1)
  update([state.segments[1]])
  assert.equal(state.segments[0].order, 0)
})

test('format changes guard navigation, changing format, logout and unload until reverted', async context => {
  const { state, first, guards, beforeLogout, browser, route, dialogs } = setup(context)
  first.resolve(format())
  await flushPromises()
  const unload = () => browser.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  assert.equal(await guards.leave(), true)
  assert.equal(unload(), true)
  const original = state.form.name
  state.form.name = 'Değişti'
  await flushPromises()
  assert.equal(unload(), false)
  assert.equal(await guards.update(route, route), true)
  for (const attempt of [guards.leave, () => guards.update({params:{id:'format-b'}}, route), beforeLogout.value]) {
    const pending = attempt()
    dialogs.shift().onNegativeClick()
    assert.equal(await pending, false)
    assert.equal(state.form.name, 'Değişti')
  }
  state.form.name = original
  await flushPromises()
  assert.equal(unload(), true)
  assert.equal(await guards.leave(), true)
  state.addSegment('sequence')
  const pending = guards.leave()
  dialogs.shift().onPositiveClick()
  assert.equal(await pending, true)
})

test('unsaved modal edits are guarded, applying edits marks the format dirty', async context => {
  const { state, first, find, guards, dialogs } = setup(context)
  first.resolve(format())
  await flushPromises()
  state.editSegment(0)
  await flushPromises()
  const previous = state.segments[0].label
  find('NInput', find('NModal'))!.props['onUpdate:value']('Yeni')
  const leaving = guards.leave()
  dialogs.shift().onNegativeClick()
  assert.equal(await leaving, false)
  const closing = state.requestSegmentClose()
  dialogs.shift().onNegativeClick()
  await closing
  assert.equal(state.editingSegmentIndex, 0)
  assert.equal(state.segments[0].label, previous)
  state.updateSegment(0, { ...state.segments[0], label: 'Yeni' })
  await flushPromises()
  assert.equal(state.segments[0].label, 'Yeni')
  assert.equal(state.dirty, true)
})

test('a failed save stays dirty and successful edits and creations return to management', async context => {
  let fail = true
  const { state, first, route, replacements, guards } = setup(context, {
    updateFormat: async (_: any, data: any) => {
      if (fail) throw new Error('offline')
      return data
    },
    createFormat: async (data: any) => ({ ...data, id: 'new-id' }),
  })
  first.resolve(format())
  await flushPromises()
  state.formRef = { validate: async () => {} }
  state.form.sequence_start = 99
  await state.handleSave()
  assert.equal(state.dirty, true)
  assert.deepEqual(replacements, [])
  fail = false
  state.formRef = { validate: async () => {} }
  await state.handleSave()
  assert.equal(state.dirty, false)
  assert.deepEqual(replacements, ['/formats'])
  assert.equal(await guards.leave(), true)
  route.params.id = undefined
  await flushPromises()
  state.formRef = { validate: async () => {} }
  state.addSegment('sequence')
  assert.equal(state.dirty, true)
  await state.handleSave()
  assert.deepEqual(replacements, ['/formats', '/formats'])
  assert.equal(await guards.leave(), true)
})

test('a late save cannot open a generation modal for the previous format', async context => {
  const pending = deferred<any>()
  const view = setup(context, { updateFormat: () => pending.promise })
  view.first.resolve(format())
  await flushPromises()
  view.state.formRef = { validate: async () => {} }
  const save = view.state.handleSave()
  await flushPromises()
  assert.equal(view.state.saving, true)
  view.route.params.id = 'format-b'
  view.second.resolve(loadedFormat('format-b', 'B'))
  await flushPromises()
  pending.resolve(format())
  await save
  assert.equal(view.state.savedFormat.id, 'format-b')
  assert.deepEqual(view.replacements, [])
  assert.equal(view.state.form.id, 'format-b')
  assert.equal(view.state.saving, false)
  assert.equal(view.messages.length, 0)
})

test('a delayed number cannot appear in another format', async context => {
  const pending = deferred<any>()
  const view = setup(context, { generateNumber: () => pending.promise })
  view.first.resolve(loadedFormat('format-a', 'A'))
  await flushPromises()
  const generation = view.state.handleGenerate()
  view.route.params.id = 'format-b'
  view.second.resolve(loadedFormat('format-b', 'B'))
  await flushPromises()
  assert.equal(view.state.generating, false)
  pending.resolve({ document_number: 'A001' })
  await generation
  assert.equal(view.state.generatedNumber, '')
  assert.equal(view.messages.length, 0)
})

test('yearly sequences require a date segment containing a year before saving', async context => {
  for (const other of [[], [{ type: 'date', config: { format: 'MM' } }], [{ type: 'date', config: { format: null } }]]) {
    const view = setup(context)
    view.first.resolve({ ...format(), sequence_reset_period: 'yearly', segments_config: [{ type: 'sequence', config: {} }, ...other] })
    await flushPromises()
    view.state.formRef = { validate: async () => {} }
    assert.equal(await view.state.validateBeforeSave(), false)
    assert.match(view.messages[0][1], /YYYY/)
    assert.ok(view.find('NAlert'))
  }
})

test('all supported year formats including the default satisfy the yearly rule', async context => {
  for (const date of [undefined, 'YYYY', 'YY', 'YYYYMMDD', 'DDMMYYYY', 'YYYYMM']) {
    const view = setup(context)
    view.first.resolve({ ...format(), sequence_reset_period: 'yearly', segments_config: [
      { type: 'sequence', config: {} }, { type: 'date', config: date ? { format: date } : {} },
    ] })
    await flushPromises()
    view.state.formRef = { validate: async () => {} }
    assert.equal(await view.state.validateBeforeSave(), true, date)
    assert.equal(view.find('NAlert'), undefined)
  }
})

test('generation requests context for the saved format and closes on route changes', async context => {
  const view = setup(context)
  view.first.resolve(format())
  await flushPromises()
  await view.state.handleGenerate()
  assert.equal(view.state.showGenerateModal, true)
  view.route.params.id = 'format-b'
  await flushPromises()
  assert.equal(view.state.showGenerateModal, false)
  assert.equal(view.state.savedFormat, null)
})

test('a late format response cannot overwrite the newly selected format', async context => {
  const view = setup(context)
  view.route.params.id = 'format-b'
  await flushPromises()
  view.second.resolve(loadedFormat('format-b', 'B'))
  await flushPromises()
  view.first.resolve(loadedFormat('format-a', 'A'))
  await flushPromises()
  assert.equal(view.state.form.id, 'format-b')
  assert.equal(view.state.form.code, 'B')
  assert.equal(view.state.loading, false)
})

test('opening the new-format route invalidates pending loads and clears loading immediately', async context => {
  const view = setup(context)
  view.route.params.id = undefined
  await flushPromises()
  assert.equal(view.state.loading, false)
  view.first.resolve(loadedFormat('format-a', 'A'))
  await flushPromises()
  assert.equal(view.state.form.code, '')
  assert.equal(view.state.form.id, undefined)
})

test('a late error from the previous format does not show an error for the current format', async context => {
  const view = setup(context)
  view.route.params.id = 'format-b'
  await flushPromises()
  view.second.resolve(loadedFormat('format-b', 'B'))
  await flushPromises()
  view.first.reject(new Error('The previous format is unavailable'))
  await flushPromises()
  assert.equal(view.messages.length, 0)
  assert.equal(view.state.form.id, 'format-b')
})

test('a failed navigation does not leave the previous format available to save under the new URL', async context => {
  const view = setup(context)
  view.first.resolve(loadedFormat('format-a', 'A'))
  await flushPromises()
  view.route.params.id = 'format-b'
  await flushPromises()
  view.second.reject(new Error('Format B cannot be loaded'))
  await flushPromises()
  assert.equal(view.state.form.code, '')
  assert.equal(view.state.form.id, undefined)
  assert.equal(view.state.loading, false)
})
