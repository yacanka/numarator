import { dateValues, istanbulNoon } from '../engine/calendar.ts'
import type { Row, Store } from '../sharepoint/store.ts'
import type { HistoricalInput, HistoricalResult, HistoricalRow } from '../types/history.ts'
import type { DocumentFormat, GeneratedDocument } from '../types/index.ts'
import { addDocuments, counts } from './counters.ts'
import { numbered } from './documents.ts'
import { change, consistent, gate, transact, visible, type Change, type Plan } from './publication.ts'
import { relations } from './relations.ts'
import { byKey, encode, fail, hash, lists, type Session } from './schema.ts'
import { requireStatus } from './statuses.ts'

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
type Errors = HistoricalResult['errors']

function request(s: Session, input: HistoricalInput): HistoricalInput {
  if (!s.user.is_staff) fail('Geçmiş belgeleri yalnızca yönetici ekleyebilir.', 403)
  if (typeof input?.format_id !== 'string' || !uuid.test(input.format_id)) fail('Geçerli bir format seçin.')
  if (!Array.isArray(input.rows) || input.rows.length < 1 || input.rows.length > 100)
    fail('1–100 belge girin.')
  // Snapshot input before any asynchronous work, including waiting for a concurrent publication.
  return { format_id: input.format_id, rows: Array.from(input.rows, row => ({
    number: typeof row?.number === 'string' ? row.number : '',
    date: typeof row?.date === 'string' ? row.date : '',
  })) }
}

async function format(db: Store, snap: Row, id: string) {
  const row = await byKey(db, 'Formats', id)
  const value = visible<DocumentFormat & { deleted?: boolean }>(row, snap)
  if (!row || !value || value.deleted || value.id !== id) return fail('Format bulunamadı.', 404)
  return { row, value }
}

function validDay(day: string, today: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= '1900-01-01' && day <= today &&
    Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day
}

async function occupied(db: Store, digests: string[]) {
  if (db.lookupMany) return db.lookupMany(lists.Documents, 'NumNumber', digests)
  const found = new Set<string>()
  for (const digest of digests) if (await numbered(db, digest)) found.add(digest)
  return found
}

async function validate(db: Store, rows: HistoricalRow[], now: Date) {
  const { YYYY, MM, DD } = dateValues(now)
  const today = [YYYY, MM, DD].join('-')
  const counts = new Map<string, number>()
  const candidates = await Promise.all(rows.map(async row => {
    const number = row.number.trim()
    const valid = number && [...number].length <= 200 && !/[\p{Cc}\p{Cs}\uFFFE\uFFFF]/u.test(row.number)
    const digest = valid ? await hash(number) : ''
    if (digest) counts.set(digest, (counts.get(digest) ?? 0) + 1)
    return { number, date: row.date, digest }
  }))
  const registered = await occupied(db, [...counts.keys()])
  const errors: Errors = []
  candidates.forEach(({ digest, date }, index) => {
    const messages = []
    if (!digest) messages.push('Numara 1–200 karakter olmalı ve denetim karakteri içermemeli.')
    if ((counts.get(digest) ?? 0) > 1) messages.push('Numara bu listede tekrarlanıyor.')
    if (registered.has(digest)) messages.push('Numara zaten kayıtlı.')
    if (!validDay(date, today)) messages.push('1900-01-01 ile bugün arasında geçerli bir tarih girin.')
    if (messages.length) errors.push({ row: index + 1, message: messages.join(' ') })
  })
  return { candidates, errors }
}

export async function preview(s: Session, input: HistoricalInput): Promise<HistoricalResult> {
  const draft = request(s, input)
  return consistent(s.db, async snap => {
    await format(s.db, snap, draft.format_id)
    const { errors } = await validate(s.db, draft.rows, s.db.now())
    return { errors, created: 0 }
  })
}

class InvalidRows extends Error {
  errors: Errors
  constructor(errors: Errors) {
    super('Aktarım satırlarını kontrol edin.')
    this.errors = errors
  }
}

async function plan(s: Session, draft: HistoricalInput, now: Date): Promise<Plan> {
  const { db, user } = s
  const snap = await gate(db)
  const { row, value: f } = await format(db, snap, draft.format_id)
  const { candidates, errors } = await validate(db, draft.rows, now)
  // A planning failure releases the gate without creating a receipt or consuming a number.
  if (errors.length) throw new InvalidRows(errors)
  const [stats] = await Promise.all([
    counts(db, snap), requireStatus(db, snap, 'active'), relations(db).verify('Formats', row),
  ])
  const documents = candidates.map(({ number, date, digest }) => {
    const doc: GeneratedDocument = {
      id: '', document_number: number, format: f.id, format_name: f.name, format_code: f.code, status: 'active',
      generated_at: istanbulNoon(date).toISOString(), generated_by: null, generated_by_username: '', sequence_value: null,
      is_historical: true, imported_at: now.toISOString(), imported_by: user.id, imported_by_username: user.username,
      context_data: {}, metadata: {}, external_reference: '', used_at: null, cancelled_at: null, cancellation_reason: '',
    }
    return change('Documents', crypto.randomUUID(), doc, undefined,
      { NumFormat: f.id, NumDate: doc.generated_at, NumNumber: digest })
  })
  addDocuments(stats.value, f.id, documents.length)
  const keys = documents.map(doc => doc.key)
  const summary = stats.save()
  const result = { changes: [summary, ...documents], keys }
  if (encode(result).length <= 63000) return result
  // Uncompressible Unicode numbers can exceed one SharePoint Note. Use
  // the existing durable page chain under the same publication lock.
  async function* pages(): AsyncIterable<Change> { yield* documents }
  return { changes: [summary], keys, transfer: pages() }
}

export async function save(s: Session, input: HistoricalInput, requestId: string): Promise<HistoricalResult> {
  const draft = request(s, input)
  if (typeof requestId !== 'string' || !uuid.test(requestId)) fail('Geçerli bir işlem anahtarı girin.')
  try {
    const keys = await transact(s, 'history', draft, now => plan(s, draft, now), requestId.toLowerCase())
    return { errors: [], created: keys.length }
  } catch (error) {
    if (error instanceof InvalidRows) return { errors: error.errors, created: 0 }
    throw error
  }
}
