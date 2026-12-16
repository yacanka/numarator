import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MemoryStore } from '../demo/memory.ts'
import { SpError } from '../sharepoint/store.ts'
import { accounts, assignAccount, removeRole, resolveUser, roleCatalog, saveRole, seedAccess,
  updateAccount, updateProfile } from './access.ts'
import { byKey, decode, encode, groups, lists } from './schema.ts'

const owner = { Id: 1, LoginName: 'site-owner', Title: 'Site Sahibi', Groups: [], isOwner: true }
const login = 'i:0#.w|DOMAIN\\member'

class DirectoryStore extends MemoryStore {
  changes: [string, boolean][] = []
  assigned = new Set<string>()
  failure = ''
  override async ensureUser(name: string) {
    if (name === owner.LoginName) return owner
    return super.ensureUser(name)
  }
  override async changeGroup(group: string, name: string, add: boolean) {
    this.changes.push([group, add])
    if (this.failure === group) throw new SpError('Kesinti', 503)
    await super.changeGroup(group, name, add)
    if (add) this.assigned.add(group)
    else this.assigned.delete(group)
  }
  async identity() {
    return { ...await this.ensureUser(login), Groups: [...this.assigned], isOwner: false }
  }
}

async function setup() {
  const db = new DirectoryStore()
  await seedAccess(db)
  const session = { db, user: await resolveUser(db, owner) }
  const { version } = await roleCatalog(session)
  const account = async () => (await accounts(session, 1, 'MEMBER')).data[0]
  const member = async () => resolveUser(db, await db.identity())
  return { db, session, version, account, member }
}

test('setup seeds the three application roles once and current user data comes from SharePoint', async () => {
  const { db, session, version } = await setup()
  const catalog = await roleCatalog(session)
  assert.equal(session.user.is_superuser, true)
  assert.equal(Object.keys(catalog.grants).length, 16)
  assert.equal(catalog.roles.find(r => r.is_default)?.code, 'viewer')
  assert.equal(catalog.roles.find(r => r.code === 'format_manager')?.permissions.length, 16)
  await removeRole(session, 'operator', undefined, version)
  await seedAccess(db)
  assert.equal((await roleCatalog(session)).roles.length, 2)
  assert.equal((await db.rows(lists.Users)).length, 0)
  assert.equal((await db.rows(lists.Roles)).length, 1)
})

test('an assignment and matching group memberships are both required for grants', async () => {
  const { db, session, version, account, member } = await setup()
  const target = await db.identity()
  await assert.rejects(resolveUser(db, { ...target, Groups: [groups.admin] }), { status: 403 })
  await assignAccount(session, login, 'operator', version)
  assert.deepEqual(db.assigned, new Set([groups.reader, groups.writer, groups.uploader, groups.downloader]))
  const current = await member()
  assert.equal(current.username, login)
  assert.equal(current.role, 'operator')
  assert.equal(current.is_staff, false)
  assert.ok(current.permissions?.includes('numbers.generate'))
  assert.ok(!current.permissions?.includes('formats.edit'))
  await assert.rejects(roleCatalog({ db, user: current }), { status: 403 })
  await assert.rejects(resolveUser(db, { ...target, Groups: [groups.reader] }), { status: 403 })
  await assert.rejects(resolveUser(db, { ...target, Groups: [...db.assigned, groups.admin] }), { status: 403 })
  assert.equal((await resolveUser(db, { ...target, Groups: [...db.assigned, 'Other'] })).role, 'operator')
  await assert.rejects(resolveUser(db, { ...await db.identity(), LoginName: 'another' }), { status: 403 })
  const old = await account()
  await updateAccount(session, { ...old, is_active: false }, version)
  assert.deepEqual(db.assigned, new Set())
  await assert.rejects(member(), { status: 403 })
  await assert.rejects(updateAccount(session, old, version), { status: 409 })
})

test('owner check precedes directory writes, protected assignments cannot be forged or duplicated', async () => {
  const { db, session, version, member } = await setup()
  await assert.rejects(assignAccount(session, owner.LoginName, 'viewer', version), { status: 403 })
  await assert.rejects(assignAccount(session, login, 'superuser', version), /Rol bulunamadı/)
  assert.equal(db.changes.length, 0)
  await assignAccount(session, login, 'admin', version)
  assert.deepEqual(db.assigned, new Set([groups.admin]))
  const user = await member()
  assert.equal(user.is_staff, true)
  assert.equal(user.is_superuser, false)
  await assert.rejects(assignAccount({ db, user }, 'new-account', 'viewer', version), { status: 403 })
  await assert.rejects(assignAccount(session, login, 'viewer', version), { status: 409 })
  db.assigned.clear()
  await assert.rejects(member(), { status: 403 })
})

test('interrupted changes block access until the admin retries, and revocation comes first', async () => {
  const { db, session, version, account, member } = await setup()
  await assignAccount(session, login, 'admin', version)
  db.failure = groups.writer
  db.changes = []
  await assert.rejects(updateAccount(session, { ...await account(), role: 'operator' }, version),
    { uncertain: true, status: 503 })
  assert.deepEqual(db.changes[0], [groups.admin, false])
  assert.equal((await account()).pending, true)
  await assert.rejects(member(), { status: 403 })
  db.failure = ''
  await updateAccount(session, await account(), version)
  assert.equal((await account()).pending, false)
  assert.equal((await member()).role, 'operator')
})

test('editable roles enforce prerequisites, protected names, version checks and verified group changes', async () => {
  const { db, session, version, member } = await setup()
  const role = { name: 'Arşiv', permissions: ['documents.view'] }
  for (const invalid of [
    { ...role, name: 'YÖNETİCİ' }, { ...role, name: '  FORMAT   YÖNETİCİSİ  ' },
    { ...role, permissions: ['users.manage'] }, { ...role, permissions: ['files.download'] },
  ]) await assert.rejects(saveRole(session, invalid, version))
  await assert.rejects(saveRole(session, role, version, 'admin'), /düzenlenemez/)
  await saveRole(session, role, version)
  await assert.rejects(saveRole(session, role, version), { status: 409 })
  const catalog = await roleCatalog(session)
  const code = catalog.roles.find(item => item.name === role.name)!.code
  await assignAccount(session, login, code, catalog.version)
  assert.deepEqual(db.assigned, new Set([groups.reader]))
  const permissions = ['documents.view', 'files.view', 'files.download']
  await saveRole(session, { ...role, permissions }, catalog.version, code)
  assert.deepEqual(db.assigned, new Set([groups.reader, groups.downloader]))
  assert.deepEqual((await member()).permissions, [...permissions].sort())
})

test('role removal transfers users, reconciles groups and keeps exactly one default', async () => {
  const { session, version, member, db } = await setup()
  await assignAccount(session, login, 'viewer', version)
  await assert.rejects(removeRole(session, 'viewer', undefined, version), /varsayılan/)
  await assert.rejects(removeRole(session, 'viewer', 'admin', version), /hedef rol/)
  await removeRole(session, 'viewer', 'format_manager', version)
  const catalog = await roleCatalog(session)
  assert.deepEqual(catalog.roles.filter(r => r.is_default).map(r => r.code), ['format_manager'])
  assert.equal(catalog.roles.find(r => r.is_default)?.user_count, 1)
  assert.ok(db.assigned.has(groups.designer))
  assert.equal((await member()).role, 'format_manager')
})

test('an interrupted role edit exposes pending membership reconciliation with the new catalog', async () => {
  const { db, session, version, account, member } = await setup()
  await assignAccount(session, login, 'viewer', version)
  db.failure = groups.writer
  const values = { name: 'Üretim', permissions: ['formats.view', 'numbers.generate'] }
  await assert.rejects(saveRole(session, values, version, 'viewer'), /Rol kaydedildi/)
  assert.equal((await account()).pending, true)
  await assert.rejects(member(), { status: 403 })
  db.failure = ''
  const current = await roleCatalog(session)
  await updateAccount(session, await account(), current.version)
  assert.deepEqual((await member()).permissions, values.permissions)
})

test('profiles are owned by AuthorId and cannot change login or grant permissions', async () => {
  const { session, db } = await setup()
  const input = { email: '  User@EXAMPLE.ORG ', first_name: 'Örnek', last_name: 'Ad' }
  const updated = await updateProfile(session, input)
  assert.equal(updated.email, 'user@example.org')
  assert.equal((await resolveUser(db, owner)).first_name, 'Örnek')
  await updateProfile(session, { ...input, first_name: 'Yeni' })
  const [row] = await db.rows(lists.Profiles)
  const fields = decode(row.NumData)
  assert.equal(fields.first_name, 'Yeni')
  await db.update(lists.Profiles, row, { NumData: encode({ ...fields, username: 'forged', is_superuser: false }) })
  const actual = await resolveUser(db, owner)
  assert.equal(actual.username, owner.LoginName)
  assert.equal(actual.is_superuser, true)
  assert.equal((await db.rows(lists.Profiles)).length, 1)
  assert.equal(await byKey(db, 'Users', '1'), undefined)
  await assert.rejects(updateProfile(session, { ...input, email: 'bad' }), /e-posta/)
  await assert.rejects(updateProfile(session, { ...input, last_name: 'x'.repeat(151) }), /150/)
})
