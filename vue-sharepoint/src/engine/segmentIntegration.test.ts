import assert from 'node:assert/strict'
import { test } from 'node:test'
import { format } from '../../test-support/fixtures.ts'
import { renderNumber, validateFormat } from './index.ts'
import type { DocumentFormat, SegmentConfig } from '../types/index.ts'

const now = new Date('2025-01-01T00:00:00Z')
const definition = (...segments_config: SegmentConfig[]): DocumentFormat =>
  ({ ...format() as DocumentFormat, segments_config })
const context: SegmentConfig = {
  type: 'context', order: 1, config: { key: 'code', min_length: 2, max_length: 3, char_types: ['alpha'] },
}

test('new context rules validate the original uppercased value, without legacy truncation', () => {
  const fmt = definition(context)
  validateFormat(fmt)
  assert.equal(renderNumber(fmt, { code: 'aß' }, '', 1n, now), 'ASS')
  for (const code of ['A', 'aaß', '123', '    ']) {
    assert.throws(() => renderNumber(fmt, { code }, '', 1n, now))
    assert.throws(() => renderNumber(fmt, { code }, '', 1n, now, true))
  }
  const repeated = definition(context, { ...context, config: { key: 'code', pattern: 'A[BC]' } })
  assert.throws(() => renderNumber(repeated, { code: 'AZ' }, '', 1n, now))
  assert.equal(renderNumber(repeated, { code: 'ac' }, '', 1n, now), 'ACAC')
})

test('incompatible defaults and patterns cannot be saved or generated', () => {
  for (const segment of [
    { ...context, config: { ...context.config, default: 'long' } },
    { ...context, config: { ...context.config, pattern: '[0-9]{2}' } },
    { type: 'random' as const, order: 0, config: { length: 5, pattern: '[A-Z]{6}' } },
  ]) {
    assert.throws(() => validateFormat(definition(segment)))
    assert.throws(() => renderNumber(definition(segment), { code: 'AB' }, '', 1n, now))
  }
})

test('random generation and preview satisfy simultaneous length, class and template constraints', () => {
  const fmt = definition({
    type: 'random', order: 0,
    config: { length: 6, char_types: ['hex'], pattern: '[A-Z]{2}[0-9]{4}' },
  })
  validateFormat(fmt)
  for (const preview of [true, false]) {
    assert.match(renderNumber(fmt, {}, '', 1n, now, preview), /^[A-F]{2}[0-9]{4}$/)
  }
})
