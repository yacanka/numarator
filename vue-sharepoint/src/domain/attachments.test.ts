import assert from 'node:assert/strict'
import test from 'node:test'
import { MemoryStore } from '../demo/memory.ts'
import { SpError, type Store } from '../sharepoint/store.ts'
import { downloadAttachment, listAttachments, uploadAttachment } from './attachments.ts'
import { create, decode, initializeGate, lists, type Session } from './schema.ts'

const bytes = '%PDF-1.4\n%%EOF\n'
const file = new File([bytes], 'başvuru #1.PDF')
const signal = new AbortController().signal
const ignore = () => {}
const permissions = ['files.upload', 'files.download', 'files.view', 'documents.view']

async function fixture(db: Store = new MemoryStore(), grants = permissions): Promise<Session> {
  await initializeGate(db)
  for (const id of ['1', '2']) await create(db, 'Documents', 'doc-' + id, { id })
  return { db, user: { id: 42, username: 'test', email: '', first_name: '', last_name: '',
    is_staff: false, is_superuser: false, role: 'operator', permissions: grants } }
}

test('two same-name uploads get independent metadata, download keys and original bytes', async () => {
  const session = await fixture()
  const progress: number[] = []
  const first = await uploadAttachment(session, '1', file, signal, value => progress.push(value))
  const second = await uploadAttachment(session, '1', file, signal, ignore)
  assert.notEqual(first.id, second.id)
  assert.equal(first.original_name, file.name)
  assert.equal(first.uploaded_by_username, session.user.username)
  assert.equal(progress.at(-1), 100)
  const result = await listAttachments(session, '1', 1, signal)
  assert.deepEqual(result.data, [second, first])
  assert.equal(result.pagination.count, 2)
  assert.equal((await listAttachments(session, '2', 1, signal)).pagination.count, 0)
  const blob = await downloadAttachment(session, '1', first.id, signal)
  assert.equal(blob.type, 'application/octet-stream')
  assert.equal(await blob.text(), bytes)
  await assert.rejects(downloadAttachment(session, '2', first.id, signal), { status: 404 })
  await assert.rejects(downloadAttachment(session, '1', '../bad', signal), { status: 404 })
  session.db.download = async () => new Blob([bytes.replace('1.4', '1.5')])
  await assert.rejects(downloadAttachment(session, '1', first.id, signal), { status: 409 })
})

test('every operation requires both its grant and a visible document', async () => {
  for (const grants of [['documents.view'], permissions.filter(value => value !== 'documents.view')]) {
    const session = await fixture(new MemoryStore(), grants)
    await assert.rejects(listAttachments(session, '1', 1, signal), { status: 403 })
    await assert.rejects(uploadAttachment(session, '1', file, signal, ignore), { status: 403 })
    await assert.rejects(downloadAttachment(session, '1', 'invalid', signal), { status: 403 })
  }
  const session = await fixture()
  await session.db.create(lists.Documents, { NumKey: 'pending', NumNext: '{}', NumPending: 'pending' })
  await assert.rejects(uploadAttachment(session, '3', file, signal, ignore), { status: 404 })
  await assert.rejects(listAttachments(session, '0', 1, signal), { status: 400 })
  await assert.rejects(uploadAttachment(session, '1', new File(['x'], 'a.pdf'), signal, ignore), /geçerli/)
  await assert.rejects(uploadAttachment(session, '1', file, AbortSignal.abort(), ignore), { name: 'AbortError' })
  assert.deepEqual(await session.db.rows(lists.Attachments), [])
})

test('lost responses after create, attach and update reconcile without replaying writes', async () => {
  const db = new MemoryStore()
  const session = await fixture(db)
  const createRow = db.create.bind(db)
  const attach = db.attach.bind(db)
  const update = db.update.bind(db)
  const calls: string[] = []
  db.create = async (...args) => {
    calls.push('create')
    await createRow(...args)
    throw new SpError('lost create', 0, true)
  }
  db.attach = async (...args) => {
    calls.push('attach')
    assert.match(args[2], /^[a-f0-9-]{36}\.pdf$/)
    await attach(...args)
    // In SharePoint adding an attachment can also update the item's version.
    await update(lists.Attachments, await db.get(lists.Attachments, args[1]), {})
    throw new SpError('lost upload', 0, true)
  }
  db.update = async (...args) => {
    calls.push('update')
    await update(...args)
    throw new SpError('lost update', 0, true)
  }
  const uploaded = await uploadAttachment(session, '1', file, signal, ignore)
  assert.deepEqual(calls, ['create', 'attach', 'update'])
  assert.deepEqual((await listAttachments(session, '1', 1, signal)).data, [uploaded])
})

test('an interrupted upload stays private and resuming with the same file verifies the stored hash', async () => {
  const db = new MemoryStore()
  const session = await fixture(db)
  const update = db.update.bind(db)
  db.update = async () => { throw new SpError('offline', 503) }
  await assert.rejects(uploadAttachment(session, '1', file, signal, ignore), { status: 503 })
  const [row] = await db.rows(lists.Attachments)
  assert.equal(decode(row.NumData).state, 'pending')
  assert.deepEqual((await listAttachments(session, '1', 1, signal)).data, [])
  await assert.rejects(downloadAttachment(session, '1', row.NumKey, signal), { status: 404 })
  db.update = update
  db.attach = async () => assert.fail('file sent twice')
  const recovered = await uploadAttachment(session, '1', file, signal, ignore)
  assert.equal(recovered.id, row.NumKey)
  assert.equal((await db.rows(lists.Attachments)).length, 1)
})

test('a missing binary cannot become a ready row after an uncertain POST', async () => {
  const session = await fixture()
  session.db.attach = async () => { throw new SpError('lost upload', 0, true) }
  await assert.rejects(uploadAttachment(session, '1', file, signal, ignore), { uncertain: true })
  assert.deepEqual((await listAttachments(session, '1', 1, signal)).data, [])
})
