import { dateValues } from '../engine/calendar.ts'
import { odataString, SpError, type Row } from '../sharepoint/store.ts'
import type { Announcement, AnnouncementInput, AnnouncementSlide, Receipt } from '../types/announcements.ts'
import { roleCatalog } from './access.ts'
import { byKey, create, decode, encode, fail, lists, type Session } from './schema.ts'

function requireAdmin({ user }: Session) {
  if (!user.is_staff) fail('Yönetici yetkisi gerekli.', 403)
}

function instant(value: string | null) {
  if (value === null) return null
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(value)
      || !Number.isFinite(Date.parse(value)) || new Date(value.slice(0, 10)).toISOString().slice(0, 10) !== value.slice(0, 10)) {
    return fail('Geçerli bir duyuru tarihi girin.')
  }
  return new Date(value).toISOString()
}

function validated(input: AnnouncementInput): AnnouncementInput {
  const { kind, active, frequency, audience } = input
  if (typeof input.title !== 'string' || !input.title.trim() || [...input.title.trim()].length > 160 ||
      typeof input.description !== 'string' || !input.description.trim() || [...input.description.trim()].length > 4000) {
    fail('Duyuru başlığı 1–160, açıklaması 1–4000 karakter olmalıdır.')
  }
  if (typeof active !== 'boolean' || !['info','success','warning','error'].includes(kind)
      || !['once','daily','always'].includes(frequency) || !['all','roles','users'].includes(audience)) {
    fail('Duyuru türü, hedef kitlesi veya gösterim sıklığı geçersiz.')
  }
  if (!Array.isArray(input.roles) || !Array.isArray(input.users)) fail('Duyuru hedeflerini kontrol edin.')
  const roles = audience === 'roles' ? [...new Set(input.roles)] : []
  const users = audience === 'users' ? [...new Set(input.users)] : []
  if (audience === 'roles' && (!roles.length || roles.some(r => typeof r !== 'string' || !/^[a-z0-9_]{1,36}$/.test(r)))) {
    fail('Geçerli bir rol seçin.')
  }
  if (audience === 'users' && (!users.length || users.some(id => !Number.isSafeInteger(id) || id < 1))) {
    fail('Geçerli bir kullanıcı seçin.')
  }
  const starts_at = instant(input.starts_at)
  const ends_at = instant(input.ends_at)
  if (starts_at && ends_at && starts_at >= ends_at) fail('Bitiş tarihi başlangıç tarihinden sonra olmalıdır.')
  return { title: input.title.trim(), description: input.description.trim(), active, kind, frequency,
    audience, roles, users, starts_at, ends_at }
}

// A retired role or account must not prevent an administrator from deactivating an old notice.
async function checkTargets(s: Session, value: AnnouncementInput) {
  if (!value.active) return
  if (value.roles.length) {
    const known = new Set((await roleCatalog(s)).roles.map(r => r.code))
    known.add('admin')
    if (value.roles.some(code => !known.has(code))) fail('Seçilen rol bulunamadı.')
  }
  if (value.users.length) {
    const known = new Set((await s.db.rows(lists.Users, { select: ['NumKey'] })).map(row => row.NumKey))
    known.add(String(s.user.id))
    if (value.users.some(id => !known.has(String(id)))) fail('Seçilen kullanıcı bulunamadı.')
  }
}

function announcement(row: Row): Announcement {
  return { ...validated(decode(row.NumData)), id: row.NumKey, revision: row.etag }
}

export async function listAnnouncements(s: Session) {
  requireAdmin(s)
  return (await s.db.rows(lists.Announcements, { orderBy: 'Id desc' })).map(announcement)
}

async function save(s: Session, input: AnnouncementInput, current?: Row) {
  const value = validated(input)
  await checkTargets(s, value)
  const NumData = encode(value)
  if (NumData.length > 63000) return fail('Duyuru kayıt sınırını aşıyor.')
  const columns = { Title: value.title, NumStatus: value.active ? 'active' : 'inactive' }
  const saved = current
    ? await s.db.update(lists.Announcements, current, { ...columns, NumData })
    : await create(s.db, 'Announcements', crypto.randomUUID(), value, columns)
  if (saved.NumData !== NumData || saved.NumStatus !== columns.NumStatus) {
    return fail('Duyuru değişti. Listeyi yenileyin.', 409)
  }
  return announcement(saved)
}

export async function createAnnouncement(s: Session, input: AnnouncementInput) {
  requireAdmin(s)
  return save(s, input)
}

export async function updateAnnouncement(s: Session, id: string, input: AnnouncementInput & { revision: string }) {
  requireAdmin(s)
  const row = await byKey(s.db, 'Announcements', id) ?? fail('Duyuru bulunamadı.', 404)
  if (row.etag !== input.revision) return fail('Duyuru değişti. Listeyi yenileyin.', 409)
  return save(s, input, row)
}

// Delivery is filtered by the application. The shared list is readable by
// site readers, so neither credentials nor private messages belong here.
async function deliveries({ db, user }: Session) {
  if (!Number.isSafeInteger(user.id) || user.id < 1) return fail('Oturum doğrulanamadı.', 403)
  const rows = await db.rows(lists.Announcements, { filter: "NumStatus eq 'active'", orderBy: 'Id desc' })
  const now = db.now()
  const { YYYYMMDD: day } = dateValues(now)
  const timestamp = now.toISOString()
  const active = rows.map(announcement).filter(item =>
    item.active && (!item.starts_at || item.starts_at <= timestamp) && (!item.ends_at || timestamp < item.ends_at))
  const items = active.filter(item =>
    item.audience === 'all' || item.roles.includes(user.role) || item.users.includes(user.id))
  return { active, items, day }
}

type Read = Receipt & { day: string }

// A single ETag-protected write acknowledges the whole carousel. Readers have
// no right to the production lock. Merge any concurrent first inserts by owner.
async function readState({ db, user }: Session, active: Announcement[], day: string) {
  const rows = await db.rows(lists.AnnouncementReads, {
    filter: 'NumRecipient eq ' + odataString(String(user.id)), orderBy: 'Id asc',
  })
  const own = rows.filter(row => row.AuthorId === user.id)
  const current = new Map(active.map(item => [item.id, item]))
  const reads = new Map<string, Read>()
  for (const row of own) {
    for (const read of decode<Read[]>(row.NumData)) {
      const item = current.get(read.id)
      if (item && item.revision === read.revision && (item.frequency === 'once' || read.day === day)) {
        reads.set(read.id, read)
      }
    }
  }
  return { row: own[0], reads }
}

export async function pendingAnnouncements(s: Session): Promise<AnnouncementSlide[]> {
  const { active, items, day } = await deliveries(s)
  const state = items.some(item => item.frequency !== 'always') ? await readState(s, active, day) : null
  return items.filter(item => item.frequency === 'always' || !state?.reads.has(item.id))
    .map(({ id, revision, title, description, kind }) => ({ id, revision, title, description, kind }))
}

export async function acknowledgeAnnouncements(s: Session, receipts: Receipt[]) {
  if (!Array.isArray(receipts) || !receipts.length ||
      receipts.some(r => typeof r?.id !== 'string' || typeof r.revision !== 'string')) fail('Duyuru seçimi geçersiz.')
  const selected = new Set(receipts.map(r => r.id))
  if (selected.size !== receipts.length) fail('Aynı duyuru birden fazla kez gönderilemez.')
  for (let attempt = 0; attempt < 3; attempt++) {
    const { active, items, day } = await deliveries(s)
    const current = new Map(items.map(item => [item.id, item]))
    if (receipts.some(r => current.get(r.id)?.revision !== r.revision)) {
      return fail('Duyurular değişti. Sayfayı yenileyin.', 409)
    }
    const { row, reads } = await readState(s, active, day)
    const pending = items.filter(item => selected.has(item.id) && !reads.has(item.id))
    if (!pending.length) return
    const next = [...reads.values(), ...pending.map(({ id, revision }) => ({ id, revision, day }))]
    const NumData = encode(next)
    if (NumData.length > 63000) return fail('Duyuru onayları kayıt sınırını aşıyor.')
    try {
      const saved = row
        ? await s.db.update(lists.AnnouncementReads, row, { NumData })
        : await create(s.db, 'AnnouncementReads', crypto.randomUUID(), next, { NumRecipient: String(s.user.id) })
      if (saved.AuthorId !== s.user.id) return fail('Duyuru onayı doğrulanamadı.', 403)
      if (saved.NumData === NumData) return
    } catch (error) {
      if (!(error instanceof SpError) || error.status !== 412 || error.uncertain) throw error
    }
  }
  return fail('Duyuru onayları değişti. Sayfayı yenileyin.', 409)
}
