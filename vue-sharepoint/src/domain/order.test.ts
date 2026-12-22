import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDemo } from '../demo/seed.ts'
import { formatList, reorderFormats, saveFormat } from './catalog.ts'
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

test('a cross-page move only appears once the complete catalog is published, even after recovery', async t => {
  const s = await createDemo()
  const [first] = await ids(s)
  const before = [first]
  for (let i = 0; i < 102; i++) {
    const copy = await saveFormat(s, 'create', undefined, {
      code: 'R' + i, name: 'R' + i, status: 'active', segments_config: [{ type: 'sequence', order: 0, config: {} }],
    })
    before.push(copy!.id)
  }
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
