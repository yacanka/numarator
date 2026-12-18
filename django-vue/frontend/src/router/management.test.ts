import assert from 'node:assert/strict'
import { test } from 'node:test'
import { managementLink, visibleTabs } from './management.ts'

test('management only restores permitted tabs and rejects unknown stored values', () => {
  const all = () => true
  assert.deepEqual(visibleTabs(all).map(tab => tab.label), ['Formatlar', 'Durumlar', 'Kategoriler'])
  assert.equal(managementLink(all, null), '/formats')
  assert.equal(managementLink(all, 'Categories'), '/categories')
  assert.equal(managementLink(all, '/other'), '/formats')
  assert.equal(managementLink(p => p === 'formats.view', 'Statuses'), '/formats')
  assert.equal(managementLink(p => p === 'categories.view', 'Formats'), '/statuses')
  assert.equal(managementLink(() => false, 'Formats'), undefined)
})
