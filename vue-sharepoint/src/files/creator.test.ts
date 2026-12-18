import assert from 'node:assert/strict'
import { test } from 'node:test'
import { creatorName } from './creator.ts'

test('creator labels omit claims providers and account domains only for display', () => {
  assert.equal(creatorName('i:0#.w|FIRMA\\member'), 'member')
  assert.equal(creatorName('FIRMA\\member'), 'member')
  assert.equal(creatorName('i:0#.f|membership|member@example.test'), 'member')
  assert.equal(creatorName('düz.ad'), 'düz.ad')
  assert.equal(creatorName('ad|soyad'), 'ad|soyad')
  assert.equal(creatorName(null), null)
})
