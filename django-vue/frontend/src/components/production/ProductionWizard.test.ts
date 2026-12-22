import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createVueHarness, deferred, flushPromises } from '../../../test-support/vue.ts'
import { document, format, getStatuses } from '../../../test-support/fixtures.ts'

const choice = {
  type: 'select', label: 'Birim', order: 2, description: 'Sorumlu birim',
  config: { key: 'unit', options: [{ label: 'Muhasebe', code: 'MH' }, { label: 'Satış', code: 'ST' }] },
}
const contextField = { type: 'context', order: 3, config: { key: 'job', max_length: 3, default: 'abc' } }
const sequence = { type: 'sequence', order: 5, config: { padding: 4 } }

function setup(t: any, segments: any[], generate = async () => document(), grants = ['numbers.generate']) {
  const requests: any[] = []
  const harness = createVueHarness({
    '@/stores/auth': { useAuthStore: () => ({ user: { username: 'test' }, can: (key: string) => grants.includes(key) }) },
    '@/stores/formats': { useFormatsStore: () => ({
      generateNumber(id: string, payload: any) {
        requests.push([id, payload])
        return generate()
      },
    }) },
    'vue-router': { useRouter: () => ({}) },
    '@/api/documents': { documentsApi: { getStatuses } },
    '@/components/document/DocumentAttachments.vue': { default: 'attachments', __esModule: true },
  })
  const view = harness.mount('@/components/production/ProductionWizard.vue', {
    format: { ...format(), revision: 'rev-1', segments_config: segments, preview_dates: { YYYY: '2026' } },
  })
  t.after(view.unmount)
  return { ...view, requests, number: () => view.state.parts.map((part: any) => part.text).join('') }
}

test('ordered inputs, duplicate keys, placeholders and edits match the nine segment types', async t => {
  const { state, number, requests } = setup(t, [
    sequence, { type: 'static', config: { value: 'D' }, order: 0 }, choice, contextField,
    { type: 'date', order: 1, config: {} }, { type: 'separator', order: 1, config: {} },
    { type: 'user_code', order: 4, config: {} }, { ...contextField, order: 4, config: { key: 'job', max_length: 1 } },
    { type: 'random', order: 6, config: { length: 2 } }, { type: 'checksum', order: 7, config: {} },
  ])
  assert.equal(number(), 'D2026-[UNIT]ABCtestA####XX#')
  assert.equal(state.step.label, 'Birim')
  assert.equal(state.steps.length, 2)
  assert.equal(state.step.description, 'Sorumlu birim')
  state.back(2)
  state.value = 'Muhasebe'
  await state.advance()
  assert.equal(state.current, 1)
  assert.match(state.error, /seçenek/)
  state.value = 'MH'
  await state.advance()
  assert.equal(state.value, 'abc')
  assert.equal(state.parts.filter((part: any) => part.active).length, 2)
  state.value = '   '
  await state.advance()
  assert.match(state.error, /doldurun/)
  state.value = 'xyz'
  state.back(1)
  state.back(2)
  assert.equal(state.current, 1)
  assert.equal(state.value, 'MH')
  state.value = 'ST'
  await state.advance()
  assert.equal(number(), 'D2026-STXYZtestX####XX#')
  assert.equal(requests.length, 0)
  await state.advance()
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [
    ['format-a', { count: 1, expected_revision: 'rev-1', context_data: { unit: 'ST', job: 'xyz' } }],
  ])
  state.repeat()
  assert.equal(state.current, 1)
  assert.equal(state.value, 'ST')
  assert.equal(number(), 'D2026-STXYZtestX####XX#')
  assert.equal(requests.length, 1)
})

test('list search appears above twelve options and submits the matching code', async t => {
  const options = Array.from({ length: 12 }, (_, i) => ({ label: 'Birim ' + i, code: 'B' + i }))
  const { find, state, requests } = setup(t, [
    { ...choice, config: { key: 'unit', options } },
    { ...choice, order: 3, config: { key: 'team', options: [...options, { label: 'İletişim', code: 'ILT' }] } },
    sequence,
  ])
  assert.equal(find('NInput'), undefined)
  find('input')!.props.onChange()
  await state.advance()
  await flushPromises()
  const search = find('NInput')!
  assert.equal(search.props.placeholder, 'Seçenek ara')
  search.props['onUpdate:value']('iletişim')
  await flushPromises()
  assert.equal(find('input')!.props.value, 'ILT')
  search.props['onUpdate:value']('b11')
  await flushPromises()
  assert.equal(find('input')!.props.value, 'B11')
  find('input')!.props.onChange()
  await state.advance()
  assert.deepEqual({ ...requests[0][1].context_data }, { unit: 'B0', team: 'B11' })
})

test('unfilled fields show their keys even when their labels match', t => {
  const { number } = setup(t, [
    choice, { type: 'context', label: choice.label, order: 3, config: { key: 'birim_kodu' } },
  ])
  assert.equal(number(), '[UNIT][BIRIM_KODU]')
})

test('a format without inputs waits for confirmation and double clicks issue once', async t => {
  const pending = deferred<any>()
  const { state, requests, find } = setup(t, [sequence], () => pending.promise)
  assert.equal(state.steps.length, 0)
  assert.equal(requests.length, 0)
  const first = state.advance()
  await state.advance()
  assert.equal(requests.length, 1)
  pending.resolve(document())
  await first
  await flushPromises()
  assert.equal(state.result.document_number, 'DOC-0001')
  assert.equal(find('attachments'), undefined)
  assert.equal(find('NSelect'), undefined)
  await state.advance()
  assert.equal(requests.length, 1)
})

test('uncertain outcomes keep answers and never retry automatically', async t => {
  const { state, requests } = setup(t, [contextField], async () => { throw new Error('offline') })
  state.value = 'xy'
  await state.advance()
  assert.match(state.error, /doğrulanamadı/)
  assert.equal(state.value, 'xy')
  assert.equal(state.busy, false)
  assert.equal(requests.length, 1)
})

test('missing generation permission prevents submitting', async t => {
  const { state, requests } = setup(t, [sequence], undefined, ['formats.view'])
  await state.advance()
  assert.equal(requests.length, 0)
})

test('result respects independent cancellation rights and refreshes a conflicting document', async t => {
  const requests: any[] = []
  const harness = createVueHarness({
    '@/stores/auth': { useAuthStore: () => ({ can: (code: string) => ['documents.view', 'numbers.cancel'].includes(code) }) },
    'vue-router': { useRouter: () => ({}) },
    '@/components/document/DocumentAttachments.vue': { default: 'attachments', __esModule: true },
    '@/api/documents': { documentsApi: {
      getStatuses,
      async updateStatus(...args: any[]) {
        requests.push(args)
        throw { response: { status: 409 } }
      },
      async getDocument(id: string) { return { data: { data: { ...document(id), status: 'used' } } } },
    } },
  })
  const view = harness.mount('@/components/production/ProductionResult.vue', { document: document('123') })
  t.after(view.unmount)
  assert.equal(view.find('attachments'), undefined)
  await flushPromises()
  assert.equal(view.state.options.length, 1)
  view.state.target = 'expired'
  await view.state.saveStatus()
  assert.equal(requests.length, 0)
  view.state.target = 'cancelled'
  await flushPromises()
  assert.equal(view.find('NInput'), undefined)
  await view.state.saveStatus()
  assert.deepEqual(requests, [['123', 'cancelled', '', 'active']])
  assert.equal(view.state.target, null)
  assert.equal(view.state.doc.status, 'used')
  assert.match(view.state.error, /değişti/)
})

test('invalid characters and short values cannot enter production', async t => {
  const { state, requests } = setup(t, [
    { type: 'context', label: 'Kod', config: { key: 'code', min_length: 2, max_length: 3, char_types: ['numeric'], pattern: '[0-9]{2}' } },
  ])
  state.value = 'x1'
  assert.equal(state.value, '')
  state.value = '1'
  await state.advance()
  assert.equal(requests.length, 0)
  assert.ok(state.error)
  state.value = '123'
  await state.advance()
  assert.equal(requests.length, 0)
  state.value = '12'
  await state.advance()
  assert.equal(requests.length, 1)
})

test('advanced patterns set the wizard length and reject invalid complete answers', async t => {
  const { state, number, requests } = setup(t, [
    { type: 'context', order: 0, config: { key: 'code', char_types: ['advanced'], pattern: '[ÇŞ][0-9]{10}' } },
    { type: 'random', order: 1, config: { char_types: ['advanced'], pattern: '[0-9]{2}' } },
  ])
  assert.equal(state.step.maxLength, 11)
  state.value = 'Ç123456789X'
  await state.advance()
  assert.equal(requests.length, 0)
  state.value = 'Ç1234567890'
  assert.equal(number(), 'Ç1234567890XX')
  await state.advance()
  assert.equal(requests.length, 1)
})
