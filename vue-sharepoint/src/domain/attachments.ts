import { creatorName } from '../files/creator.ts'
import { attachmentExtension, validateAttachment } from '../files/attachments.ts'
import { odataString, SpError, type Row, type Store } from '../sharepoint/store.ts'
import type { GeneratedDocument } from '../types/index.ts'
import { consistent, visible } from './publication.ts'
import { assertColumns, attachmentColumns } from './relations.ts'
import { byKey, create, decode, encode, fail, lists, page, requireGrant, type Session } from './schema.ts'

export interface Attachment {
  id: string
  original_name: string
  size: number
  uploaded_by_username: string | null
  uploaded_at: string
}

type Metadata = Attachment & { state: 'pending' | 'ready'; actor: number; sha256: string }
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/

async function authorize({ db, user }: Session, id: string, grant: string, signal: AbortSignal) {
  signal.throwIfAborted()
  requireGrant(user, 'documents.view')
  requireGrant(user, grant)
  if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647) fail('Geçersiz belge kimliği.')
  const document = await consistent(db, async snapshot => {
    const row = await db.get(lists.Documents, Number(id))
    if (!visible<GeneratedDocument>(row,snapshot)) fail('Belge bulunamadı.', 404)
    return row
  })
  signal.throwIfAborted()
  return document
}

function storageName(data: Metadata) {
  // Original filenames are display metadata and must never become SharePoint paths.
  return data.id + '.' + attachmentExtension(data.original_name, data.size)
}

function readMetadata(row: Row, document: string, parent: Row): Metadata {
  if (row.NumDocument !== document) fail('Dosya bulunamadı.', 404)
  const data = decode<Metadata>(row.NumData)
  if (!uuid.test(row.NumKey) || data.id !== row.NumKey || !/^[\da-f]{64}$/.test(data.sha256)
    || !['pending', 'ready'].includes(data.state) || !Number.isInteger(data.actor)
    || typeof data.uploaded_by_username !== 'string' || !Number.isFinite(Date.parse(data.uploaded_at))) {
    fail('Ek bilgileri geçersiz.', 409)
  }
  attachmentExtension(data.original_name, data.size)
  assertColumns(row,attachmentColumns(parent,data))
  return data
}

function details({ id, original_name, size, uploaded_by_username, uploaded_at }: Metadata): Attachment {
  return { id, original_name, size, uploaded_by_username: creatorName(uploaded_by_username), uploaded_at }
}

function rowsFor(db: Store, document: string, signal: AbortSignal) {
  return db.rows(lists.Attachments, {
    filter: 'NumDocument eq ' + odataString(document), orderBy: 'Id desc', signal,
  })
}

export async function listAttachments(session: Session, document: string, current: number, signal: AbortSignal) {
  const parent = await authorize(session, document, 'files.view', signal)
  const rows = await rowsFor(session.db, document, signal)
  const ready = rows.map(row => readMetadata(row, document,parent)).filter(data => data.state === 'ready')
  return page(ready.map(details), { page: current })
}

async function digest(file: Blob) {
  const bytes = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function verifiedBytes(db: Store, row: Row, data: Metadata) {
  const blob = await db.download(lists.Attachments, row.Id, storageName(data))
  if (blob.size !== data.size || await digest(blob) !== data.sha256) {
    fail('Dosya boyutu veya içeriği kayıtla eşleşmiyor.', 409)
  }
  return blob
}

export async function downloadAttachment(session: Session, document: string, key: string, signal: AbortSignal) {
  const parent = await authorize(session, document, 'files.download', signal)
  if (!uuid.test(key)) fail('Dosya bulunamadı.', 404)
  const row = await byKey(session.db, 'Attachments', key)
  if (!row || row.NumKey !== key) fail('Dosya bulunamadı.', 404)
  const data = readMetadata(row, document,parent)
  if (data.state !== 'ready') fail('Dosya bulunamadı.', 404)
  signal.throwIfAborted()
  const blob = await verifiedBytes(session.db, row, data)
  signal.throwIfAborted()
  return blob.slice(0, blob.size, 'application/octet-stream')
}

// An unknown response to a POST is never a reason to repeat the mutation.
// Reconcile the UUID, document and exact payload on the server instead.
async function reconcile(db: Store, document: string, data: Metadata, write: () => Promise<Row>) {
  let row: Row | undefined
  try {
    row = await write()
  } catch (error) {
    if (!(error instanceof SpError && error.uncertain)) throw error
    row = await byKey(db, 'Attachments', data.id)
    if (!row) throw error
  }
  if (row.NumDocument !== document || row.NumKey !== data.id || row.NumData !== encode(data)) {
    fail('Ek kaydı doğrulanamadı. Listeyi yenileyin.', 409)
  }
  return row
}

async function publish(db: Store, document: string, row: Row, data: Metadata) {
  // Adding an attachment can change the list item's ETag.
  const current = await db.get(lists.Attachments, row.Id)
  if (current.NumDocument !== document || current.NumKey !== data.id || current.NumData !== encode(data)) {
    fail('Ek kaydı değişti. Listeyi yenileyin.', 409)
  }
  const ready: Metadata = { ...data, state: 'ready' }
  const parent = await db.get(lists.Documents,Number(document))
  assertColumns(current,attachmentColumns(parent,data))
  const saved = await reconcile(db, document, ready, () => db.update(lists.Attachments, current, { NumData: encode(ready),NumStatus:'ready' }))
  assertColumns(saved,attachmentColumns(parent,ready))
  return details(ready)
}

// If connectivity failed after a successful upload, another explicit upload
// of that same file by the same actor can finish the pending record.
async function resume(db: Store, document: string, expected: Metadata, signal: AbortSignal,parent:Row) {
  for (const row of await rowsFor(db, document, signal)) {
    const data = readMetadata(row, document,parent)
    if (data.state !== 'pending' || data.actor !== expected.actor || data.sha256 !== expected.sha256
      || data.original_name !== expected.original_name) continue
    try {
      await verifiedBytes(db, row, data)
    } catch (error) {
      if (error instanceof SpError && error.status === 404) continue
      throw error
    }
    signal.throwIfAborted()
    return publish(db, document, row, data)
  }
}

export async function uploadAttachment(session: Session, document: string, file: File,
  signal: AbortSignal, progress: (percentage: number) => void) {
  const parent = await authorize(session, document, 'files.upload', signal)
  await validateAttachment(file)
  const { db, user } = session
  const data: Metadata = {
    id: crypto.randomUUID(), state: 'pending', actor: user.id, sha256: await digest(file),
    original_name: file.name, size: file.size, uploaded_by_username: user.username,
    uploaded_at: db.now().toISOString(),
  }
  const recovered = await resume(db, document, data, signal,parent)
  if (recovered) {
    progress(100)
    return recovered
  }
  signal.throwIfAborted()
  const row = await reconcile(db, document, data, () =>
    create(db, 'Attachments', data.id, data, attachmentColumns(parent,data)))
  assertColumns(row,attachmentColumns(parent,data))
  try {
    await db.attach(lists.Attachments, row.Id, storageName(data), file, signal, percent => progress(Math.min(95, percent)))
  } catch (error) {
    if (!(error instanceof SpError && error.uncertain)) throw error
    // Verify server bytes even if the upload response was lost.
    try {
      await verifiedBytes(db, row, data)
    } catch (verification) {
      if (verification instanceof SpError && verification.status === 404) throw error
      throw verification
    }
  }
  const result = await publish(db, document, row, data)
  progress(100)
  return result
}
