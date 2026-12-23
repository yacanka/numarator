import assert from 'node:assert/strict'
import { test } from 'node:test'
import { format } from '../../test-support/fixtures.ts'
import type { DocumentFormat, ResetPeriod, SegmentConfig, SegmentType } from '../types/index.ts'
import { dateValues, periodHint, periodKey, periodStart, renderNumber, segmentTypes, validateFormat } from './index.ts'

const now = new Date('2024-12-29T21:00:00Z')
const segment = (type: SegmentType, config: Record<string, unknown> = {}, order = 0): SegmentConfig =>
  ({ type, config, order })
const definition = (...segments_config: SegmentConfig[]): DocumentFormat =>
  ({ ...format() as DocumentFormat, segments_config, sequence_start: 7, sequence_step: 2 })
const sequence = segment('sequence')
const options = [{ label: 'Muhasebe', code: 'MH' }, { label: 'İnsan Kaynakları', code: 'IK' }]
const select = segment('select', { key: 'unit', options })

test('optional segment guidance is bounded and never changes a number', () => {
  const field = { ...select, description: 'ü'.repeat(200) }
  validateFormat(definition(field))
  assert.equal(renderNumber(definition(field), { unit: 'MH' }, '', 1n, now), 'MH')
  for (const description of ['a'.repeat(201), null, {}]) {
    assert.throws(() => validateFormat(definition({ ...field, description })), /açıklama/)
  }
})

test('Istanbul calendar and ISO week years use local midnight on both sides of the new year', () => {
  assert.deepEqual(dateValues(now), {
    YYYY: '2024', YY: '24', MM: '12', DD: '30', YYYYMMDD: '20241230', DDMMYYYY: '30122024',
    YYYYMM: '202412', Q: '4', WW: '01', IYYY: '2025', IYYYWW: '202501',
  })
  const before = new Date(now.getTime() - 1)
  assert.equal(periodKey(before, 'weekly'), '2024-W52')
  assert.equal(periodKey(now, 'weekly'), '2025-W01')
  assert.equal(periodKey(new Date('2025-01-05T20:59:59Z'), 'weekly'), '2025-W01')
  assert.equal(periodKey(new Date('2025-01-05T21:00:00Z'), 'weekly'), '2025-W02')
  assert.equal(periodKey(new Date('2021-01-01'), 'weekly'), '2020-W53')
  assert.equal(periodKey(new Date('2024-02-28T21:00:00Z'), 'daily'), '20240229')
  assert.throws(() => dateValues(new Date(NaN)), /tarih/)
  assert.equal(now.toISOString(), '2024-12-29T21:00:00.000Z')
})

test('all reset keys and inclusive start instants agree at a quarter boundary', () => {
  const april = new Date('2025-03-31T21:00:00.000Z')
  const cases: [ResetPeriod, string, string | null][] = [
    ['never', 'ALL', null],
    ['daily', '20250401', '2025-03-31T21:00:00.000Z'],
    ['weekly', '2025-W14', '2025-03-30T21:00:00.000Z'],
    ['monthly', '202504', '2025-03-31T21:00:00.000Z'],
    ['quarterly', '2025-Q2', '2025-03-31T21:00:00.000Z'],
    ['yearly', '2025', '2024-12-31T21:00:00.000Z'],
  ]
  for (const [period, key, expectedStart] of cases) {
    assert.equal(periodKey(april, period), key)
    const start = periodStart(april, period)
    assert.equal(start?.toISOString() ?? null, expectedStart)
    if (start) {
      assert.equal(periodKey(start, period), key)
      assert.notEqual(periodKey(new Date(start.getTime() - 1), period), key)
    }
  }
  const summer = new Date('2015-07-01T18:15:00Z')
  assert.equal(periodStart(summer, 'yearly')?.toISOString(), '2014-12-31T22:00:00.000Z')
})

test('reset validation requires enough calendar information only when there is a sequence', () => {
  const cases: [ResetPeriod, string[], string[]][] = [
    ['daily', ['YYYYMMDD'], ['YYYYMM']],
    ['daily', ['YY', 'MM', 'DD'], ['MM', 'DD']],
    ['weekly', ['IYYYWW'], ['YYYY', 'WW']],
    ['weekly', ['IYYY', 'WW'], ['IYYY']],
    ['weekly', ['DDMMYYYY'], ['WW']],
    ['monthly', ['YYYYMM'], ['YYYY']],
    ['quarterly', ['YYYY', 'Q'], ['Q']],
    ['quarterly', ['YY', 'MM'], ['YY']],
    ['yearly', ['YY'], ['IYYY']],
  ]
  for (const [period, valid, invalid] of cases) {
    const withDates = (dates: string[]) => ({
      ...definition(...dates.map(format => segment('date', { format })), sequence),
      sequence_reset_period: period,
    })
    validateFormat(withDates(valid))
    const incomplete = withDates(invalid)
    const hint = periodHint(incomplete.segments_config, period)
    assert.ok(hint)
    assert.throws(() => validateFormat(incomplete), { message: hint })
    assert.throws(() => renderNumber(incomplete, {}, '', 1n, now), { message: hint })
    validateFormat({ ...definition(segment('random')), sequence_reset_period: period })
  }
})

test('all nine segment types are described and rendered in stable order without mutating inputs', t => {
  const segments = [
    segment('sequence', { padding: 3 }, 5), segment('static', { value: 'DOC' }),
    segment('date', { format: 'IYYYWW' }, 1), segment('separator', {}, 1),
    { ...select, order: 2 }, segment('user_code', {}, 3),
    segment('context', { key: 'dept', max_length: 2 }, 4),
    segment('random', { char_type: 'numeric', length: 2 }, 6), segment('checksum', {}, 7),
  ]
  assert.deepEqual(segmentTypes.map(item => item.type).sort(), segments.map(item => item.type).sort())
  assert.ok(segmentTypes.every(item => item.label && item.icon && item.description))
  const fmt = definition(...segments)
  const context = { unit: 'MH', dept: 'fin', user_code: 'forged', sequence_value: 1 }
  const snapshot = structuredClone({ fmt, context })
  let calls = 0
  t.mock.method(globalThis.crypto, 'getRandomValues', (bytes: Uint8Array) => {
    bytes.set(calls++ === 0 ? [255, 11] : [22, 23])
    return bytes
  })
  // Discard byte 255. The digits in 202501 and 00912 sum to 22, giving check digit 8.
  assert.equal(renderNumber(fmt, context, 'Ada.S', 9n, now), 'DOC202501-MHAda.SFI009128')
  assert.equal(calls, 2)
  assert.deepEqual({ fmt, context }, snapshot)
})

test('preview uses the format start, field keys for missing inputs and the actual username', () => {
  const fmt = definition({ ...select, label: 'Birim' }, segment('separator'), segment('user_code'),
    segment('context', { key: 'dept' }), { ...segment('context', { key: 'city', default: 'ist' }), label: 'Şehir' },
    segment('sequence', { start: 5 }))
  assert.equal(renderNumber(fmt, {}, '', 999n, now, true), '[UNIT]-[KULLANICI][DEPT][CITY]0007')
  assert.equal(renderNumber(fmt, { unit: 'IK', dept: 'a' }, 'i:0#.w|DOMAIN\\Ada.S', 999n, now), 'IK-Ada.SAIST0999')
  const context = { unit: 'IK', user_code: 'forged', dept: 'a' }
  assert.equal(renderNumber(fmt, context, 'Ada.S', 999n, now, true), 'IK-Ada.SA[CITY]0007')
  assert.equal(renderNumber(fmt, context, 'Ada.S', 999n, now), 'IK-Ada.SAIST0999')
  assert.throws(() => renderNumber(fmt, context, '', 1n, now), /Kullanıcı adı/)
  for (const unit of [1, 'Muhasebe', 'mh', '']) {
    assert.throws(() => renderNumber(fmt, { ...context, unit }, 'Ada.S', 1n, now), /seçenek/)
  }
  assert.throws(() => renderNumber(fmt, {}, 'Ada.S', 1n, now), /seçenek/)
  assert.throws(() => renderNumber(fmt, { unit: 'mh' }, 'Ada.S', 1n, now, true), /seçenek/)
})

test('context values must be own properties and plain scalars; truncation uses Unicode characters', () => {
  const fmt = definition(segment('context', { key: 'text', max_length: 2 }))
  for (const context of [{}, { text: '   ' }, Object.create({ text: 'inherited' })]) {
    assert.throws(() => renderNumber(fmt, context, '', 1n, now), /doldurun/)
  }
  for (const text of [[], {}, NaN, Infinity, null]) {
    assert.throws(() => renderNumber(fmt, { text }, '', 1n, now), /Alan değerleri/)
  }
  assert.equal(renderNumber(fmt, { text: '🚲iX' }, '', 1n, now), '🚲I')
  assert.equal(renderNumber(fmt, { text: 0 }, '', 1n, now), '0')
  assert.equal(renderNumber(fmt, { text: false }, '', 1n, now), 'FA')
})

test('sequence padding never truncates or rounds a 64-bit counter', () => {
  const fmt = definition(sequence)
  assert.equal(renderNumber(fmt, {}, '', 0n, now), '0000')
  assert.equal(renderNumber(fmt, {}, '', 9_223_372_036_854_775_807n, now), '9223372036854775807')
  for (const value of [-1n, 9_223_372_036_854_775_808n]) {
    assert.throws(() => renderNumber(fmt, {}, '', value, now), /aralığın/)
  }
})

test('each checksum uses just the digits to its left, including preceding check digits', () => {
  const cases = [
    ['luhn', 'INV-7992739871', '3'], ['mod11', '6', 'X'], ['mod11', '0', '0'],
    ['mod11', '1234567', '4'], ['mod10', 'AB-123', '4'], ['simple', '123', '6'],
    ['luhn', 'DOC', '0'], ['simple', '٣۴５', '2'],
  ]
  for (const [algorithm, value, expected] of cases) {
    const fmt = definition(segment('static', { value }), segment('checksum', { algorithm }))
    assert.equal(renderNumber(fmt, {}, '', 1n, now), value + expected, algorithm)
  }
  const double = definition(segment('static', { value: '1' }), segment('checksum'), segment('checksum'))
  assert.equal(renderNumber(double, {}, '', 1n, now), '190')
})

test('random output respects alphabet and length with real Web Crypto', () => {
  for (const [char_type, pattern] of Object.entries({
    numeric: /^\d{20}$/, alpha: /^[A-Z]{20}$/, alphanumeric: /^[A-Z0-9]{20}$/, hex: /^[0-9A-F]{20}$/,
  })) {
    const fmt = definition(segment('random', { char_type, length: 20 }))
    assert.match(renderNumber(fmt, {}, '', 1n, now), pattern)
  }
})

test('format metadata, counters and segment boundaries are checked before a save', () => {
  const fmt = definition(sequence)
  validateFormat({ ...fmt, sequence_start: 0, sequence_step: 2_147_483_647 })
  validateFormat(definition(...Array(20).fill(sequence)))
  validateFormat(definition(segment('static', { value: '🚲'.repeat(50) })))
  for (const change of [
    { code: 'A-B' }, { code: 'INV'.repeat(17) }, { name: ' ' }, { name: 'A'.repeat(101) },
    { status: 'other' }, { example_output: 'A'.repeat(201) }, { sequence_start: -1 }, { sequence_start: 1.1 },
    { sequence_step: 0 }, { sequence_step: 2_147_483_648 }, { sequence_reset_period: 'other' },
    { segments_config: [] }, { segments_config: Array(21).fill(sequence) }, { segments_config: [null] },
    { segments_config: [{ ...sequence, config: [] }] }, { segments_config: [{ ...sequence, order: 0.1 }] },
    { segments_config: [{ ...sequence, label: 'A'.repeat(101) }] },
  ]) {
    assert.throws(() => validateFormat({ ...fmt, ...change } as DocumentFormat))
  }
  for (const invalid of [
    segment('static'), segment('static', { value: 'A'.repeat(51) }), segment('date', { format: 'HY' }),
    segment('sequence', { padding: 21 }), segment('sequence', { step: 0 }), segment('sequence', { start: -1 }),
    segment('random', { length: 0 }), segment('random', { char_type: 'constructor' }),
    segment('checksum', { algorithm: 'mod9' }), segment('separator', { value: '!' }),
    segment('context', { key: ' ' }), segment('context', { key: 'unit', max_length: true }),
    segment('context', { key: '__proto__' }), segment('user_code', { key: 'other' }),
    segment('yearly_sequence' as SegmentType),
  ]) {
    assert.throws(() => validateFormat(definition(invalid)), Error, JSON.stringify(invalid))
  }
})

test('selection codes, options and key ownership are checked in either segment order', () => {
  const field = segment('context', { key: 'unit' })
  validateFormat(definition(field, field))
  for (const combination of [[select, select], [field, select], [select, field]]) {
    assert.throws(() => validateFormat(definition(...combination)), /aynı olamaz/)
  }
  for (const key of ['constructor', 'prototype', 'user_code', '_bad', 'bad key', 'A'.repeat(51)]) {
    assert.throws(() => validateFormat(definition(segment('select', { key, options }))), /anahtarı/)
  }
  const maxOptions = Array.from({ length: 100 }, (_, index) => ({ label: 'A', code: String(index) }))
  validateFormat(definition(segment('select', { key: 'unit', options: maxOptions })))
  for (const invalid of [
    [], [...options, ...options], [...maxOptions, ...options], [{ label: ' ', code: 'A' }],
    [{ label: 'A', code: 'a/b' }], [{ label: 'A', code: 'A'.repeat(21) }], [{ ...options[0], order: 2 }],
  ]) {
    assert.throws(() => validateFormat(definition(segment('select', { key: 'unit', options: invalid }))))
  }
})

test('output length and full-pattern validation apply to generated numbers only', () => {
  const fmt = definition(segment('context', { key: 'text', max_length: 201, default: '' }))
  assert.equal(renderNumber(fmt, { text: '🚲'.repeat(200) }, '', 1n, now), '🚲'.repeat(200))
  for (const text of ['', '  ', 'A'.repeat(201)]) {
    assert.throws(() => renderNumber(fmt, { text }, '', 1n, now), /200 karakter/)
  }
  const invoice = { ...definition(segment('static', { value: 'INV-' }), sequence), validation_regex: '^(INV|DOC)-\\d{4}$' }
  assert.equal(renderNumber(invoice, {}, '', 9n, now), 'INV-0009')
  assert.throws(() => renderNumber(invoice, {}, '', 10000n, now), /eşleşmiyor/)
  const exact = { ...invoice, validation_regex: 'INV|\\d{4}' }
  assert.throws(() => renderNumber(exact, {}, '', 9n, now), /eşleşmiyor/)
  assert.equal(renderNumber(exact, {}, '', 9n, now, true), 'INV-0007')
  for (const validation_regex of ['[', 'A)|(?:B', 'X'.repeat(501), '(a+)+', '(A|AA)*', '(.)\\1', 'a+'.repeat(10)]) {
    assert.throws(() => validateFormat({ ...fmt, validation_regex }), /desen/)
  }
})
