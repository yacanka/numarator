import assert from 'node:assert/strict'
import { test } from 'node:test'
import { server } from '../../test-support/sharepoint.ts'
import { createDemo } from '../demo/seed.ts'
import type { AnnouncementInput } from '../types/announcements.ts'
import { seedAccess } from './access.ts'
import { acknowledgeAnnouncements, createAnnouncement, listAnnouncements, pendingAnnouncements, updateAnnouncement } from './announcements.ts'
import { create, groups, lists, schema } from './schema.ts'

const input: AnnouncementInput = {
  title: 'Duyuru', description: 'Birinci satır\nİkinci satır', active: true, frequency: 'once', kind: 'info',
  starts_at: null, ends_at: null, users: [], roles: [], audience: 'all',
}
const now = '2026-01-03T20:59:00.000Z'

async function setup(author = () => 1) {
  const { db } = server('owner', author)
  await seedAccess(db)
  db.now = () => new Date(now)
  const admin = { db, user: (await createDemo()).user }
  const viewer = { db, user: { ...admin.user, id: 2, role: 'viewer', is_staff: false } }
  await create(db, 'Users', '2', { id: 2, role: 'viewer', username: 'member', memberships: [], pending: false, is_active: true })
  return { admin, viewer }
}

test('staff manage notices, recipients see only applicable slide fields, and receipt permissions are private', async () => {
  const { admin, viewer } = await setup()
  const shared = schema.find(list => list.title === lists.Announcements)!
  const own = schema.find(list => list.title === lists.AnnouncementReads)!
  assert.deepEqual(shared.read, [groups.reader])
  assert.deepEqual(shared.write, [groups.admin])
  assert.deepEqual(own.write, [groups.reader, groups.admin])
  assert.equal(own.ownItems, true)
  assert.equal(own.fields[0].unique, false)
  const item = await createAnnouncement(admin, { ...input, audience: 'users', users: [2, 2] })
  assert.deepEqual(item.users, [2])
  assert.deepEqual(await listAnnouncements(admin), [item])
  await assert.rejects(listAnnouncements(viewer), { status: 403 })
  await assert.rejects(createAnnouncement(viewer, input), { status: 403 })
  await assert.rejects(updateAnnouncement(viewer, item.id, item), { status: 403 })
  assert.deepEqual(await pendingAnnouncements(admin), [])
  await assert.rejects(acknowledgeAnnouncements(admin, [item]), { status: 409 })
  const { id, revision, title, description, kind } = item
  assert.deepEqual(await pendingAnnouncements(viewer), [{ id, revision, title, description, kind }])
})

test('role targeting includes administrators and respects inclusive start and exclusive end', async () => {
  const { admin, viewer } = await setup()
  await createAnnouncement(admin, { ...input, active: false })
  await createAnnouncement(admin, { ...input, ends_at: now })
  await createAnnouncement(admin, { ...input, starts_at: '2026-01-04T00:00:00+03:00' })
  for (const role of ['admin', 'operator', 'viewer']) {
    await createAnnouncement(admin, { ...input, audience: 'roles', roles: [role], title: role })
  }
  await createAnnouncement(admin, { ...input, starts_at: now })
  for (const s of [admin, viewer]) {
    assert.deepEqual((await pendingAnnouncements(s)).map(item => item.title), ['Duyuru', s.user.role])
  }
})

test('daily resets at Istanbul midnight and once persists per account across sessions', async () => {
  const { admin, viewer } = await setup()
  const once = await createAnnouncement(admin, input)
  const daily = await createAnnouncement(admin, { ...input, frequency: 'daily' })
  const always = await createAnnouncement(admin, { ...input, frequency: 'always' })
  const slides = await pendingAnnouncements(admin)
  await assert.rejects(acknowledgeAnnouncements(admin, [once, once]), { status: 400 })
  assert.deepEqual(slides.map(item => item.id), [always.id, daily.id, once.id])
  assert.deepEqual(await pendingAnnouncements(admin), slides)
  await acknowledgeAnnouncements(admin, slides)
  await acknowledgeAnnouncements(admin, slides)
  assert.equal((await admin.db.rows(lists.AnnouncementReads)).length, 1)
  assert.deepEqual(await pendingAnnouncements({ ...admin }), slides.slice(0, 1))
  assert.deepEqual(await pendingAnnouncements(viewer), slides)
  admin.db.now = () => new Date('2026-01-03T21:00:00Z')
  assert.deepEqual(await pendingAnnouncements(admin), slides.slice(0, 2))
  await acknowledgeAnnouncements(admin, [daily])
  assert.deepEqual(await pendingAnnouncements(admin), slides.slice(0, 1))
})

test('a stale slide rejects the batch before any writes and a new revision requires acknowledgement', async () => {
  const { admin } = await setup()
  const first = await createAnnouncement(admin, input)
  const second = await createAnnouncement(admin, input)
  await acknowledgeAnnouncements(admin, [second])
  const updated = await updateAnnouncement(admin, second.id, { ...second, title: 'Yeni' })
  assert.notEqual(updated.revision, second.revision)
  await assert.rejects(updateAnnouncement(admin, second.id, second), { status: 409 })
  await assert.rejects(acknowledgeAnnouncements(admin, [first, second]), { status: 409 })
  assert.deepEqual((await pendingAnnouncements(admin)).map(item => item.title), ['Yeni', 'Duyuru'])
  await updateAnnouncement(admin, second.id, { ...updated, active: false })
  assert.deepEqual((await pendingAnnouncements(admin)).map(item => item.id), [first.id])
  await assert.rejects(acknowledgeAnnouncements(admin, [updated]), { status: 409 })
})

test('concurrent reads are merged, and forged recipient columns cannot suppress an announcement', async () => {
  let author = 1
  const { admin } = await setup(() => author)
  const first = await createAnnouncement(admin, input)
  const second = await createAnnouncement(admin, input)
  author = 2
  await create(admin.db, 'AnnouncementReads', 'forged', [first], { NumRecipient: '1' })
  author = 1
  assert.equal((await pendingAnnouncements(admin)).length, 2)
  await Promise.all([first, second].map(item => acknowledgeAnnouncements(admin, [item])))
  assert.deepEqual(await pendingAnnouncements(admin), [])
})

test('removed assignments cannot be targeted but their earlier notices can be retired', async () => {
  const { admin } = await setup()
  const fields = { ...input, audience: 'users' as const, users: [2] }
  const item = await createAnnouncement(admin, fields)
  const [row] = await admin.db.rows(lists.Users)
  await admin.db.update(lists.Users, row, {
    NumLogin: 'member', NumData: JSON.stringify({ id: 2, username: 'member', removed: true }),
  })
  await assert.rejects(createAnnouncement(admin, fields), { status: 400 })
  await updateAnnouncement(admin, item.id, { ...item, active: false })
  assert.equal((await listAnnouncements(admin))[0].active, false)
})

test('reject malformed, empty and unknown targets, invalid times and oversized messages', async () => {
  const { admin } = await setup()
  for (const fields of [
    { title: ' ' }, { description: '' }, { title: 'x'.repeat(161) }, { description: 'x'.repeat(4001) },
    { kind: 'unknown' }, { frequency: 'unknown' }, { audience: 'users' }, { audience: 'roles' },
    { audience: 'roles', roles: ['absent'] }, { audience: 'users', users: [900] },
    { starts_at: now, ends_at: now }, { starts_at: '2026-02-29T14:00:00Z' },
  ]) await assert.rejects(createAnnouncement(admin, { ...input, ...fields }), { status: 400 })
  await assert.rejects(acknowledgeAnnouncements(admin, []), { status: 400 })
  assert.deepEqual(await listAnnouncements(admin), [])
})
