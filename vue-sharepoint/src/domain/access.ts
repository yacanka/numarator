import type { CurrentUser, SharePointClient, SiteUser } from '../sharepoint/client.ts'
import { SpError, type Row, type Store } from '../sharepoint/store.ts'
import type { User, UserProfileUpdate } from '../types/index.ts'
import { byKey, create, decode, encode, fail, groups, lists, page, type Session } from './schema.ts'

const grants: Record<string, string> = {
  'dashboard.view': 'Paneli görüntüle',
  'documents.view': 'Belgeleri görüntüle',
  'numbers.generate': 'Numara üret',
  'numbers.status': 'Durum değiştir',
  'numbers.cancel': 'Numara iptal et',
  'documents.export': 'Excel indir',
  'files.view': 'Ekleri listele',
  'files.download': 'Ekleri indir',
  'files.upload': 'Ek yükle',
  'formats.view': 'Formatları görüntüle',
  'formats.create': 'Format oluştur ve kopyala',
  'formats.edit': 'Format düzenle',
  'formats.delete': 'Format sil',
  'formats.activate': 'Format durumunu değiştir',
  'categories.view': 'Kategorileri görüntüle',
  'categories.manage': 'Kategorileri yönet',
}

const requires: Record<string, string[]> = {
  'numbers.generate': ['formats.view'],
  'numbers.status': ['documents.view'],
  'numbers.cancel': ['documents.view'],
  'documents.export': ['documents.view'],
  'files.view': ['documents.view'],
  'files.download': ['documents.view', 'files.view'],
  'files.upload': ['documents.view', 'files.view'],
  'formats.create': ['formats.view', 'categories.view'],
  'formats.edit': ['formats.view', 'categories.view'],
  'formats.delete': ['formats.view'],
  'formats.activate': ['formats.view'],
  'categories.manage': ['categories.view'],
}

export type RoleValues = { name: string; permissions: string[] }
type Role = RoleValues & { code: string; is_default: boolean }
export type AccessRole = Role & { user_count: number }
export type RoleCatalog = { roles: AccessRole[]; grants: typeof grants; requires: typeof requires; version: string }
export type Account = {
  id: number
  username: string
  display_name: string
  role: string
  is_active: boolean
  pending: boolean
  version: string
}
type Assignment = Omit<Account, 'version'> & { memberships: string[] }
type Directory = Pick<SharePointClient, 'ensureUser' | 'changeGroup'>
const admin: Role = { code: 'admin', name: 'Yönetici', permissions: Object.keys(grants), is_default: false }

/** Bootstrap only an empty catalog. Re-running setup never restores retired roles. */
export async function seedAccess(db: Store): Promise<void> {
  if (await byKey(db, 'Roles', 'catalog')) return
  const viewer = ['dashboard.view', 'documents.view', 'formats.view', 'categories.view']
  const operator = [...viewer, 'numbers.generate', 'numbers.status', 'numbers.cancel', 'documents.export',
    'files.view', 'files.download', 'files.upload']
  await create(db, 'Roles', 'catalog', [
    { code: 'viewer', name: 'İzleyici', is_default: true, permissions: viewer },
    { code: 'operator', name: 'Operatör', is_default: false, permissions: operator },
    { code: 'format_manager', name: 'Format yöneticisi', is_default: false, permissions: Object.keys(grants) },
  ])
}

function normalized(name: string) {
  return name.normalize('NFC').toLowerCase().replace(/\u0307/g, '').trim().replace(/\s+/g, ' ')
}

function validateCatalog(roles: Role[]) {
  if (!Array.isArray(roles) || roles.filter(r => r?.is_default === true).length !== 1) {
    fail('Varsayılan rol bulunamadı. Kurulumu denetleyin.')
  }
  const reserved = new Set(['admin', 'superuser', 'yönetici', 'süper yönetici', 'site sahibi'])
  const codes = new Set(['admin'])
  for (const role of roles) {
    if (typeof role?.code !== 'string' || !/^[a-z0-9_]{1,36}$/.test(role.code) || codes.has(role.code)
      || typeof role.is_default !== 'boolean') fail('Geçersiz rol kodu.')
    codes.add(role.code)
    if (typeof role.name !== 'string' || !role.name.trim() || role.name.length > 80) {
      fail('Rol adı 1–80 karakter olmalıdır.')
    }
    const key = normalized(role.name)
    if (reserved.has(key)) fail('Bu rol adı zaten kullanılıyor veya korumalı.')
    reserved.add(key)
    if (!Array.isArray(role.permissions)) fail('Geçersiz izin listesi.')
    for (const grant of role.permissions) {
      if (typeof grant !== 'string' || !Object.hasOwn(grants, grant)) fail('Geçersiz izin.')
      const missing = requires[grant]?.filter(code => !role.permissions.includes(code))
      if (missing?.length) fail(grants[grant] + ' için ' + missing.map(c => grants[c]).join(', ') + ' izni gereklidir.')
    }
  }
}

async function catalog(db: Store) {
  const row = await byKey(db, 'Roles', 'catalog') ?? fail('Rol listesi eksik. Kurulumu denetleyin.', 503)
  const roles = decode<Role[]>(row.NumData)
  validateCatalog(roles)
  return { row, roles }
}

function findRole(roles: Role[], code: string) {
  if (code === admin.code) return admin
  return roles.find(role => role.code === code) ?? fail('Rol bulunamadı. Listeyi yenileyin.', 409)
}

// SharePoint controls entire lists. The application checks individual actions
// within those lists against the selected role on every fresh session.
function memberships(role: Role, active: boolean) {
  if (!active) return []
  if (role.code === 'admin') return [groups.admin]
  const required = new Set([groups.reader])
  for (const grant of role.permissions) {
    if (grant.startsWith('numbers.')) required.add(groups.writer)
    if (grant === 'categories.manage' || (grant.startsWith('formats.') && grant !== 'formats.view')) {
      required.add(groups.designer)
    }
    if (grant === 'files.view') required.add(groups.downloader)
    if (grant === 'files.upload') required.add(groups.uploader)
  }
  return [...required].sort()
}

function sameGroups(a: string[], b: string[]) {
  return a.length === b.length && a.every((name, index) => name === b[index])
}

function assignment(row: Row): Assignment {
  const data = decode<Assignment>(row.NumData)
  if (!Number.isSafeInteger(data?.id) || data.id < 1 || String(data.id) !== row.NumKey
    || typeof data.username !== 'string' || !data.username || typeof data.role !== 'string'
    || typeof data.pending !== 'boolean' || typeof data.is_active !== 'boolean'
    || !Array.isArray(data.memberships)) fail('Kullanıcı kaydı doğrulanamadı.', 403)
  return data
}

async function profileRow(db: Store, id: number) {
  if (!Number.isSafeInteger(id) || id < 1) fail('Kullanıcı kimliği doğrulanamadı.', 403)
  // AuthorId is set by SharePoint and cannot be chosen in the editable payload.
  const rows = await db.rows(lists.Profiles, { filter: 'AuthorId eq ' + id, orderBy: 'Id desc', top: 1 })
  if (rows.length && rows[0].AuthorId !== id) fail('Profil sahibi doğrulanamadı.', 403)
  return rows[0] as Row | undefined
}

function profileFields(profile: UserProfileUpdate): UserProfileUpdate {
  const { first_name, last_name, email } = profile
  if ([first_name, last_name].some(name => typeof name !== 'string' || name.length > 150)) {
    fail('Ad ve soyad en fazla 150 karakter olmalıdır.')
  }
  if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    fail('Geçerli bir e-posta adresi girin.')
  }
  return { first_name: first_name.trim(), last_name: last_name.trim(), email: email.trim().toLowerCase() }
}

export async function updateProfile({ db, user }: Session, profile: UserProfileUpdate): Promise<User> {
  const fields = profileFields(profile)
  const existing = await profileRow(db, user.id)
  const saved = existing
    ? await db.update(lists.Profiles, existing, { NumData: encode(fields) })
    : await create(db, 'Profiles', crypto.randomUUID(), fields)
  if (saved.AuthorId !== user.id) fail('Profil sahibi doğrulanamadı.', 403)
  return { ...user, ...profileFields(decode(saved.NumData)) }
}

async function assignedRole(db: Store, identity: CurrentUser): Promise<Role> {
  if (identity.isOwner === true) return admin
  const denied = 'Etkin bir kullanıcı ataması ve eşleşen SharePoint grupları gerekli.'
  const row = await byKey(db, 'Users', String(identity.Id)) ?? fail(denied, 403)
  const data = assignment(row)
  if (data.id !== identity.Id || data.username !== identity.LoginName || !data.is_active || data.pending) {
    fail(denied, 403)
  }
  const role = findRole((await catalog(db)).roles, data.role)
  const expected = memberships(role, true)
  const actual = Object.values(groups).filter(name => identity.Groups.includes(name)).sort()
  if (!sameGroups(data.memberships, expected) || !sameGroups(actual, expected)) {
    fail(denied, 403)
  }
  return role
}

/** Only the authenticated SharePoint identity supplies login, membership and site ownership. */
export async function resolveUser(db: Store, identity: CurrentUser): Promise<User> {
  if (!Number.isSafeInteger(identity.Id) || identity.Id < 1 || !identity.LoginName?.trim()
    || !Array.isArray(identity.Groups)) fail('SharePoint oturumu doğrulanamadı.', 403)
  const role = await assignedRole(db, identity)
  const row = await profileRow(db, identity.Id)
  const [first, ...last] = (identity.Title || identity.LoginName).trim().split(/\s+/)
  const fields = row ? profileFields(decode(row.NumData))
    : { first_name: first, last_name: last.join(' '), email: identity.Email ?? '' }
  return {
    ...fields, id: identity.Id, username: identity.LoginName, role: role.code,
    role_name: identity.isOwner === true ? 'Site sahibi' : role.name, permissions: [...role.permissions],
    is_staff: role.code === 'admin', is_superuser: identity.isOwner === true,
  }
}

function requireAdmin(session: Session) {
  if (!session.user.is_staff) fail('Yönetici yetkisi gerekli.', 403)
}

function directory(session: Session): Directory {
  requireAdmin(session)
  if (!session.user.is_superuser) fail('Grup yönetimi için site sahibi yetkisi gerekli.', 403)
  const db = session.db as Store & Partial<Directory>
  if (typeof db.ensureUser !== 'function' || typeof db.changeGroup !== 'function') {
    fail('SharePoint grup işlemleri kullanılamıyor.', 503)
  }
  return db as Store & Directory
}

export async function roleCatalog(session: Session): Promise<RoleCatalog> {
  requireAdmin(session)
  const { roles, row } = await catalog(session.db)
  const counts = new Map<string, number>()
  for (const user of await session.db.rows(lists.Users)) {
    const { role } = assignment(user)
    counts.set(role, (counts.get(role) ?? 0) + 1)
  }
  return {
    roles: roles.map(role => ({ ...role, user_count: counts.get(role.code) ?? 0 })),
    grants: { ...grants }, requires: structuredClone(requires), version: row.etag,
  }
}

export async function accounts(session: Session, current: number, query: string) {
  requireAdmin(session)
  const { roles } = await catalog(session.db)
  const search = normalized(query)
  const rows = await session.db.rows(lists.Users)
  const result = rows.map((row): Account => {
    const { memberships: applied, ...user } = assignment(row)
    const role = roles.find(r => r.code === user.role) ?? (user.role === 'admin' ? admin : undefined)
    const pending = user.pending || !role || !sameGroups(applied, memberships(role, user.is_active))
    return { ...user, pending, version: row.etag }
  }).filter(user => normalized(user.username + ' ' + user.display_name).includes(search))
  result.sort((a, b) => a.username.localeCompare(b.username, 'tr'))
  return page(result, { page: current })
}

function checkVersion(row: Row, version: string) {
  if (row.etag !== version) fail('Kayıt değişti. Listeyi yenileyin.', 409)
}

// SharePoint updates group memberships separately. Disable the assignment
// until all changes are verified. Re-applying the same assignment reconciles
// partial changes and is safe because changeGroup verifies membership first.
async function applyAssignment(
  session: Session, target: SiteUser, role: Role, active: boolean, version: string, existing?: Row,
) {
  const { db } = session
  const client = directory(session)
  if (!Number.isSafeInteger(target.Id) || target.Id < 1 || !target.LoginName?.trim()) {
    fail('SharePoint kullanıcı hesabı doğrulanamadı.')
  }
  if (target.Id === session.user.id) fail('Kendi erişiminizi değiştiremezsiniz.', 403)
  if (typeof active !== 'boolean') fail('Geçersiz hesap durumu.')
  const desired = memberships(role, active)
  const record: Assignment = {
    id: target.Id, username: target.LoginName, display_name: target.Title,
    is_active: active, role: role.code, memberships: desired, pending: true,
  }
  const staged = existing
    ? await db.update(lists.Users, existing, { NumData: encode(record) })
    : await create(db, 'Users', String(target.Id), record)
  if (staged.NumData !== encode(record)) fail('Atama değişti. Listeyi yenileyin.', 409)
  try {
    checkVersion((await catalog(db)).row, version)
    // Revoke excess permissions before granting any new ones, administrator first.
    for (const group of Object.values(groups).reverse()) {
      if (!desired.includes(group)) await client.changeGroup(group, target.LoginName, false)
    }
    for (const group of desired) {
      checkVersion(await db.get(lists.Users, staged.Id), staged.etag)
      await client.changeGroup(group, target.LoginName, true)
    }
    checkVersion((await catalog(db)).row, version)
    const complete = encode({ ...record, pending: false })
    const saved = await db.update(lists.Users, staged, { NumData: complete })
    if (saved.NumData !== complete) fail('Atama değişti.', 409)
  } catch (error) {
    throw new SpError('Grup işlemi doğrulanamadı. Listeyi yenileyip bekleyen atamayı yeniden eşitleyin.',
      error instanceof SpError ? error.status : 503, true)
  }
}

export async function assignAccount(session: Session, login: string, code: string, version: string) {
  const client = directory(session)
  if (typeof login !== 'string' || !login.trim() || login.length > 255 || /[\x00-\x1f]/.test(login)) {
    fail('Geçerli bir SharePoint kullanıcı adı girin.')
  }
  const { row, roles } = await catalog(session.db)
  checkVersion(row, version)
  const role = findRole(roles, code)
  const target = await client.ensureUser(login.trim())
  if (await byKey(session.db, 'Users', String(target.Id))) {
    fail('Hesap zaten kayıtlı. Kullanıcılar listesinden düzenleyin.', 409)
  }
  await applyAssignment(session, target, role, true, version)
}

async function reassign(session: Session, row: Row, role: Role, active: boolean, version: string) {
  const data = assignment(row)
  const target = await directory(session).ensureUser(data.username)
  if (target.Id !== data.id || target.LoginName !== data.username) fail('Hesap kimliği değişti.', 409)
  await applyAssignment(session, target, role, active, version, row)
}

export async function updateAccount(
  session: Session, account: Pick<Account, 'id' | 'role' | 'is_active' | 'version'>, version: string,
) {
  directory(session)
  const { row, roles } = await catalog(session.db)
  checkVersion(row, version)
  const existing = await byKey(session.db, 'Users', String(account.id)) ?? fail('Kullanıcı bulunamadı.', 404)
  checkVersion(existing, account.version)
  await reassign(session, existing, findRole(roles, account.role), account.is_active, version)
}

async function transfer(session: Session, code: string, target: Role, version: string) {
  try {
    for (const row of await session.db.rows(lists.Users)) {
      const data = assignment(row)
      if (data.role === code) await reassign(session, row, target, data.is_active, version)
    }
  } catch (error) {
    const message = code === target.code
      ? 'Rol kaydedildi. Kullanıcılar sekmesinde bekleyen grup atamalarını eşitleyin.'
      : 'Rol aktarımı tamamlanamadı. Aktarılan kullanıcıları ve bekleyen atamaları kontrol edin.'
    throw new SpError(message, error instanceof SpError ? error.status : 503, true)
  }
}

/** A single ETag protects role name uniqueness and the one default role. */
export async function saveRole(session: Session, values: RoleValues, version: string, code?: string) {
  directory(session)
  const { row, roles } = await catalog(session.db)
  checkVersion(row, version)
  const before = roles.find(role => role.code === code)
  if (code !== undefined && !before) fail('Bu rol düzenlenemez.')
  if (typeof values.name !== 'string' || !Array.isArray(values.permissions)) fail('Rol bilgilerini kontrol edin.')
  const next: Role = {
    name: values.name.trim(), permissions: [...new Set(values.permissions)].sort(),
    code: before?.code ?? crypto.randomUUID().replaceAll('-', ''), is_default: before?.is_default ?? false,
  }
  const updated = before ? roles.map(role => role === before ? next : role) : [...roles, next]
  validateCatalog(updated)
  const saved = await session.db.update(lists.Roles, row, { NumData: encode(updated) })
  if (saved.NumData !== encode(updated)) fail('Rol listesi değişti. Listeyi yenileyin.', 409)
  // A mismatch between the role and the last applied groups denies access
  // until reconciliation finishes, including after an interrupted update.
  if (before && !sameGroups(memberships(before, true), memberships(next, true))) {
    await transfer(session, before.code, next, saved.etag)
  }
}

export async function removeRole(session: Session, code: string, replacement: string | undefined, version: string) {
  directory(session)
  const { row, roles } = await catalog(session.db)
  checkVersion(row, version)
  const removed = roles.find(role => role.code === code) ?? fail('Bu rol kaldırılamaz.')
  const remaining = roles.filter(role => role !== removed)
  const target = remaining.find(role => role.code === replacement)
  if (replacement && !target) fail('Geçerli bir hedef rol seçin.')
  if (removed.is_default && !target) fail('Yeni varsayılan rolü seçin.')
  if (target) {
    await transfer(session, code, target, version)
    if (removed.is_default) target.is_default = true
  }
  const assigned = await session.db.rows(lists.Users)
  if (assigned.some(user => assignment(user).role === code)) fail('Rolün kullanıcıları için hedef rol seçin.')
  validateCatalog(remaining)
  await session.db.update(lists.Roles, row, { NumData: encode(remaining) })
}
