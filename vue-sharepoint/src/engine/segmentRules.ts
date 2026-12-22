// This file is shared by the two independently built Vue clients.
type Config = Record<string, any>
type Atom = { chars: string[]; min: number; max: number }
type Rules = { min: number; max: number; allowed?: Set<string>; atoms: Atom[]; shortest: number; longest: number }

const digits = '0123456789'
const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const punctuation = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i))
  .filter(c => !/[A-Za-z0-9]/.test(c)).join('')
const alphabets: Record<string, string> = {
  alpha: letters, turkish: 'ÇĞİÖŞÜ', numeric: digits, hex: digits + 'ABCDEF', special: punctuation, space: ' ',
}
export const legacyAlphabets: Record<string, string> = {
  numeric: digits, alpha: letters, alphanumeric: letters + digits, hex: alphabets.hex,
}
export const charTypeOptions = [
  { value: 'alpha', label: 'Büyük harfler (A-Z)' },
  { value: 'turkish', label: 'Türkçe büyük harfler (ÇĞİÖŞÜ)' },
  { value: 'numeric', label: 'Rakamlar (0-9)' },
  { value: 'hex', label: 'Hex (0-9, A-F)' },
  { value: 'special', label: 'Özel karakterler' },
  { value: 'space', label: 'Boşluk' },
  { value: 'custom', label: 'Özel karakter kümesi' },
]

const owns = (object: Config, key: string) => Object.prototype.hasOwnProperty.call(object, key)
export function hasRules(config: Config, random = false): boolean {
  return (!random && owns(config, 'min_length')) || ['char_types', 'custom_chars', 'pattern'].some(key => owns(config, key))
}

function printable(text: string): boolean {
  return !/[\p{C}\p{Z}]/u.test(text.replace(/ /g, ''))
}

// Reject oversized UTF-16 strings before allocating a code point array.
function fits(text: string, limit: number): boolean {
  return text.length <= 2 * limit && [...text].length <= limit
}

function selection({ char_types = [], custom_chars = '' }: Config) {
  if (!Array.isArray(char_types) || char_types.length > charTypeOptions.length ||
      new Set(char_types).size !== char_types.length) throw new Error('Karakter türlerini kontrol edin.')
  if (typeof custom_chars !== 'string' || !fits(custom_chars, 64) ||
      !printable(custom_chars) || custom_chars.toUpperCase() !== custom_chars) {
    throw new Error('Özel kümede en fazla 64 yazdırılabilir karakter kullanın. Küçük harf kullanmayın.')
  }
  if (!char_types.length) return
  const chars = new Set<string>()
  for (const name of char_types) {
    if (name === 'custom' && !custom_chars) throw new Error('Özel karakter kümesini girin.')
    if (name !== 'custom' && (typeof name !== 'string' || !owns(alphabets, name))) {
      throw new Error('Geçersiz karakter türü.')
    }
    for (const char of name === 'custom' ? custom_chars : alphabets[name]) chars.add(char)
  }
  return chars
}

function syntaxError(): never {
  throw new Error('Desende sabit metin, [A-Z] gibi sınıflar ve {2} veya {1,4} gibi sınırlı tekrarlar kullanın.')
}

// Parse a small common grammar, never evaluate a user pattern as a native RegExp.
function parse(source: string, allowed?: Set<string>): Atom[] {
  const chars = [...source]
  let pos = chars[0] === '^' ? 1 : 0
  function literal(inClass: boolean): string {
    const c = chars[pos++]
    if (!c) syntaxError()
    if (c === '\\') {
      const escaped = chars[pos++]
      if (!escaped || !'\\.^$*+?()[]{}|-/'.includes(escaped)) syntaxError()
      return escaped
    }
    if ((inClass ? '[]' : '.^$*+?()[]{}|').includes(c)) syntaxError()
    return c
  }

  function characterClass(): string[] {
    pos++
    if (chars[pos] === '^') syntaxError()
    const members = new Set<string>()
    while (chars[pos] !== ']') {
      const first = literal(true)
      members.add(first)
      if (chars[pos] !== '-' || chars[pos + 1] === ']') continue
      pos++
      const last = literal(true)
      const range = digits.includes(first) ? digits : letters
      if (!range.includes(first) || !range.includes(last) || first > last) syntaxError()
      for (const c of range.slice(range.indexOf(first), range.indexOf(last) + 1)) members.add(c)
    }
    pos++
    if (!members.size) syntaxError()
    return [...members]
  }

  const atoms: Atom[] = []
  while (pos < chars.length) {
    if (chars[pos] === '$' && pos === chars.length - 1) break
    const options = chars[pos] === '[' ? characterClass() : [literal(false)]
    const choices = allowed ? options.filter(char => allowed.has(char)) : options
    let min = 1, max = 1
    if (chars[pos] === '{') {
      const repeat = /^\{([0-9]{1,2})(?:,([0-9]{1,2}))?\}/.exec(chars.slice(pos, pos + 7).join(''))
      if (!repeat) syntaxError()
      min = Number(repeat[1])
      max = Number(repeat[2] ?? repeat[1])
      if (min > max || max > 20) syntaxError()
      pos += repeat[0].length
    }
    if (!choices.length && min) throw new Error('Desen ile karakter türleri çelişiyor.')
    if (choices.length && max) atoms.push({ chars: choices, min, max })
  }
  return atoms
}

function randomAlphabet(config: Config, allowed?: Set<string>) {
  if (hasRules(config, true)) return allowed ? [...allowed] : [...legacyAlphabets.alphanumeric]
  const { char_type = 'alphanumeric' } = config
  if (typeof char_type !== 'string' || !owns(legacyAlphabets, char_type)) throw new Error('Geçersiz karakter türü.')
  return [...legacyAlphabets[char_type]]
}

function compile(config: Config, random: boolean): Rules {
  const { length = 6, min_length = 1, max_length = 10, pattern = '' } = config
  const min = random ? length : min_length
  const max = random ? length : max_length
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || min > max || max > 20) {
    throw new Error('Uzunluk 1–20 olmalı ve minimum değer maksimumu aşmamalıdır.')
  }
  if (typeof pattern !== 'string' || !fits(pattern, 200) ||
      !printable(pattern) || pattern.toUpperCase() !== pattern) syntaxError()
  const allowed = selection(config)
  const atoms = parse(pattern, allowed)
  if (!pattern && random) atoms.push({ chars: randomAlphabet(config, allowed), min, max })
  const shortest = atoms.reduce((n, a) => n + a.min, 0)
  const longest = atoms.reduce((n, a) => n + a.max, 0)
  if (pattern && (shortest > max || longest < min)) throw new Error('Desen ile uzunluk sınırları çelişiyor.')
  if (!random) {
    const onlySpaces = pattern
      ? !atoms.some(a => (a.min || shortest < max) && a.chars.some(c => c !== ' '))
      : allowed?.size === 1 && allowed.has(' ')
    if (onlySpaces) throw new Error('Alan yalnızca boşluktan oluşamaz.')
  }
  return { min, max, allowed, atoms, shortest, longest }
}

// Keep all reachable input positions once per atom instead of backtracking.
function matches(atoms: Atom[], chars: string[]) {
  let positions = new Set([0])
  for (const atom of atoms) {
    const next = new Set<number>()
    for (const start of positions) {
      for (let n = 0; n <= atom.max; n++) {
        if (n >= atom.min) next.add(start + n)
        if (!atom.chars.includes(chars[start + n])) break
      }
    }
    if (!next.size) return false
    positions = next
  }
  return positions.has(chars.length)
}

function checkValue({ min, max, allowed, atoms }: Rules, value: string): string {
  const text = value.toUpperCase()
  const chars = [...text]
  if (!text.trim() || chars.length < min || chars.length > max) return 'Alan uzunluğu ' + min + '–' + max + ' karakter olmalıdır.'
  if (!printable(text) || (allowed && chars.some(c => !allowed.has(c)))) return 'İzin verilmeyen karakter var.'
  return atoms.length && !matches(atoms, chars) ? 'Değer segment deseniyle eşleşmiyor.' : ''
}

function message(error: unknown) {
  return error instanceof Error ? error.message : 'Geçersiz segment kuralları.'
}

/** Return the first definition error, or an empty string. Legacy context fields keep truncating. */
export function ruleError(type: string, config: Config): string {
  if (type !== 'context' && type !== 'random') return ''
  if (!hasRules(config) && type === 'context') return ''
  try {
    const rules = compile(config, type === 'random')
    if (type === 'context' && owns(config, 'default')) {
      if (!['string', 'boolean'].includes(typeof config.default) && !Number.isFinite(config.default)) {
        return 'Geçersiz varsayılan değer.'
      }
      const problem = checkValue(rules, String(config.default))
      if (problem) return 'Varsayılan değer geçersiz. ' + problem
    }
    return ''
  } catch (error) {
    return message(error)
  }
}

/** Typing and pasting allow incomplete answers, but never disallowed characters or overflow. */
export function acceptsInput(config: Config, value: string): boolean {
  if (!hasRules(config)) return true
  try {
    const allowed = selection(config)
    const text = value.toUpperCase()
    const chars = [...text]
    return chars.length <= (config.max_length ?? 10) && printable(text) &&
      (!allowed || chars.every(c => allowed.has(c)))
  } catch {
    return false
  }
}

export function valueError(config: Config, value: string): string {
  if (!hasRules(config)) return ''
  try {
    return checkValue(compile(config, false), value)
  } catch (error) {
    return message(error)
  }
}

function sample<T>(choices: T[], length: number): T[] {
  if (choices.length === 1) return Array(length).fill(choices[0])
  if (!choices.length || choices.length > 256) throw new Error('Geçersiz karakter kümesi.')
  const bytes = new Uint8Array(length)
  // Discard the incomplete final bucket so each character has equal probability.
  const limit = 256 - (256 % choices.length)
  const result: T[] = []
  while (result.length < length) {
    globalThis.crypto.getRandomValues(bytes)
    for (const byte of bytes) {
      if (byte < limit) result.push(choices[byte % choices.length])
      if (result.length === length) break
    }
  }
  return result
}

/** Generate directly from a feasible template. Reject invalid rules before sampling. */
export function sampleRandom(config: Config): string {
  const rules = compile(config, true)
  // Suffix lengths are contiguous because every repetition is an integer interval.
  let suffixMin = rules.shortest
  let suffixMax = rules.longest
  let remaining = rules.min
  let result = ''
  for (const atom of rules.atoms) {
    suffixMin -= atom.min
    suffixMax -= atom.max
    const lower = Math.max(atom.min, remaining - suffixMax)
    const upper = Math.min(atom.max, remaining - suffixMin)
    const counts = Array.from({ length: upper - lower + 1 }, (_, i) => lower + i)
    const [count] = sample(counts, 1)
    result += sample(atom.chars, count).join('')
    remaining -= count
  }
  return result
}
