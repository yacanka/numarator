import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createVueHarness } from '../../test-support/vue.ts'

function flatten(node: any): any[] {
  return [node, ...node.children.flatMap(flatten)]
}

const type = 'sequence'
test(`${type} editor directs start and step changes to format settings while preserving existing JSON`, context => {
  const updates: any[] = []
  const harness = createVueHarness()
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
test('list editing reorders choices, rejects duplicates and does not mutate the saved options', context => {
  const options = [{ label: 'One', code: 'A' }, { label: 'Two', code: 'B' }]
  const updates: any[] = []
  const view = createVueHarness().mount('@/components/format/SegmentEditor.vue', {
    segment: { type: 'select', config: { key: 'unit', options }, order: 0 },
    onUpdate: (value: any) => updates.push(value),
  })
  context.after(view.unmount)
  view.state.moveChoice(1, -1)
  view.state.choices[0].code = 'A'
  view.state.handleSave()
  assert.equal(updates.length, 0)
  view.state.choices[0].code = 'C'
  view.state.handleSave()
  assert.equal(updates[0].config.options[0].code, 'C')
  assert.equal(options[0].code, 'A')
})
