import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDemo } from '../demo/seed.ts'
import { readBatchSize, type Store } from '../sharepoint/store.ts'
import { formatList, reorderFormats, saveFormat } from './catalog.ts'
import { displayOrders, validDisplayOrder } from './formatOrder.ts'
import { setFavorite } from './favorites.ts'
import { checkIntegrity } from './integrity.ts'
import { gate, recover } from './publication.ts'
import { lists, type Session } from './schema.ts'

async function ids(s: Session, production?: number) {
  return (await formatList(s, { production })).data.map(item => item.id)
}

test('new formats append, manual order is shared and favorites remain personal', async () => {
  const s = await createDemo()
  const [first] = await ids(s)
  const add = (code: string) => saveFormat(s, 'create', undefined, {
    code, name: code, status: 'active', segments_config: [{ type: 'sequence', order: 0, config: {} }],
  })
  const second = (await add('B'))!.id
  const third = (await add('C'))!.id
  const before = [first, second, third]
  assert.deepEqual(await ids(s), before)
  const after = before.slice().reverse()
  await reorderFormats(s, { expected_ids: before, ids: after })
  assert.deepEqual(await ids(s), after)
  await setFavorite(s, first, true)
  await setFavorite(s, second, true)
  assert.deepEqual(await ids(s, 1), [second, first, third])
  assert.deepEqual(await ids({ ...s, user: { ...s.user, id: 2 } }, 1), after)
  await setFavorite(s, first, false)
  assert.deepEqual(await ids(s, 1), [second, third, first])
  await saveFormat(s, 'edit', third, { name: 'C2' })
  const fourth = (await add('D'))!.id
  assert.deepEqual(await ids(s), [...after, fourth])
  await checkIntegrity(s.db)
})

test('reject stale, incomplete, duplicate and unauthorized reorders', async () => {
  const s = await createDemo()
  await saveFormat(s, 'duplicate', (await ids(s))[0])
  const before = await ids(s)
  const input = { expected_ids: before, ids: before.slice().reverse() }
  const viewer = { ...s, user: { ...s.user, is_staff: false, is_superuser: false, permissions: ['formats.view'] } }
  await assert.rejects(reorderFormats(viewer, input), { status: 403 })
  await assert.rejects(reorderFormats(s, { ...input, ids: [before[0]] }), { status: 400 })
  await assert.rejects(reorderFormats(s, { ...input, ids: [before[1], before[1]] }), { status: 400 })
  await assert.rejects(reorderFormats(s, { ...input, expected_ids: input.ids }), { status: 409 })
  assert.deepEqual(await ids(s), before)
})

async function largeCatalog(count: number) {
  const s = await createDemo()
  const [first] = await ids(s)
  const before = [first]
  for (let i = 1; i < count; i++) {
    const copy = await saveFormat(s, 'create', undefined, {
      code: 'R' + i, name: 'R' + i, status: 'active', segments_config: [{ type: 'sequence', order: 0, config: {} }],
    })
    before.push(copy!.id)
  }
  return { s, before }
}

test('a cross-page move only appears once the complete catalog is published, even after recovery', async t => {
  const { s, before } = await largeCatalog(103)
  const after = [before.at(-1)!, ...before.slice(0, -1)]
  const update = s.db.update.bind(s.db)
  let pause = true
  t.mock.method(s.db, 'update', async (...args: Parameters<typeof update>) => {
    const saved = await update(...args)
    if (pause && args[0] === lists.Formats && saved.NumPending) {
      pause = false
      throw new Error('Interrupted')
    }
    return saved
  })
  await assert.rejects(reorderFormats(s, { expected_ids: before, ids: after }), /Interrupted/)
  const page = async (page: number) => (await formatList(s, { page_size: 100, page, production: 1 })).data.map(f => f.id)
  assert.deepEqual(await page(1), before.slice(0, 100))
  await recover(s, await gate(s.db))
  assert.deepEqual([...await page(1), ...await page(2)], after)
  await checkIntegrity(s.db)
})

test('one long move writes only the moved format, including in a gap between consecutive ranks', async t => {
  const { s, before } = await largeCatalog(500)
  const update = s.db.update.bind(s.db)
  const written: string[] = []
  t.mock.method(s.db, 'update', async (...args: Parameters<typeof update>) => {
    if (args[0] === lists.Formats) written.push(args[1].NumKey)
    return update(...args)
  })
  for (const destination of [0, 200, 499]) {
    const after = before.slice()
    const [item] = after.splice(destination === 499 ? 0 : 499, 1)
    after.splice(destination, 0, item)
    await reorderFormats(s, { expected_ids: before, ids: after })
    assert.deepEqual(written.splice(0), [item, item]) // stage and compact
    const pages = await Promise.all([1, 2, 3, 4, 5].map(page => formatList(s, { page, page_size: 100 })))
    assert.deepEqual(pages.flatMap(page => page.data.map(format => format.id)), after)
    before.splice(0, before.length, ...after)
  }
})

test('large reversals use bounded fresh reads for every publication phase and recover across transfers', async t => {
  const { s, before } = await largeCatalog(125)
  const after = before.slice().reverse()
  const batches: string[][] = []
  const db: Store = s.db
  db.lookupMany = async (table, field, keys) => {
    assert.equal(table, lists.Formats)
    assert.equal(field, 'NumKey')
    assert.ok(keys.length <= readBatchSize)
    batches.push(keys)
    return new Map((await db.rows(table)).filter(r => keys.includes(r.NumKey)).map(r => [r.NumKey, r]))
  }
  const update = db.update.bind(db)
  let staged = 0
  t.mock.method(db, 'update', async (...args: Parameters<typeof update>) => {
    const saved = await update(...args)
    if (args[0] === lists.Formats && saved.NumPending && ++staged === 105) throw new Error('Interrupted')
    return saved
  })
  await assert.rejects(reorderFormats(s, { expected_ids: before, ids: after }), /Interrupted/)
  assert.deepEqual(await ids(s), before.slice(0, 20))
  await recover(s, await gate(db))
  const pages = await Promise.all([1, 2].map(page => formatList(s, { page, page_size: 100 })))
  assert.deepEqual(pages.flatMap(page => page.data.map(format => format.id)), after)
  assert.ok(batches.flat().length >= 4 * (before.length - 1))
  await checkIntegrity(db)
})

test('batched preflight checks both the identity and ETag before staging', async () => {
  const { s, before } = await largeCatalog(3)
  const db: Store = s.db
  for (const stale of [{ Id: 99 }, { etag: '"99"' }]) {
    db.lookupMany = async (table, field, keys) => new Map((await db.rows(table))
      .map(row => [row.NumKey, row.NumKey === keys[0] ? { ...row, ...stale } : row]))
    await assert.rejects(reorderFormats(s, { expected_ids: before, ids: before.slice().reverse() }), { status: 409 })
    assert.deepEqual(await ids(s), before)
    assert.ok(!(await gate(db)).NumPending)
  }
})

test('repeated moves into the same gap rebalance locally without rounding collisions', () => {
  let ranks = displayOrders([0, 0, 0, 0, 0, 0]) // legacy catalog
  const [first] = ranks
  const last = ranks.at(-1)
  for (let i = 0; i < 100; i++) {
    ranks.splice(2, 0, ranks.splice(4, 1)[0])
    ranks = displayOrders(ranks)
    assert.equal(ranks[0], first)
    assert.equal(ranks.at(-1), last)
    assert.ok(ranks.every((rank, index) => validDisplayOrder(rank) && (!index || ranks[index - 1] < rank)))
  }
  for (const invalid of [null, '1', Number.NaN, Infinity, -1, 0, Number.EPSILON, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(validDisplayOrder(invalid), false)
  }
})
