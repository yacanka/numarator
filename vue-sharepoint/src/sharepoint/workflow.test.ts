import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveUser, seedAccess } from '../domain/access.ts'
import { saveFormat, versions } from '../domain/catalog.ts'
import { issue, setStatus, validateNumber } from '../domain/documents.ts'
import { gate } from '../domain/publication.ts'
import { checkIntegrity } from '../domain/integrity.ts'
import { history, statistics } from '../domain/queries.ts'
import { initializeGate, lists } from '../domain/schema.ts'
import { server } from '../../test-support/sharepoint.ts'

test('SP2019 verbose REST • issue, replay, validate, change status and list the committed numbers', async () => {
  const { db, seen } = server()
  await initializeGate(db)
  await seedAccess(db)
  const s = { db, user: await resolveUser(db, await db.currentUser()) }
  const original = await gate(db)
  const format = await saveFormat(s, 'create', undefined, {
    code: 'EVR', name: 'Giden Evrak', status: 'active', sequence_reset_period: 'yearly',
    segments_config: [
      { type: 'static', order: 0, config: { value: 'EVR-' } },
      { type: 'date', order: 1, config: { format: 'YYYY' } },
      { type: 'separator', order: 2, config: { value: '-' } },
      { type: 'sequence', order: 3, config: { padding: 4 } },
    ],
  })
  assert.ok(format)
  assert.equal((await versions(s, format.id)).length, 1)
  await assert.rejects(db.update(lists.Sequences, original, { NumPending: 'stale' }), { status: 412 })
  const input = { count: 2, external_reference: "İşlem & A'nın kaydı" }
  const docs = await issue(s, format.id, input, 'request-1')
  assert.deepEqual(docs.map(d => d.document_number), ['EVR-2025-0001', 'EVR-2025-0002'])
  const writes = seen.inserts + seen.merges
  assert.deepEqual(await issue(s, format.id, input, 'request-1'), docs)
  assert.equal(seen.inserts + seen.merges, writes)
  const page = await history(s, { format_id: format.id })
  assert.deepEqual(page.data.map(d => d.id), [docs[1].id, docs[0].id])
  assert.equal(page.data[1].external_reference, input.external_reference)
  assert.equal((await validateNumber(s, docs[0].document_number)).valid, true)
  const [used] = await setStatus(s, [{ id: docs[0].id, expected_status: 'active' }], 'used')
  assert.equal(used.status, 'used')
  assert.equal((await validateNumber(s, docs[0].document_number)).valid, false)
  assert.equal((await history(s, { status: 'active' })).pagination.count, 1)
  assert.equal((await statistics(s)).documents.used_count, 1)
  const projected = await db.get(lists.Documents,Number(used.id))
  assert.equal(projected.GeneratedById,s.user.id)
  assert.equal(projected.NumStatus,'used')
  assert.equal((await db.get(lists.Formats,projected.FormatLookupId)).NumKey,format.id)
  assert.equal((await checkIntegrity(db)).updated,0)
  assert.equal((await gate(db)).NumPending, null)
  assert.equal((await db.rows(lists.AuditLogs)).length, 3)
  assert.ok(seen.windows >= 2 && seen.merges > 3 && seen.inserts > 2)
  assert.equal(seen.digests, 1)
  assert.equal(seen.stale, 1)
})
