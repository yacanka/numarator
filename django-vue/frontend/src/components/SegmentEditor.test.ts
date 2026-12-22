import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createVueHarness, deferred, flushPromises } from '../../test-support/vue.ts'

function flatten(node: any): any[] {
  return [node, ...node.children.flatMap(flatten)]
}

const type = 'sequence'
test(`${type} editor directs start and step changes to format settings while preserving existing JSON`, context => {
  const updates: any[] = []
  const harness = createVueHarness({ '@/api/savedLists': { savedListsApi: {} } })
  const view = harness.mount('@/components/format/SegmentEditor.vue', {
    segment: { type, config: { padding: 4, start: 100, step: 5 }, order: 0, label: 'Sequence' },
    onUpdate: (segment: any) => updates.push(segment),
  })
  context.after(view.unmount)
  const nodes = flatten(view.find('NForm'))
  assert.equal(nodes.filter(node => node.type === 'NInputNumber').length, 1)
  assert.ok(nodes.map(node => node.text || '').join(' ').includes('Sıra Numarası Ayarları'))
  view.state.localSegment.config.padding = 6
  view.state.handleSave()
  assert.equal(updates.length, 1)
  assert.deepEqual({ ...updates[0].config }, { padding: 6, start: 100, step: 5 })
})
test('list editing reorders choices, rejects duplicates and does not mutate the saved options', async context => {
  const options = [{ label: 'One', code: 'A' }, { label: 'Two', code: 'B' }]
  const updates: any[] = []
  const api = { list: async () => ({ data: { data: [] } }) }
  const view = createVueHarness({ '@/api/savedLists': { savedListsApi: api } }).mount('@/components/format/SegmentEditor.vue', {
    segment: { type: 'select', config: { key: 'unit', options }, order: 0 },
    onUpdate: (value: any) => updates.push(value),
  })
  context.after(view.unmount)
  await flushPromises()
  view.find('NDynamicInput')!.props['onUpdate:value']([...view.state.choices].reverse())
  view.state.choices[0].code = 'A'
  view.state.handleSave()
  assert.equal(updates.length, 0)
  view.state.choices[0].code = 'C'
  view.state.handleSave()
  assert.equal(updates[0].config.options[0].code, 'C')
  assert.equal(options[0].code, 'A')
})

const template = () => ({
  id: '1', revision: 2, name: 'Birimler',
  options: [{ label: 'Bir', code: 'A' }, { label: 'İki', code: 'B' }],
})
async function listEditor(context: any, overrides = {}) {
  const source = template()
  const api = { list: async () => ({ data: { data: [source] } }), ...overrides }
  const harness = createVueHarness({ '@/api/savedLists': { savedListsApi: api } })
  const segment = { type: 'select', config: { key: 'unit', options: [] }, order: 0 }
  const view = harness.mount('@/components/format/SegmentEditor.vue', { segment })
  context.after(view.unmount)
  await flushPromises()
  return { ...view, source, segment, messages: harness.messages, dialogs: harness.dialogs }
}

test('grouping belongs to the segment, survives loading options and locks only grouping and the key', async context => {
  const { state, find, props, segment } = await listEditor(context)
  const checkbox = find('NCheckbox')!
  assert.equal(checkbox.props.checked, false)
  checkbox.props['onUpdate:checked'](true)
  state.selectList('1')
  await flushPromises()
  assert.equal(state.localSegment.config.group_sequence, true)
  assert.equal(state.canOverwrite, false)
  assert.equal(Object.hasOwn(segment.config, 'group_sequence'), false)
  props.groupingLocked = true
  await flushPromises()
  assert.equal(find('NCheckbox')!.props.disabled, true)
  const inputs = flatten(find('NForm')).filter(node => node.type === 'NInput')
  assert.equal(inputs.find(node => node.props.placeholder === 'birim').props.disabled, true)
  assert.equal(inputs.find(node => node.props.placeholder === 'Kod').props.disabled, false)
})

test('overwrite is enabled only for valid changes to the selected list in the editor', async context => {
  const updates: any[] = []
  const { state, source, segment } = await listEditor(context, {
    update: async (id: string, data: any) => {
      updates.push({ id, ...data })
      return { data: { data: { ...data, id, revision: 3 } } }
    },
  })
  assert.equal(state.canOverwrite, false)
  state.selectList('1')
  assert.equal(state.canOverwrite, false)
  state.localSegment.config.key = 'project'
  assert.equal(state.canOverwrite, false)
  state.choices[0].label = 'Yeni'
  assert.equal(state.canOverwrite, true)
  assert.equal(source.options[0].label, 'Bir')
  assert.equal(segment.config.options.length, 0)
  state.choices[0].label = 'Bir'
  assert.equal(state.canOverwrite, false)
  state.choices[0].code = 'B'
  assert.equal(state.canOverwrite, false)
  state.choices[0].code = 'A'
  state.choices.reverse()
  assert.equal(state.canOverwrite, true)
  await state.overwriteList()
  assert.equal(updates.length, 1)
  assert.equal(updates[0].revision, 2)
  assert.equal(updates[0].options[0].code, 'B')
  assert.equal(state.canOverwrite, false)
  state.choices.pop()
  assert.equal(state.canOverwrite, true)
  assert.equal(state.selectedList.options.length, 2)
})

test('personal list writes are independent from applying a segment and deletion preserves the draft', async context => {
  const removed: any[] = []
  const { state, segment, find } = await listEditor(context, {
    create: async (data: any) => ({ data: { data: { ...data, id: 'new', revision: 'r1' } } }),
    remove: async (id: string, rev: string) => removed.push([id, rev]),
  })
  const input = find('NDynamicInput')!
  const blank = input.props['on-create']()
  assert.deepEqual({ ...blank }, { label: '', code: '' })
  input.props['onUpdate:value']([blank])
  state.listName = 'Test'
  assert.equal(state.canCreate, false)
  state.choices[0].label = 'Yeni'
  state.choices[0].code = 'Y'
  assert.equal(state.canCreate, true)
  await state.createList()
  assert.equal(state.selectedList.id, 'new')
  assert.equal(state.canOverwrite, false)
  assert.equal(state.dirty, true)
  assert.equal(segment.config.options.length, 0)
  await state.deleteList()
  assert.deepEqual(removed, [['new', 'r1']])
  assert.equal(state.selectedList, undefined)
  assert.equal(state.choices[0].code, 'Y')
})

test('replacing a modified list requires confirmation and failed concurrent saves retain edits', async context => {
  const pending = deferred<any>()
  const { state, dialogs } = await listEditor(context, { update: () => pending.promise })
  state.choices = [{ label: 'Deneme', code: 'DEN' }]
  state.selectList('1')
  assert.equal(dialogs.shift().negativeText, 'Düzenlemeye devam et')
  assert.equal(state.choices[0].code, 'DEN')
  state.selectList('1')
  dialogs.shift().onPositiveClick()
  state.choices[0].code = 'NEW'
  const saving = state.overwriteList()
  assert.equal(state.canOverwrite, false)
  pending.reject({ response: { status: 409, data: { error: { message: 'Sürüm değişti' } } } })
  await saving
  assert.equal(state.choices[0].code, 'NEW')
  assert.equal(state.selectedList, undefined)
  assert.equal(state.canOverwrite, false)
})

test('selecting identical values stays clean even when option field order differs in storage', async context => {
  const api = { list: async () => ({ data: { data: [template()] } }) }
  const view = createVueHarness({ '@/api/savedLists': { savedListsApi: api } }).mount('@/components/format/SegmentEditor.vue', {
    segment: { type: 'select', order: 0, config: { key: 'unit',
      options: template().options.map(({ code, label }) => ({ code, label })) } },
  })
  context.after(view.unmount)
  await flushPromises()
  view.state.selectList('1')
  assert.equal(view.state.dirty, false)
  assert.equal(view.state.canOverwrite, false)
})

test('a duplicate new name does not detach the currently selected template or discard edits', async context => {
  const { state } = await listEditor(context, {
    create: async () => { throw { response: { status: 409 } } },
  })
  state.selectList('1')
  state.listName = 'Birimler'
  state.choices[0].code = 'NEW'
  await state.createList()
  assert.equal(state.canOverwrite, true)
  assert.equal(state.choices[0].code, 'NEW')
  assert.equal(state.selectedList.id, '1')
})

test('typing a saved name prevents duplicates without loading or overwriting the draft', async t => {
  const { state } = await listEditor(t)
  state.choices = [{ label: 'Yeni', code: 'Y' }]
  state.listName = '  BİRİMLER  '
  assert.equal(state.canCreate, false)
  assert.equal(state.canOverwrite, false)
  assert.equal(state.selectedList, undefined)
  assert.equal(state.choices[0].code, 'Y')
  state.listName = '   '
  assert.equal(state.canCreate, false)
  state.listName = 'Bölüm'
  assert.equal(state.canCreate, true)
  assert.equal(state.listOptions.length, 0)
})

test('editing the selected name allows saving a copy without altering the original', async t => {
  const { state } = await listEditor(t)
  state.selectList('1')
  assert.equal(state.listName, 'Birimler')
  state.choices.reverse()
  assert.equal(state.canOverwrite, true)
  state.listName = 'Yeni liste'
  assert.equal(state.canCreate, true)
  assert.equal(state.selectedList, undefined)
  assert.equal(state.canOverwrite, false)
  state.listName = null
  assert.equal(state.canCreate, false)
  assert.equal(state.choices[0].code, 'B')
})

test('names normalize repeated spaces and combining marks without dropping the letter s', async t => {
  const { state } = await listEditor(t, {
    list: async () => ({ data: { data: [{ ...template(), name: 'Satış Listesi' }] } }),
  })
  state.choices = [{ label: 'Yeni', code: 'Y' }]
  state.listName = '  Satış   LİSTESİ '
  assert.equal(state.canCreate, false)
  state.listName = 'Satış Litesi'
  assert.equal(state.canCreate, true)
})

test('dynamic rule edits validate defaults and sample values before applying', t => {
  const view = createVueHarness({ '@/api/savedLists': { savedListsApi: {} } }).mount('@/components/format/SegmentEditor.vue', {
    segment: { type: 'context', config: { key: 'dept', min_length: 2, max_length: 3, default: 'ABC', char_types: ['numeric'] } },
  })
  t.after(view.unmount)
  assert.equal(view.state.canApply, false)
  view.state.setDefault('')
  assert.equal('default' in view.state.localSegment.config, false)
  assert.equal(view.state.canApply, true)
  view.state.sample = 'X'
  assert.ok(view.state.sampleError)
  view.state.sample = '27'
  assert.equal(view.state.sampleError, '')
  view.state.localSegment.config.pattern = '[0-9]{4}'
  assert.equal(view.state.canApply, false)
})

for (const type of ['context', 'random']) {
  test(type + ' editor switches exclusively between special characters and advanced regex', async t => {
    const view = createVueHarness({ '@/api/savedLists': { savedListsApi: {} } }).mount('@/components/format/SegmentEditor.vue', {
      segment: { type, config: { char_types: [] } },
    })
    t.after(view.unmount)
    const labels = () => flatten(view.find('NForm')).map(node => node.props.label)
    const { config, setCharacterTypes } = view.state
    assert.ok(!labels().includes('Regex'))
    setCharacterTypes(['alpha', 'special'])
    await flushPromises()
    assert.ok(labels().includes('Özel karakterler kümesi'))
    config.custom_chars = '-_'
    setCharacterTypes(['alpha', 'special', 'advanced'])
    await flushPromises()
    assert.deepEqual([...config.char_types], ['advanced'])
    assert.ok(!('custom_chars' in config))
    assert.ok(labels().includes('Regex'))
    assert.ok(!labels().includes('Özel karakterler kümesi'))
    assert.equal(view.find('NInputNumber'), undefined)
    assert.equal(view.state.canApply, true)
    config.pattern = '[A-Z]{2}[0-9]{4}'
    assert.equal(view.state.canApply, true)
    config.pattern = '[A-Z]{2,1}'
    assert.equal(view.state.canApply, false)
    setCharacterTypes(['advanced', 'numeric'])
    await flushPromises()
    assert.deepEqual([...config.char_types], ['numeric'])
    assert.ok(!('pattern' in config))
    assert.ok(!labels().includes('Regex'))
    assert.equal(view.state.canApply, true)
    setCharacterTypes(null)
    assert.deepEqual([...config.char_types], [])
  })
}

test('opening an older definition preserves it and conversion retains its full alphabet', async t => {
  const segment = { type: 'random', config: { length: 4, char_types: ['hex', 'custom'], custom_chars: '-_]' } }
  const applied: any[] = []
  const view = createVueHarness({ '@/api/savedLists': { savedListsApi: {} } }).mount('@/components/format/SegmentEditor.vue', {
    segment, onUpdate: (s: any) => applied.push(s),
  })
  t.after(view.unmount)
  assert.equal(view.state.dirty, false)
  assert.equal(view.state.legacy, true)
  view.state.enableRules()
  await flushPromises()
  assert.equal(view.state.canApply, true)
  view.state.handleSave()
  assert.deepEqual([...applied[0].config.char_types], ['advanced'])
  assert.equal('length' in applied[0].config, false)
  assert.equal('custom_chars' in applied[0].config, false)
  const pattern = new RegExp('^' + applied[0].config.pattern + '$', 'u')
  assert.ok(pattern.test('F]_0') && pattern.test('A-11') && !pattern.test('G123'))
  assert.deepEqual(segment.config.char_types, ['hex', 'custom'])
})
