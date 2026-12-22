import assert from 'node:assert/strict'
import { test } from 'node:test'
import { server } from '../../test-support/sharepoint.ts'
import { createDemo } from '../demo/seed.ts'
import { segmentFavorites, setSegmentFavorite } from './favorites.ts'
import { groups, initializeGate, lists, schema } from './schema.ts'

test('segment favorites are editor-only and keep the first star first across sessions', async () => {
  const { db, user } = await createDemo()
  const spec = schema.find(list => list.title === lists.SegmentFavorites)!
  assert.equal(spec.ownItems, true)
  assert.deepEqual(spec.read, [])
  assert.deepEqual(spec.write, [groups.designer, groups.admin])
  const editor = { db, user: { ...user, is_staff: false, permissions: ['formats.edit'] } }
  const creator = { db, user: { ...editor.user, permissions: ['formats.create'] } }
  const operator = { db, user: { ...editor.user, permissions: ['formats.view', 'numbers.generate'] } }
  await assert.rejects(segmentFavorites(operator), { status: 403 })
  await assert.rejects(setSegmentFavorite(operator, 'date', true), { status: 403 })
  await assert.rejects(setSegmentFavorite(editor, 'invalid', true), { status: 400 })
  await assert.rejects(setSegmentFavorite(editor, 'date', 1), { status: 400 })
  assert.deepEqual(await setSegmentFavorite(editor, 'date', true), ['date'])
  assert.deepEqual(await setSegmentFavorite(creator, 'context', true), ['date', 'context'])
  assert.deepEqual(await setSegmentFavorite(editor, 'date', true), ['date', 'context'])
  assert.deepEqual(await setSegmentFavorite(editor, 'date', false), ['context'])
  assert.deepEqual(await setSegmentFavorite(editor, 'date', true), ['context', 'date'])
  assert.deepEqual(await segmentFavorites({ db, user }), ['context', 'date'])
  assert.deepEqual(await segmentFavorites({ db, user: { ...user, id: 2 } }), [])
  assert.deepEqual(await db.rows(lists.Favorites), [])
  const [row] = await db.rows(lists.SegmentFavorites)
  await db.update(lists.SegmentFavorites, row, { AuthorId: 2 })
  await assert.rejects(segmentFavorites(editor), { status: 403 })
  await assert.rejects(setSegmentFavorite(editor, 'date', false), { status: 403 })
})

test('concurrent segment changes share one private row and merge over REST', async () => {
  const { db } = server()
  await initializeGate(db)
  const session = { ...await createDemo(), db }
  await Promise.all(['sequence', 'random'].map(kind => setSegmentFavorite(session, kind, true)))
  assert.equal((await db.rows(lists.SegmentFavorites)).length, 1)
  assert.deepEqual((await segmentFavorites(session)).sort(), ['random', 'sequence'])
  await Promise.all([setSegmentFavorite(session, 'date', true), setSegmentFavorite(session, 'random', false)])
  assert.deepEqual(await segmentFavorites(session), ['sequence', 'date'])
})
