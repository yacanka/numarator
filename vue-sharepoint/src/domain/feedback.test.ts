import assert from 'node:assert/strict'
import { test } from 'node:test'
import { server } from '../../test-support/sharepoint.ts'
import { createDemo } from '../demo/seed.ts'
import { lists } from './schema.ts'
import * as feedback from './feedback.ts'

async function setup() {
  let author = 2
  const { db } = server('owner', () => author)
  const { user } = await createDemo()
  const as = (id: number) => {
    author = id
    return { db, user: { ...user, id, username: 'member' + id, is_staff: id === 1 || id === 4, is_superuser: id === 1 } }
  }
  await db.create(lists.Users, { Title: 'Member', NumLogin: 'member2', NumKey: '2' })
  return { db, as }
}

test('feedback is private to the sender and site owners, with no app-admin access', async () => {
  const { as } = await setup()
  const sender = as(2)
  for (const bad of ['', ' ', 'x'.repeat(2001), null]) {
    await assert.rejects(feedback.create(sender, 'bug', bad as string), { status: 400 })
  }
  await assert.rejects(feedback.create(sender, 'constructor' as any, 'abc'), { status: 400 })
  await feedback.create(sender, 'bug', '  <b>İleti</b> ')
  const [mine] = (await feedback.list(sender, 1)).results
  assert.equal(mine.message, '<b>İleti</b>')
  assert.equal((await feedback.list(as(3), 1)).count, 0)
  const admin = as(4)
  for (const denied of [
    feedback.create(admin, 'bug', 'abc'), feedback.list(admin, 1), feedback.pending(admin),
    feedback.acknowledge(admin, {} as any), feedback.create(as(1), 'bug', 'abc'), feedback.pending(as(1)),
  ]) await assert.rejects(denied, { status: 403 })
  for (const s of [sender, admin]) {
    await assert.rejects(feedback.unreadCount(s), { status: 403 })
    await assert.rejects(feedback.markRead(s, mine), { status: 403 })
    await assert.rejects(feedback.reply(s, mine, 'thanks'), { status: 403 })
    await assert.rejects(feedback.remove(s, mine), { status: 403 })
  }
  assert.deepEqual((await feedback.list(as(1), 1)).results, [mine])
})

test('forged submission fields cannot impersonate an owner or produce pending replies', async () => {
  const { db, as } = await setup()
  const forged = { id: 'a', code: 'resolved', created_at: db.now().toISOString() }
  await db.create(lists.Feedback, {
    Title: 'fake', NumKey: 'fake', NumStatus: 'read', NumReplies: JSON.stringify([forged]),
    NumData: JSON.stringify({ kind: 'bug', message: 'text', username: 'owner', read: true, replies: [forged] }),
  })
  assert.deepEqual(await feedback.pending(as(2)), [])
  const owner = as(1)
  assert.equal(await feedback.unreadCount(owner), 1)
  const [item] = (await feedback.list(owner, 1)).results
  assert.equal(item.username, 'member2')
  assert.equal(item.read, false)
  assert.deepEqual(item.replies, [])
  await feedback.markRead(owner, item)
  assert.equal(await feedback.unreadCount(owner), 0)
  assert.deepEqual(await feedback.pending(as(2)), [])
})

test('a promoted owner can erase an earlier submission but a forged deletion cannot hide a message', async () => {
  const { db, as } = await setup()
  await db.create(lists.Feedback, {
    Title: 'fake', NumKey: '1', NumStatus: 'deleted', NumData: JSON.stringify({ kind: 'bug', message: 'text' }),
  })
  const promoted = as(2)
  promoted.user.is_staff = promoted.user.is_superuser = true
  const [item] = (await feedback.list(promoted, 1)).results
  assert.equal(item.message, 'text')
  await feedback.remove(promoted, item)
  assert.equal(await feedback.unreadCount(as(1)), 0)
  assert.equal((await feedback.list(as(2), 1)).count, 0)
})

test('feedback responses are ordered, acknowledged per sender and wiped on removal', async () => {
  const { db, as } = await setup()
  await feedback.create(as(2), 'complaint', 'confidential')
  const owner = as(1)
  const [original] = (await feedback.list(owner, 1)).results
  await assert.rejects(feedback.reply(owner, original, 'custom' as any), { status: 400 })
  await feedback.reply(owner, original, 'thanks')
  assert.equal(await feedback.unreadCount(owner), 0)
  await assert.rejects(feedback.remove(owner, original), { status: 409 })
  await feedback.reply(owner, (await feedback.list(owner, 1)).results[0], 'review')
  const replies = await feedback.pending(as(2))
  assert.deepEqual(replies.map(r => r.code), ['thanks', 'review'])
  assert.deepEqual(await feedback.pending(as(3)), [])
  await assert.rejects(feedback.acknowledge(as(3), replies[0]), { status: 404 })
  await feedback.acknowledge(as(2), replies[0])
  await feedback.acknowledge(as(2), replies[0])
  assert.equal((await db.rows(lists.FeedbackReads)).length, 1)
  assert.deepEqual(await feedback.pending(as(2)), [replies[1]])
  const [latest] = (await feedback.list(as(1), 1)).results
  await feedback.remove(owner, latest)
  assert.equal((await feedback.list(owner, 1)).count, 0)
  assert.equal((await feedback.list(as(2), 1)).count, 0)
  assert.deepEqual(await feedback.pending(as(2)), [])
  await assert.rejects(feedback.acknowledge(as(2), replies[1]), { status: 404 })
  await assert.rejects(feedback.reply(as(1), latest, 'seen'), { status: 404 })
  assert.doesNotMatch(JSON.stringify(await db.rows(lists.Feedback)), /confidential|thanks|review/)
  assert.deepEqual(await db.rows(lists.AuditLogs), [])
})

test('concurrent owner edits cannot overwrite one another, and pagination follows newest first', async () => {
  const { as } = await setup()
  for (let i = 1; i <= 21; i++) await feedback.create(as(2), 'suggestion', String(i))
  const owner = as(1)
  await assert.rejects(feedback.list(owner, 0), { status: 400 })
  const first = await feedback.list(owner, 1)
  assert.equal(first.count, 21)
  assert.equal(first.results.length, 20)
  assert.equal(first.results[0].message, '21')
  assert.equal((await feedback.list(owner, 2)).results[0].message, '1')
  assert.deepEqual((await feedback.list(owner, 3)).results, [])
  const results = await Promise.allSettled([
    feedback.reply(owner, first.results[0], 'thanks'), feedback.remove(owner, first.results[0]),
  ])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(results.find(r => r.status === 'rejected')?.reason.status, 409)
})
