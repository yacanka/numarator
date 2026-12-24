import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MemoryStore } from '../demo/memory.ts'
import { SpError } from '../sharepoint/store.ts'
import { accounts, assignAccount, readDomain, saveDomain, checkRoles, removeAccount, removeRole, resolveUser, roleCatalog, saveRole, seedAccess,
  saveGroupAccess, searchPeople, syncRoles, updateAccount, updateProfile } from './access.ts'
import { byKey, create, decode, encode, groups, lists } from './schema.ts'
import { activeMaintenance, readMaintenance, saveMaintenance } from './maintenance.ts'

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

const everyone = { kind: 'everyone', login: 'c:0(.s|true', role: 'viewer', is_active: true, version: '', confirmed: true } as const

test('removal clears direct memberships, frees the role and lets the same identity be assigned again', async () => {
  const { db, session, version, member, account } = await setup()
  await assignAccount(session, login, 'operator', version)
  const original = await account()
  const admin = { ...session, user: { ...session.user, is_superuser: false } }
  await assert.rejects(removeAccount(admin, original, version), { status: 403 })
  await assert.rejects(removeAccount({ db, user: { ...session.user, id: original.id } }, original, version), { status: 403 })
  await assert.rejects(removeAccount(session, original, 'stale'), { status: 409 })
  await assert.rejects(removeAccount(session, { ...original, version: 'stale' }, version), { status: 409 })
  assert.equal((await member()).role, 'operator')
  await removeAccount(session, original, version)
  assert.equal(await account(), undefined)
  assert.equal(db.assigned.size, 0)
  await assert.rejects(member(), { status: 403 })
  assert.equal((await roleCatalog(session)).roles.find(r => r.code === 'operator')?.user_count, 0)
  await assert.rejects(updateAccount(session, original, version), { status: 404 })
  await removeRole(session, 'operator', undefined, version)
  await syncRoles(db)
  await checkRoles(db)
  await assignAccount(session, login, 'viewer', (await roleCatalog(session)).version)
  assert.equal((await account()).id, original.id)
  assert.equal((await member()).role, 'viewer')
})

test('interrupted removal denies access until retry, then only verified Everyone grants access', async () => {
  const { db, session, version, account, member } = await setup()
  await saveGroupAccess(session, everyone, version)
  await assignAccount(session, login, 'admin', version)
  db.failure = groups.writer
  await assert.rejects(removeAccount(session, await account(), version), { uncertain: true })
  assert.equal((await account()).pending, true)
  await assert.rejects(member(), { status: 403 })
  db.failure = ''
  await removeAccount(session, await account(), version)
  assert.equal(await account(), undefined)
  assert.equal((await member()).role, 'viewer')
  await assert.rejects(resolveUser(db, { ...await db.identity(), Groups: [groups.admin] }), { status: 403 })
  await assert.rejects(resolveUser(db, { ...await db.identity(), LoginName: 'other' }), { status: 403 })
  const [row] = await db.rows(lists.Users)
  await db.update(lists.Users, row, { NumRoleCode: 'admin' })
  await assert.rejects(member(), { status: 403 })
})

test('Everyone is a verified fallback only for unassigned users and keeps their own identity', async () => {
  const { session, version, db, member, account } = await setup()
  const identity = await db.identity()
  await assert.rejects(member(), { status: 403 })
  await saveGroupAccess(session, everyone, version)
  assert.equal((await db.rows(lists.Users)).length, 0)
  const view = await member()
  assert.equal(view.id, identity.Id)
  assert.equal(view.username, login)
  assert.equal(view.role, 'viewer')
  assert.equal(view.is_staff, false)
  assert.ok(!view.permissions?.includes('numbers.generate'))
  await assert.rejects(resolveUser(db, { ...identity, Groups: [groups.writer] }), { status: 403 })
  await assignAccount(session, login, 'operator', version)
  assert.equal((await member()).role, 'operator')
  await assert.rejects(resolveUser(db, { ...identity, Groups: [] }), { status: 403 })
  await updateAccount(session, { ...await account(), role: 'admin' }, version)
  assert.equal((await resolveUser(db, { ...identity, Groups: [groups.admin, groups.reader] })).role, 'admin')
  await updateAccount(session, { ...await account(), is_active: false }, version)
  await assert.rejects(member(), { status: 403 })
  assert.equal((await resolveUser(db, owner)).is_superuser, true)
})

test('Everyone requires explicit confirmation, a site owner, an exact claim and the limited viewer role', async () => {
  const { session, db, version } = await setup()
  const admin = { ...session, user: { ...session.user, is_superuser: false } }
  await assert.rejects(saveGroupAccess(admin, everyone, version), { status: 403 })
  for (const change of [{ confirmed: false }, { role: 'admin' }, { kind: 'ad' }, { login: 'c:0+.w|unknown' }]) {
    await assert.rejects(saveGroupAccess(session, { ...everyone, ...change }, version), { status: 400 })
  }
  for (const name of [everyone.login, 'Everyone', 'Herkes', 'c:0!.s|windows', 'c:0+.w|unknown'])
    await assert.rejects(assignAccount(session, name, 'admin', version), { status: 400 })
  assert.equal((await db.rows(lists.Settings)).length, 0)
  await saveGroupAccess(session, everyone, version)
  const group = (await accounts(session, 1, '')).groupAccess!
  assert.equal(group.pending, false)
  await assert.rejects(saveGroupAccess(session, everyone, version), { status: 409 })
  await assert.rejects(removeRole(session, 'viewer', 'operator', version), { status: 409 })
  const elevated = { name: 'İzleyici', permissions: ['documents.view', 'documents.export'] }
  await assert.rejects(saveRole(session, elevated, version, 'viewer'), { status: 409 })
  await saveGroupAccess(session, { ...everyone, version: group.version, is_active: false }, version)
  await assert.rejects(resolveUser(db, await db.identity()), { status: 403 })
  await saveRole(session, elevated, version, 'viewer')
  const disabled = (await accounts(session, 1, '')).groupAccess!
  await assert.rejects(saveGroupAccess(session, { ...everyone, version: disabled.version },
    (await roleCatalog(session)).version), { status: 409 })
})

test('an interrupted group change stays pending, supports reconciliation and detects removed membership', async t => {
  const { db, session, version, member } = await setup()
  const set = db.setReaderPrincipal.bind(db)
  const fault = t.mock.method(db, 'setReaderPrincipal', async (...args) => {
    await set(...args)
    throw new SpError('Kesinti', 503)
  })
  await assert.rejects(saveGroupAccess(session, everyone, version), { uncertain: true })
  const pending = (await accounts(session, 1, '')).groupAccess!
  assert.equal(pending.pending, true)
  await assert.rejects(member(), { status: 403 })
  fault.mock.restore()
  await saveGroupAccess(session, { ...everyone, version: pending.version }, version)
  assert.equal((await member()).role, 'viewer')
  t.mock.method(db, 'hasReaderPrincipal', async () => false)
  await assert.rejects(member(), { status: 403 })
  assert.equal((await accounts(session, 1, '')).groupAccess?.pending, true)
})

test('Everyone cannot override pending personal changes or a failed membership read', async t => {
  const { db, session, version, member } = await setup()
  await saveGroupAccess(session, everyone, version)
  const read = t.mock.method(db, 'hasReaderPrincipal', async () => { throw new SpError('Kesinti', 503) })
  await assert.rejects(member(), { status: 503 })
  read.mock.restore()
  db.failure = groups.admin
  await assert.rejects(assignAccount(session, login, 'viewer', version), { uncertain: true })
  await assert.rejects(member(), { status: 403 })
})

test('only site owners can request directory suggestions, independently of group changes', async t => {
  const { db, session } = await setup()
  const search = t.mock.method(db, 'searchPeople', async () => [])
  const admin = { ...session, user: { ...session.user, is_superuser: false } }
  await assert.rejects(searchPeople(admin, 'sam'), { status: 403 })
  assert.equal(search.mock.callCount(), 0)
  const signal = new AbortController().signal
  await searchPeople(session, 'sam', signal)
  assert.deepEqual(search.mock.calls[0].arguments, ['sam', signal])
  assert.deepEqual(db.changes, [])
})

test('setup seeds the three application roles once and current user data comes from SharePoint', async () => {
  const { db, session, version } = await setup()
  const catalog = await roleCatalog(session)
  assert.equal(session.user.is_superuser, true)
  assert.equal(Object.keys(catalog.grants).length, 17)
  assert.deepEqual(catalog.requires['numbers.bulk_generate'], ['formats.view','numbers.generate'])
  await assert.rejects(saveRole(session, {name:'Toplu', permissions:['formats.view','numbers.bulk_generate']}, version), {status:400})
  assert.equal(catalog.roles.find(r => r.is_default)?.code, 'viewer')
  assert.equal(catalog.roles.find(r => r.code === 'format_manager')?.permissions.length, 17)
  assert.ok(catalog.roles.find(r => r.code === 'format_manager')?.permissions.includes('numbers.bulk_generate'))
  const before = await db.rows(lists.Roles)
  assert.equal(before.filter(row => row.NumKey === 'catalog').length, 1)
  const roles = before.filter(row => row.NumKey !== 'catalog')
  assert.deepEqual(roles.map(row => row.NumCode).sort(), ['admin', 'format_manager', 'operator', 'viewer'])
  for (const role of roles) {
    assert.equal(role.Title, role.NumName)
    assert.match(role.NumKey, /^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
    assert.equal(decode(role.NumData).id, role.NumKey)
  }
  await removeRole(session, 'operator', undefined, version)
  await seedAccess(db)
  assert.equal((await roleCatalog(session)).roles.length, 2)
  assert.equal((await db.rows(lists.Users)).length, 0)
  const after = await db.rows(lists.Roles)
  assert.deepEqual(after.map(row => [row.Id, row.NumKey]), before.map(row => [row.Id, row.NumKey]))
  assert.equal(decode(after.find(row => row.NumCode === 'operator')!.NumData).retired, true)
  await checkRoles(db)
})

test('setup backfills old users without rewriting the catalog, assignments or groups, then becomes a no-op', async () => {
  const { db: source } = await setup()
  const db = new DirectoryStore()
  const control = await create(db, 'Roles', 'catalog', decode((await byKey(source, 'Roles', 'catalog'))!.NumData))
  const legacy = await create(db, 'Users', '2', {
    id: 2, username: login, display_name: 'Örnek Kullanıcı', is_active: false, role: 'admin',
    pending: false, memberships: [],
  })
  await assert.rejects(checkRoles(db), /Rol kaydı/)
  assert.deepEqual(await db.rows(lists.Roles), [control])
  await syncRoles(db)
  const [user] = await db.rows(lists.Users)
  const roles = await db.rows(lists.Roles)
  const role = roles.find(row => row.NumCode === 'admin')!
  assert.equal(user.NumData, legacy.NumData)
  assert.equal(user.NumLogin, login)
  assert.equal(user.Title, 'Örnek Kullanıcı')
  assert.equal(user.NumRoleCode, 'admin')
  assert.equal(user.NumRole, role.NumKey)
  assert.equal(user.RoleLookupId, role.Id)
  assert.equal(role.NumKey, (await source.rows(lists.Roles)).find(row => row.NumCode === 'admin')!.NumKey)
  await syncRoles(db)
  await checkRoles(db)
  assert.deepEqual(await db.rows(lists.Users), [user])
  assert.deepEqual(await db.rows(lists.Roles), roles)
  assert.deepEqual(await byKey(db, 'Roles', 'catalog'), control)
  assert.deepEqual(db.changes, [])
})

test('contradictory assignment links fail closed and setup never silently redirects the account', async () => {
  const { db, session, version, member } = await setup()
  await assignAccount(session, login, 'viewer', version)
  const [user] = await db.rows(lists.Users)
  const admin = (await db.rows(lists.Roles)).find(row => row.NumCode === 'admin')!
  let current = user
  for (const change of [{ NumRole: admin.NumKey }, { NumLogin: 'other' }, { NumRoleCode: 'admin' },
    { RoleLookupId: admin.Id }, { RoleLookupId: String(user.RoleLookupId) }]) {
    current = await db.update(lists.Users, current, change)
    await assert.rejects(checkRoles(db), /Rol kaydı/)
    await assert.rejects(member(), { status: 403 })
    await assert.rejects(syncRoles(db), /Rol kaydı/)
    assert.deepEqual(await db.get(lists.Users, current.Id), current)
    const field = Object.keys(change)[0]
    current = await db.update(lists.Users, current, { [field]: user[field] })
  }
  await checkRoles(db)
})

test('a stale role projection denies access, read-only verification does not repair it and setup can resume', async () => {
  const { db, session, version, member } = await setup()
  await assignAccount(session, login, 'viewer', version)
  const [user] = await db.rows(lists.Users)
  const role = await db.get(lists.Roles, user.RoleLookupId)
  const damaged = await db.update(lists.Roles, role, { NumName: null })
  await assert.rejects(checkRoles(db), /Rol kaydı/)
  await assert.rejects(member(), /Rol kaydı/)
  assert.deepEqual(await db.get(lists.Roles, role.Id), damaged)
  await syncRoles(db)
  await checkRoles(db)
  assert.equal((await member()).role, 'viewer')
  assert.deepEqual(await db.get(lists.Users, user.Id), user)
})

test('an interrupted role rename can be completed without changing the user lookup or granting groups', async () => {
  const { db, session, version, member } = await setup()
  await assignAccount(session, login, 'viewer', version)
  const [user] = await db.rows(lists.Users)
  const changeCount = db.changes.length
  const update = db.update.bind(db)
  db.update = async (list, row, changes) => {
    if (list === lists.Roles && row.NumCode === 'viewer') throw new SpError('Kesinti', 503)
    return update(list, row, changes)
  }
  const viewer = (await roleCatalog(session)).roles.find(role => role.code === 'viewer')!
  await assert.rejects(saveRole(session, { ...viewer, name: 'Okur' }, version, 'viewer'), { uncertain: true })
  await assert.rejects(checkRoles(db), /Rol kaydı/)
  await assert.rejects(member(), /Rol kaydı/)
  db.update = update
  await syncRoles(db)
  await checkRoles(db)
  assert.equal((await member()).role_name, 'Okur')
  assert.equal((await db.get(lists.Roles, user.RoleLookupId)).Title, 'Okur')
  assert.deepEqual(await db.get(lists.Users, user.Id), user)
  assert.equal(db.changes.length, changeCount)
})

test('setup preserves manual text changes that conflict with generated titles or names', async () => {
  const { db, session, version } = await setup()
  await assignAccount(session, login, 'viewer', version)
  const [user] = await db.rows(lists.Users)
  const renamed = await db.update(lists.Users, user, { Title: 'Özel' })
  await assert.rejects(syncRoles(db), /Rol kaydı/)
  assert.deepEqual(await db.get(lists.Users, user.Id), renamed)
  await db.update(lists.Users, renamed, { Title: user.Title })
  const role = await db.get(lists.Roles, user.RoleLookupId)
  const edited = await db.update(lists.Roles, role, { NumName: 'Eski' })
  await assert.rejects(syncRoles(db), /Rol kaydı/)
  assert.deepEqual(await db.get(lists.Roles, role.Id), edited)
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
  assert.ok(!current.permissions?.includes('numbers.bulk_generate'))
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
  const [before] = await db.rows(lists.Users)
  assert.deepEqual(db.assigned, new Set([groups.reader]))
  const permissions = ['documents.view', 'files.view', 'files.download']
  await saveRole(session, { name: 'Belge arşivi', permissions }, catalog.version, code)
  const [after] = await db.rows(lists.Users)
  const mirror = await db.get(lists.Roles, after.RoleLookupId)
  assert.equal(after.RoleLookupId, before.RoleLookupId)
  assert.equal(after.NumRole, before.NumRole)
  assert.equal(mirror.NumName, 'Belge arşivi')
  assert.equal(mirror.Title, mirror.NumName)
  assert.equal(mirror.NumCode, code)
  await checkRoles(db)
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
  const [transferred] = await db.rows(lists.Users)
  const target = await db.get(lists.Roles, transferred.RoleLookupId)
  assert.equal(transferred.NumRole, target.NumKey)
  assert.equal(transferred.NumRoleCode, 'format_manager')
  assert.equal(decode(target.NumData).is_default, true)
  await checkRoles(db)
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

test('name-only edits preserve directory or profile email, including accounts without one', async () => {
  const { session, db } = await setup()
  const names = { first_name: 'İpek', last_name: '' }
  assert.equal((await updateProfile(session, names)).email, '')
  const directory = { ...owner, Email: 'directory@example.org' }
  const user = await resolveUser(db, directory)
  assert.equal(user.email, directory.Email)
  assert.equal((await updateProfile({ db, user }, names)).email, directory.Email)
  await updateProfile(session, { ...names, email: 'saved@example.org' })
  assert.equal((await updateProfile(session, names)).email, 'saved@example.org')
  assert.equal((await resolveUser(db, directory)).email, 'saved@example.org')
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

test('maintenance protects drafts, checks versions and leaves administrators connected', async () => {
  const {session} = await setup()
  const regular = {...session,user:{...session.user,is_staff:false,is_superuser:false}}
  const input = {enabled:true,title:'Planlı bakım',description:'İlk satır\nİkinci satır',version:''}
  assert.equal(await activeMaintenance(regular), null)
  await assert.rejects(readMaintenance(regular), {status:403})
  await assert.rejects(saveMaintenance(regular,input), {status:403})
  for (const edit of [{title:'  '},{description:''},{title:'a'.repeat(121)},{description:'a'.repeat(2001)}])
    await assert.rejects(saveMaintenance(session,{...input,...edit}), {status:400})
  const saved = await saveMaintenance(session,input)
  assert.deepEqual(await readMaintenance(session), saved)
  assert.deepEqual(await activeMaintenance(regular), {title:input.title,description:input.description})
  assert.equal(await activeMaintenance(session), null)
  await assert.rejects(saveMaintenance(session,input), {status:409})
  const updated = await saveMaintenance(session,{...saved,title:'  Bakım uzatıldı  '})
  assert.equal((await activeMaintenance(regular))?.title,'Bakım uzatıldı')
  await assert.rejects(saveMaintenance(session,{...saved,enabled:false}), {status:409})
  await saveMaintenance(session,{...updated,enabled:false})
  assert.equal(await activeMaintenance(regular), null)
})

test('only admins change the shared domain and explicit accounts bypass it', async () => {
  const {session,db,version} = await setup()
  const regular = {...session,user:{...session.user,is_staff:false,is_superuser:false}}
  await assert.rejects(saveDomain(regular,'DOMAIN',''),{status:403})
  await assert.rejects(readDomain(regular),{status:403})
  assert.deepEqual(await readDomain(session),{domain:'',version:''})
  for (const invalid of ['a\\b','i:0#.w|DOMAIN','example@domain','a b','-abc','a..b'])
    await assert.rejects(saveDomain(session,invalid,''),{status:400})
  const first = await saveDomain(session,' DOMAIN ','')
  assert.deepEqual(await readDomain(session),first)
  await assert.rejects(saveDomain(session,'OTHER',''),{status:409})
  await assert.rejects(assignAccount(session,'member','viewer',version,'STALE'),{status:409})
  assert.equal(db.changes.length,0)
  const explicit = ['OTHER\\member','other@example.test','i:0#.w|OTHER\\someone','i:0#.f|membership|external@example.test']
  for (const name of ['member',...explicit]) await assignAccount(session,name,'viewer',version)
  assert.deepEqual((await db.rows(lists.Users)).map(row=>row.NumLogin),['DOMAIN\\member',...explicit])
  assert.equal((await accounts(session,1,'member')).data.filter(item=>item.duplicate).length,2)
  assert.equal((await saveDomain(session,'',first.version)).domain,'')
  await assert.rejects(saveDomain(session,'OTHER',first.version),{status:409})
  await assignAccount(session,'plain','viewer',version)
  assert.equal((await db.rows(lists.Users)).at(-1)?.NumLogin,'plain')
})

test('Windows claims are kept and another domain cannot receive the role', async t=>{
  const {session,db,version,member} = await setup()
  await saveDomain(session,'DOMAIN','')
  const ensure = db.ensureUser.bind(db)
  t.mock.method(db,'ensureUser',(value:string)=>ensure(value==='DOMAIN\\member'?login:value))
  await assignAccount(session,'member','viewer',version)
  assert.equal((await member()).username,login)
  const current = await db.identity()
  assert.equal((await resolveUser(db,{...current,LoginName:'domain\\member'})).id,current.Id)
  await assert.rejects(resolveUser(db,{...current,LoginName:'OTHER\\member'}),{status:403})
  await assert.rejects(assignAccount(session,'i:0#.w|i:0#.w|DOMAIN\\bad','viewer',version),{status:400})
  const changes = db.changes.length
  t.mock.method(db,'ensureUser',()=>ensure('i:0#.w|OTHER\\second'))
  await assert.rejects(assignAccount(session,'second','viewer',version),{status:409})
  assert.equal(db.changes.length,changes)
  assert.equal((await db.rows(lists.Users)).length,1)
})

test('Windows sites send one claims prefix and keep UPN and membership providers unchanged',async t=>{
  const {db,session,version} = await setup()
  const windows = {...session,user:{...session.user,username:'i:0#.w|DOMAIN\\owner'}}
  await saveDomain(windows,'DOMAIN','')
  const names:string[] = []
  const ensure = db.ensureUser.bind(db)
  t.mock.method(db,'ensureUser',(value:string)=>{
    names.push(value)
    return ensure(value)
  })
  for (const input of ['member','OTHER\\second','i:0#.w|third','i:0#.w|OTHER\\fourth','fifth@example.test','i:0#.f|membership|sixth'])
    await assignAccount(windows,input,'viewer',version)
  assert.deepEqual([...new Set(names)],['i:0#.w|DOMAIN\\member','i:0#.w|OTHER\\second','i:0#.w|DOMAIN\\third',
    'i:0#.w|OTHER\\fourth','fifth@example.test','i:0#.f|membership|sixth'])
})
