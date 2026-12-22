import assert from 'node:assert/strict'
import { test } from 'node:test'
import { charTypeOptions, acceptsInput, hasRules, ruleError, sampleRandom, valueError } from './segmentRules.ts'

test('typing accepts incomplete input and validates the uppercased Unicode code points', () => {
  const config = { min_length: 3, max_length: 4, char_types: ['alpha', 'turkish', 'numeric', 'custom'], custom_chars: '_🚲' }
  assert.equal(ruleError('context', config), '')
  for (const text of ['', 'a']) {
    assert.equal(acceptsInput(config, text), true)
    assert.ok(valueError(config, text))
  }
  for (const text of ['öç9', 'ş_i🚲', 'üğış', 'Iß']) {
    assert.equal(acceptsInput(config, text), true)
    assert.equal(valueError(config, text), '')
  }
  for (const text of ['abcß', 'Ö-1', 'ABC ', 'ab\n']) {
    assert.equal(acceptsInput(config, text), false)
    assert.ok(valueError(config, text))
  }
  assert.equal(valueError({ char_types: [] }, 'a+🚲 ü'), '')
  assert.equal(valueError({ char_types: ['space', 'special'] }, ' !.'), '')
  assert.equal(valueError({ char_types: ['hex'] }, 'af01'), '')
  assert.ok(valueError({ char_types: ['hex'] }, 'G'))
})

test('new definitions validate their boundaries and declared defaults before saving', () => {
  for (const invalid of [
    { min_length: 0 }, { min_length: 11 }, { min_length: 1.5 }, { min_length: true },
    { min_length: 2, max_length: 1 }, { min_length: 1, max_length: 21 },
    { char_types: 'alpha' }, { char_types: ['constructor'] }, { char_types: ['alpha', 'alpha'] },
    { char_types: ['custom'] }, { custom_chars: 'a' }, { custom_chars: 'A'.repeat(65) },
    { custom_chars: '\n' }, { char_types: ['space'] }, { pattern: ' {2}A{0,1}', max_length: 2 },
    { min_length: 1, default: null }, { pattern: 'AB', default: 'AC' }, { min_length: 2, default: 'A' },
    { char_types: ['numeric'], default: 'A1' }, { char_types: [], default: ' ' },
  ]) assert.ok(ruleError('context', invalid), JSON.stringify(invalid))
  assert.equal(ruleError('context', { min_length: 1, max_length: 20, default: 'B'.repeat(20) }), '')
  assert.equal(ruleError('context', { pattern: 'AB', default: 'ab' }), '')
  assert.equal(ruleError('context', { custom_chars: '🚲'.repeat(64) }), '')
})

test('segment patterns reject unsupported or ambiguous syntax without evaluating it', () => {
  for (const pattern of [null, 1, [], 'a', '.', 'A*', 'A?', 'A+', 'A|B', 'A{1,}', 'A{21}', 'A{3,2}', 'A{1}{}',
    'A'.repeat(201), 'A\n', 'A$B', '^$', '(?=A)', '(A+)+', '(A)\\1', '\\d', '\\', '[A', '[]', '[^A]',
    '[Z-A]', '[0-Z]', '[A-Ö]', '[A--B]', '[[]']) {
    assert.ok(ruleError('context', { pattern }), JSON.stringify(pattern))
    assert.throws(() => sampleRandom({ pattern, length: 1 }))
  }
})

test('bounded matching keeps overlapping alternatives and intersects each class with the selection', () => {
  const config = { char_types: ['hex'], pattern: '^[A-Z]{0,2}A[0-9]{1,3}$' }
  for (const answer of ['A1', 'AA1', 'EFA123']) assert.equal(valueError(config, answer), '')
  for (const answer of ['A', 'ZA2', '1A2', 'AAAA1', 'AA1234']) assert.ok(valueError(config, answer))
  const many = { pattern: 'A{0,9}'.repeat(30) + 'B', max_length: 20 }
  assert.ok(valueError(many, 'A'.repeat(20)))
  assert.equal(valueError(many, 'A'.repeat(19) + 'B'), '')
})

test('generation picks only feasible lengths and alphabet intersections, including empty optional atoms', () => {
  for (const invalid of [
    { length: 7, pattern: 'A{0,6}' }, { length: 5, pattern: 'A{6}' },
    { length: 1, char_types: ['numeric'], pattern: 'A' }, { length: 2, pattern: '[A-Z]{0,1}' },
  ]) {
    assert.ok(ruleError('random', invalid))
    assert.throws(() => sampleRandom(invalid))
  }
  assert.match(sampleRandom({ length: 7, char_types: [], pattern: 'PRJ-[0-9]{3}' }), /^PRJ-\d{3}$/)
  assert.equal(sampleRandom({ length: 3, pattern: 'A{0,4}1{3}', char_types: ['numeric'] }), '111')
  assert.equal(sampleRandom({ length: 5, pattern: '\\^\\[A\\]\\$' }), '^[A]$')
  assert.equal(sampleRandom({ length: 3, pattern: '[🚲]{3}' }), '🚲🚲🚲')
  assert.equal(sampleRandom({ length: 1, char_types: ['custom'], custom_chars: '----' }), '-')
  assert.match(sampleRandom({ char_types: [] }), /^[A-Z0-9]{6}$/)
  const rules = { char_types: ['hex'], pattern: '[0-9]{0,20}[A-Z]{1,20}[0-9]{0,5}' }
  for (let length = 1; length <= 20; length++) {
    const result = sampleRandom({ ...rules, length })
    assert.equal(result.length, length)
    assert.match(result, /^[0-9]*[A-F]+[0-9]{0,5}$/)
    assert.equal(valueError({ ...rules, max_length: length }, result), '')
  }
})

test('legacy lengths, truncation and random character types remain available', () => {
  assert.equal(hasRules({ max_length: 2 }), false)
  assert.equal(acceptsInput({ max_length: 2 }, 'long'), true)
  assert.equal(valueError({ max_length: 2 }, 'long'), '')
  assert.match(sampleRandom({ char_type: 'numeric', length: 20 }), /^\d{20}$/)
  assert.match(sampleRandom({ char_type: 'alpha' }), /^[A-Z]{6}$/)
  assert.match(sampleRandom({ char_type: 'numeric', char_types: ['alpha'] }), /^[A-ZÇĞİÖŞÜ]{6}$/)
  assert.ok(ruleError('random', { char_type: '__proto__' }))
})

test('upper case includes Turkish letters and an explicit special set replaces punctuation', () => {
  assert.deepEqual(charTypeOptions.map(o => o.value), ['alpha', 'numeric', 'special', 'space', 'advanced'])
  assert.equal(valueError({ char_types: ['alpha'] }, 'ÇĞİÖŞÜAZ'), '')
  assert.equal(valueError({ char_types: ['special'], custom_chars: '' }, '@%_-'), '')
  const config = { char_types: ['special', 'numeric'], custom_chars: '-_₺' }
  assert.equal(valueError(config, '2₺_'), '')
  assert.equal(acceptsInput(config, '@'), false)
  assert.ok(valueError(config, '@'))
  assert.equal(sampleRandom({ length: 4, char_types: ['special'], custom_chars: '_' }), '____')
  for (const custom_chars of ['A', 'Ç', '0', ' ', '\t']) {
    assert.ok(ruleError('context', { char_types: ['special'], custom_chars }))
  }
})

test('advanced rules are exclusive, optional and independent of old length settings', () => {
  const config = { char_types: ['advanced'] }
  assert.equal(ruleError('context', config), '')
  assert.equal(valueError({ ...config, pattern: '' }, 'ABC-123'), '')
  assert.match(sampleRandom(config), /^[A-Z0-9]{6}$/)
  assert.ok(ruleError('random', { char_types: ['numeric', 'advanced'] }))
  for (const pattern of ['^$', '[Z-A]', 'A{4,2}', '[A-Z]{20}B', 'A+', '[İŞ']) {
    assert.ok(ruleError('context', { ...config, pattern }))
    assert.throws(() => sampleRandom({ ...config, pattern }))
  }
  const fixed = { ...config, pattern: '^[A-ZÇĞİÖŞÜ]{2}-[0-9]{9}$', length: 2, max_length: 2 }
  assert.equal(acceptsInput(fixed, 'ÇŞ-123456789'), true)
  assert.equal(valueError(fixed, 'ÇŞ-123456789'), '')
  assert.ok(valueError(fixed, 'ÇŞ-12345678X'))
  assert.ok(valueError({ ...config, pattern: '[A-Z]{2}' }, 'ÇŞ'))
  for (const pattern of [fixed.pattern, 'K[İŞ]{0,2}[0-9]{1,4}', 'A{0,2}A[AB]{0,2}', '\\[[0-9]{2}\\]']) {
    const regex = new RegExp('^(?:' + pattern + ')$', 'u')
    for (let i = 0; i < 30; i++) {
      const sample = sampleRandom({ ...config, pattern })
      assert.match(sample, regex)
      assert.equal(valueError({ ...config, pattern }, sample), '')
      assert.ok(valueError({ ...config, pattern }, sample + '!'))
    }
  }
})
