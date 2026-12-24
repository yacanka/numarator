import { creatorName } from '../files/creator.ts'
import { isEveryone } from '../sharepoint/principals.ts'
import { everyoneApplies, groupAccess, syncGroupAccess, viewerPermissions, type GroupChange } from './groupAccess.ts'
import type { CurrentUser, SharePointClient, SiteUser } from '../sharepoint/client.ts'
import { SpError, type Row, type Store } from '../sharepoint/store.ts'
import type { User, UserProfileUpdate } from '../types/index.ts'
import { byKey, create, decode, encode, fail, groups, hash, lists, normalized, page, type Session } from './schema.ts'

const grants: Record<string, string> = {
  'dashboard.view': 'Paneli görüntüle',
  'documents.view': 'Belgeleri görüntüle',
  'numbers.generate': 'Numara üret ve revizyon atlat',
  'numbers.bulk_generate': 'Toplu numara üret',
  'numbers.status': 'Durum değiştir, belge adını ve notunu düzenle',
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
  'categories.view': 'Kategorileri ve belge durumlarını görüntüle',
  'categories.manage': 'Kategorileri ve belge durumlarını yönet',
}

const requires: Record<string, string[]> = {
  'numbers.generate': ['formats.view'],
  'numbers.bulk_generate': ['formats.view', 'numbers.generate'],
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
  duplicate?: boolean
  id: number
  username: string
  display_name: string
  role: string
  is_active: boolean
  pending: boolean
  version: string
}
type Assignment = Omit<Account, 'version' | 'duplicate'> & { memberships: string[] }
type Directory = Pick<SharePointClient, 'ensureUser' | 'changeGroup'>
const admin: Role = { code: 'admin', name: 'Yönetici', permissions: Object.keys(grants), is_default: false }

/** Bootstrap only an empty catalog. Re-running setup never restores retired roles. */
export async function seedAccess(db: Store): Promise<void> {
  if (await byKey(db, 'Roles', 'catalog')) return syncRoles(db)
  const viewer = [...viewerPermissions]
  const operator = [...viewer, 'numbers.generate', 'numbers.status', 'numbers.cancel', 'documents.export',
    'files.view', 'files.download', 'files.upload']
  await create(db, 'Roles', 'catalog', [
    { code: 'viewer', name: 'İzleyici', is_default: true, permissions: viewer },
    { code: 'operator', name: 'Operatör', is_default: false, permissions: operator },
    { code: 'format_manager', name: 'Format yöneticisi', is_default: false, permissions: Object.keys(grants) },
  ], { Title: 'Rol kataloğu' })
  await syncRoles(db)
}

/** Only run during the schema upgrade. Later edits may deliberately revoke this grant. */
export async function upgradeBulkGeneration(db: Store) {
  const { roles, row } = await catalog(db)
  const manager = roles.find(role => role.code === 'format_manager')
  if (!manager?.permissions.includes('numbers.generate') || manager.permissions.includes('numbers.bulk_generate')) return
  manager.permissions.push('numbers.bulk_generate')
  await commitCatalog(db, row, roles)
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

// UUIDv8 derived from the immutable code. A restored site may assign a
// different numeric lookup ID, but the logical key survives moves and renames.
async function roleKey(code: string) {
  const h = await hash(lists.Roles + '/' + code)
  const variant = (8 | (parseInt(h[16], 16) & 3)).toString(16)
  return [h.slice(0, 8), h.slice(8, 12), '8' + h.slice(13, 16), variant + h.slice(17, 20), h.slice(20, 32)].join('-')
}

function roleFields(role: Role, key: string, retired = false) {
  const { code, name, permissions, is_default } = role
  return {
    Title: retired ? name + ' (Kaldırıldı)' : name, NumCode: code, NumName: name,
    NumData: encode({ id: key, code, name, permissions, is_default: !retired && is_default, retired }),
  }
}

function userFields(data: Assignment, role: Row) {
  return {
    Title: (data.display_name?.trim() || data.username).slice(0, 255), NumLogin: data.username,
    NumRoleCode: data.role, NumRole: role.NumKey, RoleLookupId: role.Id,
  }
}

function matches(row: Row, fields: Record<string, unknown>) {
  return Object.entries(fields).every(([name, value]) => row[name] === value)
}

function invalidRoleLink(): never {
  fail('Rol kaydı, UUID veya grup bağlantısı doğrulanamadı. Kurulumu denetleyin.', 409)
}

function verifyRoleRow(row: Row | undefined, role: Role, key: string, retired = false) {
  if (!row || !Number.isSafeInteger(row.Id) || row.Id < 1 || row.NumKey !== key
    || !matches(row, roleFields(role, key, retired))) invalidRoleLink()
  return row
}

async function linkedRole(db: Store, role: Role) {
  const key = await roleKey(role.code)
  return verifyRoleRow(await byKey(db, 'Roles', key), role, key)
}

// The catalog ETag remains authoritative. Only the setup and role-edit paths
// may refresh its projections. Retired rows keep their original lookup IDs.
async function roleRows(db: Store, control: Row, roles: Role[], write: boolean) {
  const active = new Map([admin, ...roles].map(role => [role.code, role]))
  const rows = new Map<string, Row>()
  const all = await db.rows(lists.Roles)
  const current = all.find(row => row.NumKey === 'catalog')
  if (!current || current.Id !== control.Id) invalidRoleLink()
  checkVersion(current, control.etag)
  for (const row of all) {
    if (row.NumKey === 'catalog') continue
    const stored = decode<Role & { id: string; retired: boolean }>(row.NumData)
    if (!stored?.code || stored.code !== row.NumCode || stored.id !== row.NumKey
      || rows.has(stored.code)) invalidRoleLink()
    const key = await roleKey(stored.code)
    if (row.NumKey !== key) invalidRoleLink()
    const role = active.get(stored.code)
    if (!role) validateCatalog([{ ...stored, is_default: true }])
    const fields = roleFields(role ?? stored, key, !role)
    // A prior catalog commit might still have its previous projection. Only
    // replace values generated by the application, never a conflicting edit.
    const previous = roleFields(stored, key, stored.retired)
    for (const name of ['Title', 'NumName'] as const) {
      if (row[name] != null && row[name] !== fields[name] && row[name] !== previous[name]) invalidRoleLink()
    }
    const result = write && !matches(row, fields) ? await db.update(lists.Roles, row, fields) : row
    rows.set(stored.code, verifyRoleRow(result, role ?? stored, key, !role))
  }
  for (const role of active.values()) {
    if (rows.has(role.code)) continue
    if (!write) invalidRoleLink()
    const key = await roleKey(role.code)
    const row = await db.create(lists.Roles, { NumKey: key, ...roleFields(role, key) })
    rows.set(role.code, verifyRoleRow(row, role, key))
  }
  return rows
}

async function inspectRoles(db: Store, write: boolean) {
  const { row: control, roles } = await catalog(db)
  const rows = await roleRows(db, control, roles, write)
  for (const row of await db.rows(lists.Users)) {
    const data = assignment(row)
    if (!data) continue
    const role = findRole(roles, data.role)
    const fields = userFields(data, rows.get(role.code)!)
    if (matches(row, fields)) continue
    if (!write) invalidRoleLink()
    // Backfill empty fields only. Never silently redirect an existing link.
    for (const [name, value] of Object.entries(fields)) {
      if (name === 'Title' && row.Title === row.NumKey) continue
      if (row[name] != null && row[name] !== '' && row[name] !== value) invalidRoleLink()
    }
    const updated = await db.update(lists.Users, row, fields)
    if (!matches(updated, fields) || updated.NumData !== row.NumData) invalidRoleLink()
  }
  checkVersion(await db.get(lists.Roles, control.Id), control.etag)
}

/** Idempotent upgrade of role projections and existing assignments, without group changes. */
export async function syncRoles(db: Store): Promise<void> {
  await inspectRoles(db, true)
}

/** Read-only verification of the catalog, role projections and all assignment links. */
export async function checkRoles(db: Store): Promise<void> {
  await inspectRoles(db, false)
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

// Keep the unique user key and login for history. Only a completed removal
// with no role links is equivalent to never having had an assignment.
function assignment(row: Row): Assignment | undefined {
  const data = decode<Assignment & { removed?: boolean }>(row.NumData)
  if (!Number.isSafeInteger(data?.id) || data.id < 1 || String(data.id) !== row.NumKey
    || typeof data.username !== 'string' || !data.username) fail('Kullanıcı kaydı doğrulanamadı.', 403)
  if (data.removed === true && Object.keys(data).length === 3 && data.username === row.NumLogin
    && row.NumRole == null && row.NumRoleCode == null && row.RoleLookupId == null) return
  if (data.removed !== undefined || typeof data.role !== 'string'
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

function profileFields(profile: UserProfileUpdate, savedEmail = ''): Required<UserProfileUpdate> {
  const { first_name, last_name, email } = profile
  if ([first_name, last_name].some(name => typeof name !== 'string' || name.length > 150)) {
    fail('Ad ve soyad en fazla 150 karakter olmalıdır.')
  }
  const names = { first_name: first_name.trim(), last_name: last_name.trim() }
  // A Windows account need not have an email address. Name-only edits preserve it as supplied.
  if (email === undefined) return { ...names, email: savedEmail }
  if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    fail('Geçerli bir e-posta adresi girin.')
  }
  return { ...names, email: email.trim().toLowerCase() }
}

export async function updateProfile({ db, user }: Session, profile: UserProfileUpdate): Promise<User> {
  const existing = await profileRow(db, user.id)
  const previous = existing ? decode<UserProfileUpdate>(existing.NumData) : undefined
  const fields = profileFields({ ...profile, email: profile.email === undefined ? previous?.email : profile.email })
  const data = { ...fields, email: fields.email || undefined }
  const saved = existing
    ? await db.update(lists.Profiles, existing, { NumData: encode(data) })
    : await create(db, 'Profiles', crypto.randomUUID(), data)
  if (saved.AuthorId !== user.id) fail('Profil sahibi doğrulanamadı.', 403)
  return { ...user, ...profileFields(decode(saved.NumData), user.email) }
}

// A Windows login can come back with or without the claims prefix.
// Never compare short names across domains or fold other identity providers.
function sameAccount(a: string, b: string) {
  if (a === b) return true
  const left = a.replace(/^i:0#\.w\|/i, '')
  const right = b.replace(/^i:0#\.w\|/i, '')
  return /^[^\\|]+\\[^\\|]+$/.test(left) && left.toLowerCase() === right.toLowerCase()
}

function safeViewer(role: Role | undefined): role is Role {
  return role?.code === 'viewer' && role.permissions.every(permission => viewerPermissions.includes(permission))
}

async function groupViewer(db: Store, version?: string) {
  const { roles, row } = await catalog(db)
  if (version !== undefined) checkVersion(row, version)
  const role = roles.find(item => item.code === 'viewer')
  if (!safeViewer(role)) fail('Everyone için standart İzleyici rolü ve yalnızca görüntüleme izinleri gerekli.', version ? 409 : 403)
  await linkedRole(db, role)
  return role
}

async function assignedRole(db: Store, identity: CurrentUser): Promise<Role> {
  if (identity.isOwner === true) return admin
  const denied = 'Etkin bir kullanıcı ataması ve eşleşen erişim grupları gerekli.'
  const actual = Object.values(groups).filter(name => identity.Groups.includes(name)).sort()
  const row = await byKey(db, 'Users', String(identity.Id))
  // Never fall back from a disabled, pending or inconsistent personal record.
  const data = row && assignment(row)
  if (!data || !row) {
    if (row && !sameAccount(row.NumLogin, identity.LoginName)) fail(denied, 403)
    if (actual.some(name => name !== groups.reader) || !await everyoneApplies(db)) fail(denied, 403)
    return groupViewer(db)
  }
  if (data.id !== identity.Id || !sameAccount(data.username, identity.LoginName) || !data.is_active || data.pending) {
    fail(denied, 403)
  }
  const role = findRole((await catalog(db)).roles, data.role)
  const linked = await linkedRole(db, role)
  if (!matches(row, userFields(data, linked))) fail(denied, 403)
  const expected = memberships(role, true)
  // Admins normally belong only to NUM_Admins. Some sites include indirect reads too.
  if (role.code === 'admin' && actual.includes(groups.reader) && await everyoneApplies(db))
    actual.splice(actual.indexOf(groups.reader), 1)
  if (!sameGroups(data.memberships, expected) || !sameGroups(actual, expected)) {
    fail(denied, 403)
  }
  return role
}

/** Only the authenticated SharePoint identity supplies login, membership and site ownership. */
export async function resolveUser(db: Store, identity: CurrentUser): Promise<User> {
  if (!Number.isSafeInteger(identity.Id) || identity.Id < 1 || !identity.LoginName?.trim() || /^c:/i.test(identity.LoginName.trim())
    || !Array.isArray(identity.Groups)) fail('Kullanıcı oturumu doğrulanamadı.', 403)
  const role = await assignedRole(db, identity)
  const row = await profileRow(db, identity.Id)
  const title = identity.Title && !/[|\\@]/.test(identity.Title) ? identity.Title : ''
  const [first, ...last] = title.trim().split(/\s+/)
  const fields = row ? profileFields(decode(row.NumData), identity.Email)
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

function requireOwner(session: Session) {
  requireAdmin(session)
  if (!session.user.is_superuser) fail('Grup yönetimi için site sahibi yetkisi gerekli.', 403)
}

export async function searchPeople(session: Session, query: string, signal?: AbortSignal) {
  requireOwner(session)
  const db = session.db as Store & Partial<Pick<SharePointClient, 'searchPeople'>>
  if (!db.searchPeople) fail('Kişi araması kullanılamıyor.', 503)
  return db.searchPeople(query, signal)
}

export async function saveGroupAccess(session: Session, change: GroupChange, version: string) {
  requireOwner(session)
  if (change?.is_active && !version) fail('Rol sürümü gerekli.', 409)
  await syncGroupAccess(session.db, change, async () => { await groupViewer(session.db, version) })
}

function directory(session: Session): Directory {
  requireOwner(session)
  const db = session.db as Store & Partial<Directory>
  if (typeof db.ensureUser !== 'function' || typeof db.changeGroup !== 'function') {
    fail('Grup işlemleri kullanılamıyor.', 503)
  }
  return db as Store & Directory
}

export async function roleCatalog(session: Session): Promise<RoleCatalog> {
  requireAdmin(session)
  const { roles, row } = await catalog(session.db)
  const counts = new Map<string, number>()
  for (const user of await session.db.rows(lists.Users)) {
    const role = assignment(user)?.role
    if (role) counts.set(role, (counts.get(role) ?? 0) + 1)
  }
  return {
    roles: roles.map(role => ({ ...role, user_count: counts.get(role.code) ?? 0 })),
    grants: { ...grants }, requires: structuredClone(requires), version: row.etag,
  }
}

export async function assignedUserIds(session: Session) {
  requireAdmin(session)
  const rows = await session.db.rows(lists.Users)
  return new Set(rows.filter(row => assignment(row)).map(row => row.NumKey))
}

export async function accounts(session: Session, current: number, query: string) {
  requireAdmin(session)
  const { roles } = await catalog(session.db)
  const search = normalized(query)
  const rows = await session.db.rows(lists.Users)
  const result = rows.flatMap((row): Account[] => {
    const data = assignment(row)
    if (!data) return []
    const { memberships: applied, ...user } = data
    const role = roles.find(r => r.code === user.role) ?? (user.role === 'admin' ? admin : undefined)
    const pending = user.pending || !role || !sameGroups(applied, memberships(role, user.is_active))
    return [{ ...user, pending, version: row.etag }]
  })
  const counts = new Map<string, number>()
  const label = (item: Account) => normalized(creatorName(item.username) ?? '')
  for (const item of result) counts.set(label(item), (counts.get(label(item)) ?? 0) + 1)
  const matching = result.filter(user => normalized(user.username + ' ' + user.display_name).includes(search))
  matching.sort((a, b) => label(a).localeCompare(label(b), 'tr') || a.id - b.id)
  const pageData = page(matching, { page: current })
  for (const item of pageData.data) {
    if ((counts.get(label(item)) ?? 0) > 1) item.duplicate = true
  }
  return { ...pageData, defaultDomain: (await readDomain(session)).domain,
    groupAccess: await groupAccess(session.db, session.user.is_superuser) }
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
    fail('Kullanıcı hesabı doğrulanamadı.')
  }
  if (target.Id === session.user.id) fail('Kendi erişiminizi değiştiremezsiniz.', 403)
  if (typeof active !== 'boolean') fail('Geçersiz hesap durumu.')
  const desired = memberships(role, active)
  const record: Assignment = {
    id: target.Id, username: target.LoginName, display_name: target.Title,
    is_active: active, role: role.code, memberships: desired, pending: true,
  }
  const fields = userFields(record, await linkedRole(db, role))
  const staged = existing
    ? await db.update(lists.Users, existing, { NumData: encode(record), ...fields })
    : await create(db, 'Users', String(target.Id), record, fields)
  if (staged.NumData !== encode(record) || !matches(staged, fields)) fail('Atama değişti. Listeyi yenileyin.', 409)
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
    if (saved.NumData !== complete || !matches(saved, fields)) fail('Atama değişti.', 409)
    return saved
  } catch (error) {
    throw new SpError('Grup işlemi doğrulanamadı. Listeyi yenileyip bekleyen atamayı yeniden eşitleyin.',
      error instanceof SpError ? error.status : 503, true)
  }
}

const domainKey = 'default-domain'

function validDomain(value: string) {
  const domain = value.trim()
  if (domain.length > 253 || (domain && !domain.split('.').every(part =>
    /^[\p{L}\p{N}](?:[\p{L}\p{N}_-]{0,61}[\p{L}\p{N}])?$/u.test(part)))) {
    fail('Yalnızca etki alanını girin. Örnek FİRMA veya firma.local')
  }
  return domain
}

export async function readDomain(session: Session) {
  requireAdmin(session)
  const row = await byKey(session.db, 'Settings', domainKey)
  if (!row) return { domain: '', version: '' }
  const value = decode(row.NumData)?.domain
  if (typeof value !== 'string') fail('Varsayılan domain okunamadı.', 409)
  return { domain: validDomain(value), version: row.etag }
}

export async function saveDomain(session: Session, value: string, version: string) {
  requireAdmin(session)
  const domain = validDomain(value)
  const row = await byKey(session.db, 'Settings', domainKey)
  if ((row?.etag ?? '') !== version) fail('Domain değişti. Ayarları yenileyin.', 409)
  if (row) await session.db.update(lists.Settings, row, { NumData: encode({ domain }) })
  else if (domain) await create(session.db, 'Settings', domainKey, { domain })
  const saved = await readDomain(session)
  if (saved.domain !== domain) fail('Domain doğrulanamadı. Ayarları yenileyin.', 409)
  return saved
}

async function accountLogin(session: Session, login: string, expectedDomain?: string) {
  if (isEveryone(login) || /^c:/i.test(login)) fail('Grup kimliği bireysel hesap olarak kullanılamaz.')
  if (/[\x00-\x1f]/.test(login)) fail('Hesap adı geçersiz.')
  let prefix = ''
  if (login.includes('|')) {
    if (!/^i:0[^|]+\|[^|]+(?:\|[^|]+)?$/i.test(login)) fail('SharePoint hesap ön eki geçersiz.')
    if (!/^i:0#\.w\|/i.test(login)) return login
    if (login.indexOf('|') !== login.lastIndexOf('|')) fail('SharePoint hesap ön eki geçersiz.')
    prefix = login.slice(0, login.indexOf('|') + 1)
    login = login.slice(prefix.length)
  }
  if (login.includes('\\')) {
    if (!/^[^\\/@|]+\\[^\\/@|]+$/.test(login)) fail('Etki alanı veya kullanıcı adı geçersiz.')
    return prefix + login
  }
  if (login.includes('@')) return prefix + login
  const { domain } = await readDomain(session)
  if (expectedDomain !== undefined && expectedDomain !== domain) fail('Varsayılan domain değişti. Hesabı yeniden kontrol edin.', 409)
  return prefix + (domain ? domain + '\\' + login : login)
}

export async function assignAccount(session: Session, login: string, code: string, version: string, expectedDomain?: string) {
  const client = directory(session)
  if (typeof login !== 'string' || !login.trim() || login.length > 255 || /[\x00-\x1f]/.test(login)) {
    fail('Geçerli bir kurumsal kullanıcı adı girin.')
  }
  const { row, roles } = await catalog(session.db)
  checkVersion(row, version)
  const role = findRole(roles, code)
  const qualified = await accountLogin(session, login.trim(), expectedDomain)
  if (!qualified || qualified.length > 255) fail('Hesap adı geçersiz veya çok uzun.')
  // Use the site's Windows claim format only for domain-qualified Windows logins.
  const windows = /^i:0#\.w\|/i
  const encoded = windows.test(session.user.username) && qualified.includes('\\') && !qualified.includes('|')
    ? 'i:0#.w|' + qualified : qualified
  const target = await client.ensureUser(encoded)
  // Bind permissions only to the requested Windows account. Keep the canonical login returned by SharePoint.
  const requested = qualified.replace(windows, '')
  if (requested.includes('\\') && !requested.includes('|') && !sameAccount(qualified, target.LoginName))
    fail('SharePoint farklı bir hesap döndürdü. Domain ve kullanıcı adını kontrol edin.', 409)
  const existing = await byKey(session.db, 'Users', String(target.Id))
  if (existing && assignment(existing)) {
    fail('Hesap zaten kayıtlı. Kullanıcılar listesinden düzenleyin.', 409)
  }
  if (existing && !sameAccount(existing.NumLogin, target.LoginName)) fail('Hesap kimliği değişti.', 409)
  await applyAssignment(session, target, role, true, version, existing)
}

async function reassign(session: Session, row: Row, role: Role, active: boolean, version: string) {
  const data = assignment(row) ?? fail('Kullanıcı bulunamadı.', 404)
  const current = await byKey(session.db, 'Roles', await roleKey(data.role))
  if (!current || current.NumCode !== data.role || !matches(row, userFields(data, current))) invalidRoleLink()
  const target = await directory(session).ensureUser(data.username)
  if (target.Id !== data.id || !sameAccount(target.LoginName, data.username)) fail('Hesap kimliği değişti.', 409)
  return applyAssignment(session, target, role, active, version, row)
}

async function accountForChange(session: Session, account: Pick<Account, 'id' | 'version'>, version: string) {
  directory(session)
  if (!Number.isSafeInteger(account.id) || account.id <= 0) fail('Kullanıcı kimliği geçersiz.')
  if (account.id === session.user.id) fail('Kendi erişiminizi değiştiremezsiniz.', 403)
  const { row, roles } = await catalog(session.db)
  checkVersion(row, version)
  const existing = await byKey(session.db, 'Users', String(account.id)) ?? fail('Kullanıcı bulunamadı.', 404)
  const data = assignment(existing) ?? fail('Kullanıcı bulunamadı.', 404)
  checkVersion(existing, account.version)
  return { existing, roles, data }
}

export async function updateAccount(
  session: Session, account: Pick<Account, 'id' | 'role' | 'is_active' | 'version'>, version: string,
) {
  const { existing, roles } = await accountForChange(session, account, version)
  await reassign(session, existing, findRole(roles, account.role), account.is_active, version)
}

/** Remove the role link only after a verified, retryable suspension. */
export async function removeAccount(session: Session, account: Pick<Account, 'id' | 'version'>, version: string) {
  const { existing, roles, data } = await accountForChange(session, account, version)
  const disabled = await reassign(session, existing, findRole(roles, data.role), false, version)
  const NumData = encode({ removed: true, id: data.id, username: disabled.NumLogin })
  const saved = await session.db.update(lists.Users, disabled, {
    NumData, NumRole: null, NumRoleCode: null, RoleLookupId: null,
  })
  if (saved.NumData !== NumData || assignment(saved)) fail('Atama değişti. Listeyi yenileyin.', 409)
}

async function transfer(session: Session, code: string, target: Role, version: string) {
  try {
    for (const row of await session.db.rows(lists.Users)) {
      const data = assignment(row)
      if (data?.role === code) await reassign(session, row, target, data.is_active, version)
    }
  } catch (error) {
    const message = code === target.code
      ? 'Rol kaydedildi. Kullanıcılar sekmesinde bekleyen grup atamalarını eşitleyin.'
      : 'Rol aktarımı tamamlanamadı. Aktarılan kullanıcıları ve bekleyen atamaları kontrol edin.'
    throw new SpError(message, error instanceof SpError ? error.status : 503, true)
  }
}

/** A single ETag protects role name uniqueness and the one default role. */
async function commitCatalog(db: Store, row: Row, roles: Role[]) {
  validateCatalog(roles)
  const NumData = encode(roles)
  const saved = await db.update(lists.Roles, row, { NumData })
  if (saved.NumData !== NumData) fail('Rol listesi değişti. Listeyi yenileyin.', 409)
  try {
    await roleRows(db, saved, roles, true)
    checkVersion(await db.get(lists.Roles, saved.Id), saved.etag)
    return saved
  } catch (error) {
    throw new SpError('Rol kataloğu kaydedildi. Rol bağlantılarını kurulum ekranında denetleyin.',
      error instanceof SpError ? error.status : 503, true)
  }
}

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
  if (code === 'viewer' && !safeViewer(next) && (await groupAccess(session.db))?.is_active)
    fail('İzleyici yetkilerini genişletmeden önce Everyone erişimini kapatın.', 409)
  const saved = await commitCatalog(session.db, row, updated)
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
  if (code === 'viewer' && (await groupAccess(session.db))?.is_active)
    fail('İzleyici rolünü kaldırmadan önce Everyone erişimini kapatın.', 409)
  const target = remaining.find(role => role.code === replacement)
  if (replacement && !target) fail('Geçerli bir hedef rol seçin.')
  if (removed.is_default && !target) fail('Yeni varsayılan rolü seçin.')
  if (target) {
    await transfer(session, code, target, version)
    if (removed.is_default) target.is_default = true
  }
  const assigned = await session.db.rows(lists.Users)
  if (assigned.some(user => assignment(user)?.role === code)) fail('Rolün kullanıcıları için hedef rol seçin.')
  await commitCatalog(session.db, row, remaining)
}
