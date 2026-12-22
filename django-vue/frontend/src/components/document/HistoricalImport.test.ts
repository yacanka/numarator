import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { reactive } from 'vue'
import { createVueHarness, deferred, flushPromises } from '../../../test-support/vue.ts'
import type { HistoricalInput, HistoricalResult } from '../../types/history.ts'

const valid = { errors: [], created: 0 }
const first = { number: '00123', date: '2024-02-29' }
const second = { number: '00124', date: '1900-01-01' }

function setup(t: TestContext, overrides = {}, isAdmin = true) {
  const auth = reactive({ isAdmin })
  const params: any[] = []
  const checks: HistoricalInput[] = []
  const saves: { input: HistoricalInput; requestId: string }[] = []
  const events: unknown[] = []
  const harness = createVueHarness({
    '@/stores/auth': { useAuthStore: () => auth },
    '@/api/formats': { formatsApi: {
      async getFormats(options: unknown) {
        params.push(options)
        return { data: {
          pagination: { count: 1, total_pages: 1 },
          data: [{ id: 'fmt', code: 'A', name: 'Arşiv', status: 'deprecated' }],
        } }
      },
    } },
    '@/api/history': { historyApi: {
      preview: async (input: HistoricalInput) => { checks.push(input); return valid },
      save: async (input: HistoricalInput, requestId: string) => {
        saves.push({ input, requestId })
        return { errors: [], created: input.rows.length }
      },
      ...overrides,
    } },
  }, { crypto })
  const view = harness.mount('@/components/document/HistoricalImport.vue', {
    onSaved: (count: number) => events.push(count), onClose: () => events.push('close'),
  })
  t.after(view.unmount)
  return { ...view, auth, params, checks, saves, events }
}

function fill(state: any, rows = [first]) {
  state.formatId = 'fmt'
  state.rows = rows.map(row => ({ ...row }))
}

test('non-admins have no modal, format lookup, preview or save access', async t => {
  const { find, params, state, checks, saves } = setup(t, {}, false)
  await flushPromises()
  fill(state)
  await state.preview()
  await state.save()
  assert.equal(find('NModal'), undefined)
  assert.deepEqual([params, checks, saves], [[], [], []])
})

test('manual entry trims numbers, converts dates and allows inactive formats', async t => {
  const { state, params, checks, saves, events } = setup(t)
  await flushPromises()
  assert.equal(params[0].compact, 1)
  assert.equal(params[0].status, undefined)
  assert.equal(state.formats[0].value, 'fmt')
  await state.preview()
  assert.equal(checks.length, 0)
  fill(state, [{ number: ' 00123 ', date: '29.02.2024' }])
  state.append()
  Object.assign(state.rows[1], second)
  await state.save()
  assert.equal(saves.length, 0)
  await state.preview()
  assert.equal(JSON.stringify(checks[0]), JSON.stringify({ format_id: 'fmt', rows: [first, second] }))
  await state.save()
  await state.save()
  assert.equal(saves.length, 1)
  assert.equal(saves[0].input, checks[0])
  assert.deepEqual(events, [2])
})

test('Excel input accepts CRLF and leading zeroes, retains existing work and rejects malformed columns', async t => {
  const { state, checks } = setup(t)
  state.formatId = 'fmt'
  let intercepted = false
  state.paste({
    clipboardData: { getData: () => '00123\t29.02.2024\r\n00124\t1900-01-01\r\n' },
    preventDefault: () => { intercepted = true },
  })
  assert.equal(intercepted, true)
  await state.preview()
  assert.equal(JSON.stringify(checks[0].rows), JSON.stringify([first, second]))
  state.togglePaste(true)
  state.clipboard = '00125\t01.01.2024\textra\n00126'
  state.insertRows()
  assert.match(state.pasteError, /1, 2/)
  assert.equal(state.rows.length, 2)
  assert.equal(state.pasting, true)
  state.clipboard = '00125\t01.01.2024'
  state.insertRows()
  assert.equal(state.rows.length, 3)
  assert.equal(state.rows[2].number, '00125')
  assert.equal(state.reviewed, undefined)
})

test('pasting never silently truncates a batch over 100 rows', t => {
  const { state } = setup(t)
  state.togglePaste(true)
  state.clipboard = '123\t2024-02-29\n'.repeat(101)
  state.insertRows()
  assert.match(state.pasteError, /100/)
  assert.equal(state.rows.length, 1)
  state.clipboard = '123\t2024-02-29\n'.repeat(100)
  state.insertRows()
  state.append()
  assert.equal(state.rows.length, 100)
})

test('local validation and multiple server conflicts appear together and block saving', async t => {
  const { state, saves } = setup(t, {
    preview: async () => ({ created: 0, errors: [
      { row: 1, message: 'Numara kayıtlı.' }, { row: 1, message: 'Aynı numara tekrarlandı.' },
    ] }),
  })
  fill(state, [
    first, { number: '', date: '29.02.1900' }, { number: 'A\tB', date: '1899-12-31' },
    { number: '🚲'.repeat(201), date: '9999-01-01' }, { number: '🚲'.repeat(200), date: '29.02.2000' },
    { number: 'A\t', date: first.date },
  ])
  await state.preview()
  assert.equal(state.byRow.size, 5)
  assert.equal(state.byRow.get(6).length, 1)
  for (const index of [1, 2, 3, 4]) assert.equal(state.byRow.get(index).length, 2)
  assert.equal(state.byRow.has(5), false)
  await state.save()
  assert.equal(saves.length, 0)
})

test('any row or format change invalidates the preview, including a response arriving late', async t => {
  const pending = deferred<HistoricalResult>()
  const { state, saves } = setup(t, { preview: () => pending.promise })
  fill(state)
  const preview = state.preview()
  state.rows[0].number = 'new'
  pending.resolve(valid)
  await preview
  assert.equal(state.reviewed, undefined)
  for (const edit of [
    () => { state.formatId = 'new' }, () => { state.rows[0].date = second.date },
    () => { state.append(); Object.assign(state.rows[1], second) }, () => state.remove(1),
  ]) {
    await state.preview()
    assert.ok(state.reviewed)
    edit()
    await state.save()
    assert.equal(state.reviewed, undefined)
  }
  assert.equal(saves.length, 0)
})

test('lost save response can be retried with the same UUID, without concurrent submissions', async t => {
  const pending = deferred<HistoricalResult>()
  const ids: string[] = []
  const { state, events } = setup(t, {
    save: async (_: HistoricalInput, id: string) => {
      ids.push(id)
      return ids.length === 1 ? pending.promise : { created: 1, errors: [] }
    },
  })
  fill(state)
  await state.preview()
  const initial = state.save()
  await state.save()
  state.close()
  assert.deepEqual(events, [])
  assert.equal(ids.length, 1)
  pending.reject(new Error('offline'))
  await initial
  assert.ok(state.failure)
  await state.save()
  assert.equal(ids.length, 2)
  assert.match(ids[0], /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(ids[1], ids[0])
  assert.deepEqual(events, [1])
})

test('a newly occupied number is reported on save and requires a new preview', async t => {
  const { state, events } = setup(t, {
    save: async () => ({ created: 0, errors: [{ row: 1, message: 'Numara kayıtlı.' }] }),
  })
  fill(state)
  await state.preview()
  await state.save()
  assert.equal(state.byRow.get(1)[0], 'Numara kayıtlı.')
  assert.equal(state.reviewed, undefined)
  assert.deepEqual(events, [])
  state.close()
  assert.deepEqual(events, ['close'])
})
