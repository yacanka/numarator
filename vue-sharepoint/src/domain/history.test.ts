import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDemo } from '../demo/seed.ts'
import { server } from '../../test-support/sharepoint.ts'
import { analysis } from './analytics.ts'
import { detail, saveFormat } from './catalog.ts'
import { issue, setStatus, validateNumber } from './documents.ts'
import { preview, save } from './history.ts'
import { checkIntegrity } from './integrity.ts'
import { gate, recover } from './publication.ts'
import { creators, history, recent, statistics } from './queries.ts'
import { initializeGate, lists, type Session } from './schema.ts'
import { seedAccess } from './access.ts'

async function setup(rest = false) {
  const sample = await createDemo()
  const db = rest ? server().db : sample.db
  if (rest) {
    await seedAccess(db)
    await initializeGate(db)
  }
  db.now = () => new Date('2026-01-02T21:01:00Z')
  const s: Session = { db, user: { ...sample.user, is_superuser: false } }
  const f = (await saveFormat(s, 'create', undefined, { code: 'HIST', name: 'Format', status: 'active',
    sequence_start: 120, segments_config: [{ type: 'sequence', config: { padding: 3 }, order: 0 }],
  }))!
  const input = (...numbers: string[]) => ({
    format_id: f.id, rows: numbers.map(number => ({ number, date: '2026-01-03' })),
  })
  return { s, db, f, input }
}

test('historical preview reports every bad row and cancelled conflict without saving any row', async () => {
  const { s, db, f, input } = await setup()
  const [existing] = await issue(s, f.id)
  await setStatus(s, [existing], 'cancelled', 'Hata')
  const draft = input(' 120 ', 'foo', ' foo', ' ', 'bad\tkey', 'x'.repeat(201), 'day', 'past', 'future', 'ok')
  draft.rows[6].date = '2025-02-29'
  draft.rows[7].date = '1899-12-31'
  draft.rows[8].date = '2026-01-04'
  const before = await gate(db)
  const result = await preview(s, draft)
  assert.deepEqual(result.errors.map(e => e.row), [1, 2, 3, 4, 5, 6, 7, 8, 9])
  assert.deepEqual(await gate(db), before)
  assert.deepEqual(await save(s, draft, crypto.randomUUID()), result)
  assert.equal((await validateNumber(s, 'ok')).exists, false)
  const member = { db, user: { ...s.user, is_staff: false } }
  await assert.rejects(preview(member, draft), { status: 403 })
  await assert.rejects(save(member, draft, crypto.randomUUID()), { status: 403 })
  await assert.rejects(save(s, input('abc'), 'invalid'), { status: 400 })
  await assert.rejects(preview(s, input()), { status: 400 })
  await assert.rejects(preview(s, input(...Array(101).fill('123'))), { status: 400 })
})

test('historical rows keep original dates and audit details without affecting production statistics or sequence', async () => {
  const { s, db, f, input } = await setup(true)
  await issue(s, f.id)
  const before = await statistics(s)
  const beforeUsers = await creators(s)
  const beforeRecent = await recent(s, 'all')
  const beforeUsage = await analysis(s, {})
  const key = crypto.randomUUID()
  const long = '😀'.repeat(200)
  const draft = input(' 150 ', long)
  draft.rows[1].date = '1900-01-01'
  assert.deepEqual(await preview(s, draft), { created: 0, errors: [] })
  assert.deepEqual(await save(s, draft, key), { created: 2, errors: [] })
  assert.deepEqual(await save(s, draft, key), { created: 2, errors: [] })
  await assert.rejects(save(s, input('151'), key), { status: 409 })
  const rows = await history(s, { document_number: long, date_from: '1900-01-01', date_to: '1900-01-01' })
  assert.equal(rows.pagination.count, 1)
  const [doc] = rows.data
  assert.equal(doc.is_historical, true)
  assert.equal(doc.sequence_value, null)
  assert.equal(doc.generated_by, null)
  assert.equal(doc.generated_by_username, '')
  assert.equal(doc.imported_by, s.user.id)
  assert.equal(doc.imported_by_username, s.user.username)
  assert.equal(doc.imported_at, db.now().toISOString())
  assert.equal(doc.generated_at.slice(0, 10), '1900-01-01')
  assert.equal((await detail(s, f.id)).total_generated, 3)
  const after = await statistics(s)
  assert.equal(after.formats.total_documents, before.formats.total_documents + 2)
  assert.equal(after.documents.today_count, before.documents.today_count)
  assert.deepEqual(after.documents.activity, before.documents.activity)
  assert.deepEqual(await analysis(s, {}), beforeUsage)
  assert.deepEqual(await creators(s), beforeUsers)
  assert.deepEqual(await recent(s, 'all'), beforeRecent)
  assert.deepEqual(await recent(s, 'mine'), beforeRecent)
  assert.equal((await issue(s, f.id))[0].document_number, '121')
  await checkIntegrity(db)
})

test('single, bulk and integration generation skip long occupied runs including cancelled imports across formats', async () => {
  const { s, f, input } = await setup()
  const alternate = (await saveFormat(s, 'duplicate', f.id))!
  const rows = Array.from({ length: 100 }, (_, i) => String(120 + i + Math.floor(i / 10)))
  const draft = { ...input(...rows), format_id: alternate.id }
  assert.equal((await save(s, draft, crypto.randomUUID())).created, 100)
  const [doc] = (await history(s, { document_number: '125' })).data
  await setStatus(s, [doc], 'cancelled', 'Hatalı giriş')
  assert.equal((await preview(s, input('125'))).errors.length, 1)
  assert.equal((await issue(s, f.id))[0].document_number, '130')
  assert.deepEqual((await issue(s, f.id, { count: 2 })).map(d => d.document_number), ['141', '152'])
  assert.equal((await issue(s, f.id, {}, 'integration-id', 'integration'))[0].document_number, '163')
  await checkIntegrity(s.db)
})

test('REST lookahead starts only on collision and stops at the last needed candidate even near a format limit', async () => {
  const { s, f, input } = await setup(true)
  const sizes: number[] = []
  const lookup = s.db.lookupMany!.bind(s.db)
  s.db.lookupMany = async (table, field, keys) => {
    if (field === 'NumNumber') sizes.push(keys.length)
    return lookup(table, field, keys)
  }
  await issue(s, f.id)
  assert.deepEqual(sizes, [])
  const draft = input(...Array.from({ length: 52 }, (_, i) => String(i + 121)))
  await save(s, draft, crypto.randomUUID())
  sizes.length = 0
  assert.equal((await issue(s, f.id))[0].sequence_value, '173')
  assert.deepEqual(sizes, [20, 20, 20])
  assert.equal((await issue(s, f.id))[0].sequence_value, '174')
  const limited = (await saveFormat(s, 'create', undefined, { code: 'END', name: 'Son', status: 'active',
    sequence_start: 998, validation_regex: '^[0-9]{3}$', segments_config: f.segments_config,
  }))!
  await save(s, input('998'), crypto.randomUUID())
  assert.equal((await issue(s, limited.id))[0].sequence_value, '999')
  await assert.rejects(issue(s, limited.id), /deseni/)
})

test('a full batch of long Unicode numbers fits via bounded publication pages and preserves exact values', async () => {
  const { s, db, input } = await setup()
  // Deterministic high-entropy data exercises the multi-page fallback rather than compression alone.
  let state = 23
  const numbers = Array.from({ length: 100 }, () => Array.from({ length: 200 }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return String.fromCodePoint(0x20000 + (state >>> 16) % 65534)
  }).join(''))
  const payload = input(...numbers)
  assert.deepEqual(await save(s, payload, crypto.randomUUID()), { errors: [], created: 100 })
  const pages = await db.rows(lists.Operations, { filter: "NumState eq 'Transfer'" })
  assert.ok(pages.length > 1)
  assert.ok(pages.every(page => page.NumData.length <= 63000))
  for (const number of [numbers[0], numbers.at(-1)!]) {
    assert.equal((await history(s, { document_number: number })).data[0].document_number, number)
  }
  await checkIntegrity(db)
})

test('competing imports publish once and a constant format retains bounded retries', async () => {
  const { s, db, input } = await setup()
  const results = await Promise.all([save(s, input('X'), crypto.randomUUID()), save(s, input('X'), crypto.randomUUID())])
  assert.deepEqual(results.map(r => r.created).sort(), [0, 1])
  const constant = (await saveFormat(s, 'create', undefined, { code: 'FIXED', name: 'Sabit', status: 'active',
    segments_config: [{ type: 'static', order: 0, config: { value: 'X' } }],
  }))!
  const rows = db.rows.bind(db)
  let attempts = 0
  db.rows = async (table, query) => {
    if (table === lists.Documents && query?.filter?.startsWith('NumNumber ')) {
      assert.ok(++attempts <= 5)
    }
    return rows(table, query)
  }
  await assert.rejects(issue(s, constant.id), /Benzersiz/)
  assert.equal(attempts, 5)
})

test('historical save rechecks after preview and recovers unpublished batches without reissuing', async () => {
  const { s, db, f, input } = await setup()
  const draft = input('120', '121')
  assert.deepEqual((await preview(s, draft)).errors, [])
  await issue(s, f.id)
  assert.deepEqual((await save(s, draft, crypto.randomUUID())).errors.map(e => e.row), [1])
  assert.equal((await validateNumber(s, '121')).exists, false)
  const request = crypto.randomUUID()
  const retry = input('121', '122')
  const create = db.create.bind(db)
  let writes = 0
  db.create = async (list, fields) => {
    if (list === lists.Documents && ++writes === 2) throw new Error('offline')
    return create(list, fields)
  }
  await assert.rejects(save(s, retry, request), /offline/)
  assert.equal((await validateNumber(s, '121')).exists, false)
  await recover(s, await gate(db))
  assert.equal((await save(s, retry, request)).created, 2)
  assert.equal((await detail(s, f.id)).total_generated, 3)
  await checkIntegrity(db)
})
