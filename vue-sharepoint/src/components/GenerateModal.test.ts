import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createVueHarness, deferred, flushPromises } from '../../test-support/vue.ts'
import { document, format } from '../../test-support/fixtures.ts'

function setup(context: any, generateNumber = async () => document(), globals = {}) {
  const emitted: any[] = []
  const harness = createVueHarness({
    'vue-router': { useRouter: () => ({ push() {} }) },
    '@/stores/formats': { useFormatsStore: () => ({ generateNumber }) },
  }, globals)
  const view = harness.mount('@/components/document/GenerateModal.vue', {
    format: format(), show: true,
    'onUpdate:show': (show: boolean) => { view.props.show = show },
    onGenerated: (documents: any[]) => emitted.push(documents),
  })
  context.after(view.unmount)
  return { ...view, emitted, messages: harness.messages }
}

test('required context must be entered before issuing a document', async context => {
  const view = setup(context)
  view.props.format = { ...format(), segments_config: [{ type: 'context', label: 'Şube', config: { key: 'branch' } }] }
  await flushPromises()
  assert.equal(view.find('NInput')?.props.placeholder, 'Şube')
  await view.state.generate()
  assert.equal(view.emitted.length, 0)
  view.state.contextData = { branch: 'TR' }
  await view.state.generate()
  assert.equal(view.emitted.length, 1)
})

test('a single-number grant hides the quantity and rejects a stale batch', async context => {
  const view = setup(context)
  assert.equal(view.find('NInputNumber'), undefined)
  view.state.count = 2
  await view.state.generate()
  assert.equal(view.emitted.length, 0)
  view.state.count = 1
  await view.state.generate()
  assert.equal(view.emitted.length, 1)
  view.props.canGenerateBulk = true
  await flushPromises()
  assert.equal(view.find('NInputNumber')!.props.max, 100)
})

test('modal close event clears generated numbers and context before another format opens', async context => {
  const view = setup(context)
  view.props.canGenerateBulk = true
  await flushPromises()
  view.state.contextData = { department: 'FIN' }
  view.state.count = 3
  await view.state.generate()
  view.find('NModal')!.props['onUpdate:show'](false)
  await flushPromises()
  view.props.format = format('format-b', 'FORMAT_B')
  view.props.show = true
  await flushPromises()
  assert.equal(view.state.generatedDocs.length, 0)
  assert.deepEqual({ ...view.state.contextData }, {})
  assert.equal(view.state.count, 1)
})

test('closing and reopening while generation runs ignores the stale response and keeps the new request loading', async context => {
  const first = deferred<any>()
  const second = deferred<any>()
  let calls = 0
  const view = setup(context, () => (++calls === 1 ? first.promise : second.promise))
  const previousGeneration = view.state.generate()
  view.find('NModal')!.props['onUpdate:show'](false)
  await flushPromises()
  view.props.format = format('format-b', 'FORMAT_B')
  view.props.show = true
  await flushPromises()
  const currentGeneration = view.state.generate()
  first.resolve(document('old-document'))
  await previousGeneration
  assert.equal(view.state.generatedDocs.length, 0)
  assert.equal(view.state.loading, true)
  assert.equal(view.emitted.length, 0)
  second.resolve(document('new-document'))
  await currentGeneration
  assert.equal(view.state.generatedDocs[0].id, 'new-document')
  assert.equal(view.emitted.length, 1)
})

test('switching format invalidates an in-flight generation without showing its failure', async context => {
  const pending = deferred<any>()
  const view = setup(context, () => pending.promise)
  view.state.contextData = { department: 'FIN' }
  const generation = view.state.generate()
  view.props.format = format('format-b', 'FORMAT_B')
  await flushPromises()
  pending.reject(new Error('Old request failed'))
  await generation
  assert.deepEqual({ ...view.state.contextData }, {})
  assert.equal(view.state.loading, false)
  assert.equal(view.messages.length, 0)
})

test('double submission does not generate an extra batch while a request is pending', async context => {
  const pending = deferred<any>()
  let calls = 0
  const view = setup(context, () => { calls += 1; return pending.promise })
  const first = view.state.generate()
  const second = view.state.generate()
  pending.resolve(document())
  await Promise.all([first, second])
  assert.equal(calls, 1)
  assert.equal(view.emitted.length, 1)
})

test('CSV preserves commas, quotes and line breaks in a single document-number cell', async context => {
  let blob: Blob | undefined
  const view = setup(context, async () => document(), {
    URL: { createObjectURL(value: Blob) { blob = value; return 'blob:test' }, revokeObjectURL() {} },
    document: { createElement: () => ({ click() {} }) },
  })
  view.state.generatedDocs = [document('doc', 'ACME,"001"\nBRANCH')]
  view.state.downloadCSV()
  assert.equal(await blob!.text(), 'Document Number,Status,Generated At\n"ACME,""001""\nBRANCH","active","2026-11-07T12:00:00Z"')
})

test('CSV neutralizes formula-leading numbers while leaving ordinary document numbers unchanged', async context => {
  let blob: Blob | undefined
  const view = setup(context, async () => document(), {
    URL: { createObjectURL(value: Blob) { blob = value; return 'blob:test' }, revokeObjectURL() {} },
    document: { createElement: () => ({ click() {} }) },
  })
  for (const [number, expected] of [
    ['=1+1', "'=1+1"], ['+1+1', "'+1+1"], ['-1+1', "'-1+1"], ['@SUM(1)', "'@SUM(1)"],
    [' \t=1+1', "' \t=1+1"], ['\tDOC', "'\tDOC"], ['DOC-0001', 'DOC-0001'],
  ]) {
    view.state.generatedDocs = [document('doc', number)]
    view.state.downloadCSV()
    assert.equal(await blob!.text(), `Document Number,Status,Generated At\n"${expected}","active","2026-11-07T12:00:00Z"`)
  }
})

test('quick generation enables list search only above twelve options', async context => {
  const view = setup(context)
  for (const length of [12, 13]) {
    const options = Array.from({ length }, (_, i) => ({ label: 'Birim ' + i, code: 'B' + i }))
    view.props.format = { ...format(), segments_config: [{ type: 'select', config: { key: 'unit', options } }] }
    await flushPromises()
    const select = view.find('NSelect')!.props
    assert.equal(select.filterable, length === 13)
    assert.equal(select.placeholder, length === 13 ? 'Seçenek ara' : 'Seçin')
  }
  const { filter, options } = view.find('NSelect')!.props
  assert.equal(filter('b12', options[12]), true)
  assert.equal(filter('b12', options[1]), false)
  assert.equal(filter('BİRİM 12', options[12]), true)
})

test('select requires a choice and submits its code in the existing context', async context => {
  const view = setup(context, async (_id?: string, data?: any) => {
    assert.equal(data.context_data.unit, 'IK')
    return document()
  })
  view.props.format = { ...format(), segments_config: [
    { type: 'select', config: { key: 'unit', options: [{ label: 'İnsan Kaynakları', code: 'IK' }] } },
  ] }
  await flushPromises()
  assert.equal(view.find('NSelect')!.props.options[0].value, 'IK')
  await view.state.generate()
  assert.equal(view.emitted.length, 0)
  view.state.contextData = { unit: 'IK' }
  await view.state.generate()
  assert.equal(view.emitted.length, 1)
})

test('bulk generation checks dynamic rules before submission', async t => {
  const view = setup(t)
  view.props.format = { ...format(), segments_config: [{ type: 'context', config: {
    key: 'code', char_types: ['numeric'], min_length: 2, max_length: 3,
  } }] }
  view.props.canGenerateBulk = true
  await flushPromises()
  view.state.count = 2
  view.state.contextData = { code: 'AB' }
  await view.state.generate()
  assert.equal(view.emitted.length, 0)
  view.state.contextData = { code: '12' }
  await view.state.generate()
  assert.equal(view.emitted.length, 1)
})
