import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPinia } from 'pinia'
import { usePublicationWaitStore } from './publicationWait.ts'

test('one notice remains until the last local action stops waiting', () => {
  const store = usePublicationWaitStore(createPinia())
  assert.equal(store.waiting, false)
  const first = store.begin()
  const second = store.begin()
  assert.equal(store.waiting, true)
  second()
  assert.equal(store.waiting, true)
  first()
  assert.equal(store.waiting, false)
})
