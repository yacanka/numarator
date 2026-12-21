import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDemo } from '../demo/seed.ts'
import { MemoryStore } from '../demo/memory.ts'
import { analysis } from './analytics.ts'
import { saveCategory, saveFormat } from './catalog.ts'
import { issue, setStatus } from './documents.ts'
import { initializeGate } from './schema.ts'
import { saveStatus } from './statuses.ts'

async function setup() {
  const db = new MemoryStore()
  await initializeGate(db)
  const s = { db, user: (await createDemo()).user }
  const member = { db, user: { ...s.user, username: 'DOMAIN\\member', id: 2 } }
  const category = (await saveCategory(s, undefined, { code: 'C', name: 'Kategori' }))!
  const format = async (code: string, category?: string) => (await saveFormat(s, 'create', undefined, {
    code, category, name: code, status: 'active',
    segments_config: [{ type: 'static', order: 0, config: { value: code } }, { type: 'sequence', order: 1, config: {} }],
  }))!
  const one = await format('ONE', category.id)
  const two = await format('TWO')
  const special = await saveStatus(s, undefined, { name: 'Özel', color: '#113355' })
  const monday = Date.parse('2026-05-31T21:00:00Z')
  let time = monday - 1000
  db.now = () => new Date(time)
  const [earlier] = await issue(member, one.id)
  await setStatus(s, [earlier], 'used')
  time = monday
  const [,cancelled] = await issue(member, one.id, { count: 2 })
  await setStatus(s, [cancelled], 'cancelled', 'İptal')
  time += 10000
  const [integration] = await issue(member, one.id, {}, 'request', 'integration')
  await setStatus(s, [integration], special.code)
  await issue(s, two.id)
  time = monday + 86400000
  await issue(s, two.id)
  return { s, category, one, two, special }
}

test('analytics groups local days, weekdays, statuses and formats including cancelled and bulk documents', async () => {
  const { s, one, special } = await setup()
  const report = await analysis(s, {})
  assert.deepEqual([report.total, report.manual, report.integration, report.first_day], [6, 5, 1, '2026-05-31'])
  assert.deepEqual(report.days, [
    { date: '2026-05-31', count: 1 }, { date: '2026-06-01', count: 4 }, { date: '2026-06-02', count: 1 },
  ])
  assert.deepEqual(report.hours, [
    { weekday: 0, hour: 0, count: 4 }, { weekday: 1, hour: 0, count: 1 }, { weekday: 6, hour: 23, count: 1 },
  ])
  assert.deepEqual(report.statuses.find(row => row.code === special.code),
    { name: 'Özel', code: special.code, color: '#113355', count: 1 })
  assert.equal(report.statuses.find(row => row.code === 'cancelled')?.count, 1)
  assert.deepEqual(report.formats[0], { id: one.id, code: 'ONE', name: 'ONE', count: 4 })
  assert.deepEqual(report.users[0], { id: 2, username: 'member', count: 3, last_at: '2026-05-31T21:00:00.000Z' })
})

test('analytics intersects inclusive dates, category, format and manual user filters', async () => {
  const { s, category, one, two } = await setup()
  const dates = { date_from: '2026-06-01', date_to: '2026-06-01' }
  assert.equal((await analysis(s, dates)).total, 4)
  assert.equal((await analysis(s, { ...dates, source: 'manual' })).total, 3)
  assert.equal((await analysis(s, { ...dates, category: category.id })).total, 3)
  const result = await analysis(s, { ...dates, category: category.id, format_id: one.id, generated_by: 2 })
  assert.deepEqual([result.total, result.integration, result.first_day], [2, 0, '2026-06-01'])
  assert.equal((await analysis(s, { format_id: two.id, category: category.id })).total, 0)
  assert.deepEqual((await analysis(s, { source: 'integration' })).users, [])
  const { statuses, ...empty } = await analysis(s, { source: 'integration', generated_by: 2 })
  assert.equal(statuses.length, 5)
  assert.ok(statuses.every(row => row.count === 0 && row.color && row.name))
  assert.deepEqual(empty,
    { total: 0, manual: 0, integration: 0, first_day: null, days: [], hours: [], formats: [], users: [] })
})

test('analytics rejects permission failures, invalid filters and cancelled requests', async () => {
  const s = await createDemo()
  await assert.rejects(analysis({ ...s, user: { ...s.user, is_staff: false } }, {}), { status: 403 })
  for (const filters of [
    { date_from: '2026-02-29' }, { date_from: '2026-01-02', date_to: '2026-01-01' },
    { generated_by: -1 }, { format_id: 'invalid' }, { category: '' }, { source: 'untrusted' },
  ]) await assert.rejects(analysis(s, filters), { status: 400 })
  await assert.rejects(analysis(s, {}, AbortSignal.abort()), { name: 'AbortError' })
})
