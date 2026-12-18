import { test } from 'node:test'
import assert from 'node:assert/strict'
import { displayModeKey } from './host.ts'

test('only SharePoint administrators have a site- and account-specific display preference', () => {
  const owner = { id: 25, is_staff: true }
  const site = 'https://example.test/sites/first'
  const key = displayModeKey(site, owner)
  assert.ok(key)
  assert.notEqual(key, displayModeKey(site, { ...owner, id: 26 }))
  assert.notEqual(key, displayModeKey('https://example.test/sites/second', owner))
  assert.equal(displayModeKey(site, { ...owner, is_staff: false }), null)
  assert.equal(displayModeKey(site, null), null)
  assert.equal(displayModeKey(undefined, owner), null)
})
