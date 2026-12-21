import assert from 'node:assert/strict'
import { test } from 'node:test'
import { managementLink, visibleTabs } from './management.ts'

test('generation alone never opens management, including a previously selected tab', () => {
  const grants = new Set(['numbers.generate', 'formats.view', 'categories.view', 'documents.view',
    'numbers.status', 'numbers.cancel', 'documents.export', 'files.upload', 'dashboard.view'])
  const can = (permission: string) => grants.has(permission)
  assert.deepEqual(visibleTabs(can), [])
  assert.equal(managementLink(can, 'Formats'), undefined)
  assert.equal(managementLink(can, 'Categories'), undefined)
  grants.add('categories.manage')
  assert.deepEqual(visibleTabs(can).map(tab => tab.name), ['Statuses', 'Categories'])
  grants.delete('categories.manage')
  grants.add('numbers.bulk_generate')
  assert.equal(managementLink(can, 'Formats'), '/formats')
  grants.delete('numbers.bulk_generate')
  grants.add('formats.edit')
  assert.equal(managementLink(can, null), '/formats')
})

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
