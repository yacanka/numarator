import { SpError, type Row } from '../sharepoint/store.ts'
import { feedbackKinds, replyMessages, type FeedbackKind, type FeedbackItem, type FeedbackPage,
  type FeedbackReply, type PendingReply, type ReplyCode } from '../types/feedback.ts'
import { fail, lists, type Session } from './schema.ts'

const pageSize = 20
const metadata = ['AuthorId', 'EditorId', 'NumStatus']
const missing = () => fail('Geri bildirim bulunamadı.', 404)
const conflict = () => fail('Geri bildirim değişti. Listeyi yenileyin.', 409)

function checkAccess({ user }: Session, owner: boolean) {
  if (!Number.isSafeInteger(user.id) || user.id < 1 || (owner ? !user.is_superuser : user.is_staff || user.is_superuser))
    fail('Bu işlem için yetkiniz yok.', 403)
}

function validSubmission(kind: FeedbackKind, message: string) {
  return typeof kind === 'string' && Object.prototype.hasOwnProperty.call(feedbackKinds, kind)
    && typeof message === 'string' && !!message.trim() && [...message.trim()].length <= 2000
}

function validCode(code: ReplyCode) {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(replyMessages, code)
}

// Never log JSON parse errors: their messages can include fragments of the submission.
function parse(text: unknown) {
  if (typeof text !== 'string') return
  try { return JSON.parse(text) } catch { return }
}

// New rows may contain arbitrary user-supplied fields. Only site owners have
// edit permission. Trust status and replies only after a different editor saved
// the row. Use server-assigned Id/AuthorId, never a submitter's NumKey or Title.
function managed(row: Row) {
  return Number.isSafeInteger(row.EditorId) && row.EditorId > 0 && row.EditorId !== row.AuthorId
}
function deleted(row: Row) {
  return row.NumStatus === 'deleted' && (managed(row) || row.NumData === null)
}
function read(row: Row) {
  return managed(row) && row.NumStatus === 'read'
}
function replies(row: Row): FeedbackReply[] {
  if (!read(row)) return []
  const values = parse(row.NumReplies)
  if (!Array.isArray(values) || values.some(r => typeof r?.id !== 'string' || !validCode(r.code) ||
      typeof r.created_at !== 'string' || !Number.isFinite(Date.parse(r.created_at))))
    return fail('Yanıtlar doğrulanamadı.', 409)
  return values.map(({ id, code, created_at }) => ({ id, code, created_at }))
}

function item(row: Row, username: string): FeedbackItem {
  const data = parse(row.NumData)
  const valid = validSubmission(data?.kind, data?.message)
  return {
    id: String(row.Id), revision: row.etag, created_at: row.Created, username,
    kind: valid ? data.kind : 'request', message: valid ? data.message.trim() : 'Geçersiz geri bildirim.',
    read: read(row), replies: replies(row),
  }
}

async function details({ db }: Session, selected: Row[]) {
  if (!selected.length) return []
  if (!db.lookupMany) return Promise.all(selected.map(row => db.get(lists.Feedback, row.Id)))
  const records = await db.lookupMany(lists.Feedback, 'Id', selected.map(row => String(row.Id)))
  return selected.map(row => {
    const result = records.get(String(row.Id))
    if (!result || result.AuthorId !== row.AuthorId || result.etag !== row.etag) return conflict()
    return result
  })
}

async function rows(s: Session, select: string[]) {
  const { db, user } = s
  const filter = user.is_superuser ? undefined : 'AuthorId eq ' + user.id
  const records = await db.rows(lists.Feedback, { filter, select: [...metadata, ...select], orderBy: 'Id desc' })
  const visible = records.filter(row => Number.isSafeInteger(row.AuthorId) && row.AuthorId > 0 &&
    (user.is_superuser || row.AuthorId === user.id) && !deleted(row))
  // A sender may have become an owner. For self-removal verify the message
  // really was cleared before hiding it, even when reading only metadata.
  const ambiguous = visible.filter(row => row.NumStatus === 'deleted')
  if (!ambiguous.length) return visible
  const erased = new Set((await details(s, ambiguous)).filter(deleted).map(row => row.Id))
  return visible.filter(row => !erased.has(row.Id))
}

export async function list(s: Session, page: number): Promise<FeedbackPage> {
  checkAccess(s, s.user.is_superuser)
  if (!Number.isSafeInteger(page) || page < 1) return fail('Sayfa numarası geçersiz.')
  const visible = await rows(s, [])
  const selected = visible.slice((page - 1) * pageSize, page * pageSize)
  const authors = [...new Set(selected.map(row => String(row.AuthorId)))]
  const current = await details(s, selected)
  const users = s.user.is_superuser && authors.length
    ? await s.db.lookupMany?.(lists.Users, 'NumKey', authors) : undefined
  const results = current.map(row => {
    const username = s.user.is_superuser
      ? users?.get(String(row.AuthorId))?.NumLogin || 'Kullanıcı #' + row.AuthorId : s.user.username
    return item(row, username)
  })
  return { count: visible.length, results }
}

export async function create(s: Session, kind: FeedbackKind, message: string) {
  checkAccess(s, false)
  if (!validSubmission(kind, message)) return fail('Tür seçin ve 1–2000 karakterlik bir mesaj yazın.')
  const key = crypto.randomUUID()
  const saved = await s.db.create(lists.Feedback, {
    Title: key, NumKey: key, NumData: JSON.stringify({ kind, message: message.trim() }),
  })
  if (saved.AuthorId !== s.user.id) return fail('Gönderim doğrulanamadı.', 403)
}

export async function unreadCount(s: Session) {
  checkAccess(s, true)
  return (await rows(s, [])).filter(row => !read(row)).length
}

async function current(s: Session, id: string) {
  const number = Number(id)
  if (!Number.isSafeInteger(number) || number < 1 || String(number) !== id) return missing()
  const row = await s.db.get(lists.Feedback, number)
  if (deleted(row) || (!s.user.is_superuser && row.AuthorId !== s.user.id)) return missing()
  return row
}

async function change(s: Session, selected: FeedbackItem, action: 'read' | 'reply' | 'delete', code?: ReplyCode) {
  checkAccess(s, true)
  const row = await current(s, selected.id)
  if (row.etag !== selected.revision) return conflict()
  if (row.AuthorId === s.user.id && action !== 'delete') return fail('Kendi gönderinizi yanıtlayamazsınız.', 403)
  if (action === 'read' && read(row)) return
  const remove = action === 'delete'
  const history = remove ? [] : replies(row)
  if (action === 'reply') {
    if (!code || !validCode(code)) return fail('Geçerli bir hazır yanıt seçin.')
    history.push({ id: crypto.randomUUID(), code, created_at: s.db.now().toISOString() })
  }
  const NumReplies = remove ? null : JSON.stringify(history)
  if (NumReplies && NumReplies.length > 63000) return fail('Yanıt kayıt sınırına ulaşıldı.')
  // Replace all management fields together, including any forged by the
  // submitter. Removal clears the message and every pending reply in one MERGE.
  const NumStatus = remove ? 'deleted' : 'read'
  const key = crypto.randomUUID()
  try {
    const saved = await s.db.update(lists.Feedback, row, {
      NumStatus, NumReplies, ...(remove ? { NumData: null, Title: key, NumKey: key } : {}),
    })
    if (saved.EditorId !== s.user.id || saved.NumStatus !== NumStatus || saved.NumReplies !== NumReplies ||
        (remove && saved.NumData)) return conflict()
  } catch (error) {
    if (error instanceof SpError && error.status === 412 && !error.uncertain) return conflict()
    throw error
  }
}

export const markRead = (s: Session, selected: FeedbackItem) => change(s, selected, 'read')
export const reply = (s: Session, selected: FeedbackItem, code: ReplyCode) => change(s, selected, 'reply', code)
export const remove = (s: Session, selected: FeedbackItem) => change(s, selected, 'delete')

// Receipt rows contain only random reply identifiers. Concurrent inserts are
// harmless because they represent the same acknowledgement in the set.
async function receipts({ db, user }: Session) {
  const data = await db.rows(lists.FeedbackReads, { filter: 'AuthorId eq ' + user.id, select: ['AuthorId', 'NumKey'] })
  return new Set(data.filter(row => row.AuthorId === user.id).map(row => row.NumKey))
}

export async function pending(s: Session): Promise<PendingReply[]> {
  checkAccess(s, false)
  const items = await rows(s, ['NumReplies'])
  const messages = items.flatMap(row => replies(row).map(r => ({ ...r, feedback_id: String(row.Id) })))
  if (!messages.length) return []
  const seen = await receipts(s)
  return messages.filter(r => !seen.has(r.id)).sort((a, b) => a.created_at.localeCompare(b.created_at))
}

export async function acknowledge(s: Session, selected: PendingReply) {
  checkAccess(s, false)
  const row = await current(s, selected.feedback_id)
  const reply = replies(row).find(r => r.id === selected.id)
  if (!reply) return missing()
  if ((await receipts(s)).has(reply.id)) return
  const saved = await s.db.create(lists.FeedbackReads, { Title: reply.id, NumKey: reply.id })
  if (saved.AuthorId !== s.user.id || saved.NumKey !== reply.id) return fail('Yanıt onayı doğrulanamadı.', 403)
}
