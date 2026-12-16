import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reactive } from 'vue'
import { createVueHarness, deferred, flushPromises } from '../../test-support/vue.ts'
import { format } from '../../test-support/fixtures.ts'

function setup(context: any, actions = {}) {
  const route = reactive({ params: { id: 'format-a' as string | undefined } })
  const first = deferred<any>()
  const second = deferred<any>()
  const harness = createVueHarness({
    '@/stores/auth': { useAuthStore: () => ({ can: () => true }) },
    'vue-router': { useRoute: () => route, useRouter: () => ({ push() {} }) },
    '@/stores/formats': { useFormatsStore: () => ({
      categories: [], segmentTypes: [], fetchCategories: async () => {}, fetchSegmentTypes: async () => {},
      fetchFormat: (id: string) => id === 'format-a' ? first.promise : second.promise,
      ...actions,
    }) },
    '@/api/formats': { formatsApi: { previewFormat: async () => ({ data: { data: { preview: '' } } }) } },
  })
  const view = harness.mount('@/views/FormatBuilderView.vue')
  context.after(view.unmount)
  return { ...view, route, first, second, messages: harness.messages }
}

const loadedFormat = (id: string, code: string) => ({ ...format(id, code), segments_config: [] })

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
