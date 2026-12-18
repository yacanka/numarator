import type { DocumentFormat, SegmentConfig } from '../types/index.ts'
import { dateValues, periodHint } from './calendar.ts'

const digits = '0123456789'
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
export const alphabets: Record<string, string> = {
  numeric: digits, alpha: alphabet, alphanumeric: alphabet + digits, hex: digits + 'ABCDEF',
}

const dateFormats = Object.keys(dateValues(new Date(0)))
const periods = ['never', 'daily', 'weekly', 'monthly', 'quarterly', 'yearly']
const reserved = ['constructor', '__proto__', 'prototype', 'user_code']

function record(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function scalar(value: unknown): boolean {
  return typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)
}

export function validateContext(context: Record<string, any>) {
  if (!record(context) || !Object.values(context).every(scalar)) {
    throw new Error('Alan değerleri metin, sayı veya mantıksal değer olmalıdır.')
  }
}

function integer(value: number, min: number, max = Number.MAX_SAFE_INTEGER): boolean {
  return Number.isSafeInteger(value) && value >= min && value <= max
}

function validateSelect({ key, options }: SegmentConfig['config']) {
  if (typeof key !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,49}$/.test(key) || reserved.includes(key)) {
    throw new Error('Geçerli bir seçim anahtarı girin.')
  }
  validateOptions(options)
}

export function validateOptions(options: unknown) {
  if (!Array.isArray(options) || !integer(options.length, 1, 100)) {
    throw new Error('1 ile 100 arasında seçenek ekleyin.')
  }
  const codes = new Set<string>()
  for (const option of options) {
    if (!record(option) || Object.keys(option).length !== 2
      || !Object.hasOwn(option, 'label') || !Object.hasOwn(option, 'code')) {
      throw new Error('Her seçenek için ad ve kod girin.')
    }
    const { label, code } = option
    if (typeof label !== 'string' || !label.trim() || [...label].length > 100) {
      throw new Error('Seçenek adı 1–100 karakter olmalıdır.')
    }
    if (typeof code !== 'string' || !/^[A-Z0-9_-]{1,20}$/.test(code) || codes.has(code)) {
      throw new Error('Benzersiz bir kod girin (1–20 karakter, A–Z, 0–9, _ veya -).')
    }
    codes.add(code)
  }
}

function validateSegment(segment: SegmentConfig) {
  if (!record(segment)) throw new Error('Geçersiz segment.')
  const { type, order = 0, label = '', config = {} } = segment
  if (segment.description !== undefined &&
    (typeof segment.description !== 'string' || [...segment.description].length > 200)) {
    throw new Error('Segment açıklaması en fazla 200 karakter olabilir.')
  }
  if (!Number.isSafeInteger(order) || !record(config) || typeof label !== 'string' || [...label].length > 100) {
    throw new Error('Geçersiz segment yapılandırması.')
  }
  if (Object.hasOwn(config,'group_sequence') && (type !== 'select' || typeof config.group_sequence !== 'boolean')) {
    throw new Error('Sayaç gruplandırması yalnızca seçim listelerinde açılıp kapatılabilir.')
  }
  const { value, format = 'YYYY', padding = 4, start = 1, step = 1, key,
    length = 6, char_type = 'alphanumeric', algorithm = 'mod10', max_length = 10 } = config
  switch (type) {
    case 'static':
      if (typeof value !== 'string' || !value || [...value].length > 50) {
        throw new Error('Sabit değer 1–50 karakter olmalıdır.')
      }
      break
    case 'date':
      if (!dateFormats.includes(format)) throw new Error('Geçersiz tarih biçimi.')
      break
    case 'sequence':
      if (!integer(padding, 1, 20) || !integer(start, 0) || !integer(step, 1)) {
        throw new Error('Basamak sayısı 1–20, başlangıç en az 0, adım en az 1 olmalıdır.')
      }
      break
    case 'select': validateSelect(config); break
    case 'user_code':
      if (Object.keys(config).length) throw new Error('Kullanıcı kodu hesaptan otomatik alınır.')
      break
    case 'random':
      if (!integer(length, 1, 20)) throw new Error('Rastgele metin uzunluğu 1–20 arasında olmalıdır.')
      if (typeof char_type !== 'string' || !Object.hasOwn(alphabets, char_type)) {
        throw new Error('Geçersiz karakter türü.')
      }
      break
    case 'checksum':
      if (!['luhn', 'mod10', 'mod11', 'simple'].includes(algorithm)) {
        throw new Error('Geçersiz kontrol basamağı algoritması.')
      }
      break
    case 'context':
      if (typeof key !== 'string' || !key.trim() || reserved.includes(key)) {
        throw new Error('Geçerli bir alan anahtarı girin.')
      }
      if (!integer(max_length, 1)) throw new Error('Alan uzunluğu pozitif bir tam sayı olmalıdır.')
      if (Object.hasOwn(config, 'default') && !scalar(config.default)) throw new Error('Geçersiz varsayılan değer.')
      break
    case 'separator':
      if (value !== undefined && !['-', '/', '.', '_', '|', ':', '\\'].includes(value)) {
        throw new Error('Geçersiz ayraç.')
      }
      break
    default: throw new Error('Geçersiz segment türü.')
  }
}

export function groupedSelections(segments: SegmentConfig[]) {
  return segments.filter(s => s?.type === 'select' && s.config?.group_sequence === true)
}

function validateSegments(segments: SegmentConfig[]) {
  if (!Array.isArray(segments) || !integer(segments.length, 1, 20)) {
    throw new Error('1 ile 20 arasında segment ekleyin.')
  }
  const keys = new Set<string>()
  const selections = new Set<string>()
  for (const segment of segments) {
    validateSegment(segment)
    if (segment.type !== 'context' && segment.type !== 'select') continue
    const { key } = segment.config
    if (selections.has(key) || (segment.type === 'select' && keys.has(key))) {
      throw new Error('Seçim anahtarı başka bir alanla aynı olamaz.')
    }
    keys.add(key)
    if (segment.type === 'select') selections.add(key)
  }
  if (groupedSelections(segments).length && !segments.some(s => s.type === 'sequence')) {
    throw new Error('Gruplandırma için sıra numarası ekleyin.')
  }
}

// A format can be authored by another user. Keep synchronous pattern matching
// bounded on the browser's UI thread, even when the number fails to match.
function validationPattern(source = ''): RegExp | undefined {
  if (typeof source !== 'string' || [...source].length > 500) {
    throw new Error('Doğrulama deseni en fazla 500 karakter olabilir.')
  }
  if (!source) return
  let pattern: RegExp
  try {
    // Verify standalone syntax before enclosing the expression in a group.
    const checked = new RegExp(source, 'u')
    pattern = new RegExp('^(?:' + checked.source + ')$', 'u')
  } catch {
    throw new Error('Geçersiz doğrulama deseni.')
  }

  // Treat escaped characters, Unicode properties and character classes as atoms.
  const tokens = /\\(?:[pPu]\{[^}]*\}|.)|\[(?:\\.|[^\\\]])*\]|\(\?:|\(\?|\{\d+(?:,\d*)?\}|./gsu
  let previous = ''
  let paths = 1
  for (const [token] of source.matchAll(tokens)) {
    if (token === '(?' || /^\\(?:[1-9]|k)/.test(token)
      || (previous === ')' && /^[*+{]/.test(token))) {
      throw new Error('Doğrulama deseninde ileri veya geri bakış, geri başvuru ya da tekrarlı grup kullanmayın.')
    }
    if (token === '*' || token === '+') paths *= 201
    if (token === '?' || token === '|') paths *= 2
    if (token.startsWith('{')) {
      const [min, max] = token.slice(1, -1).split(',')
      if (Number(min) > 200) throw new Error('Bir karakter en fazla 200 kez tekrarlanabilir.')
      if (max !== undefined) paths *= Math.min(200, Number(max || 200)) - Number(min) + 1
    }
    if (paths > 10_000_000) throw new Error('Doğrulama deseninde çok fazla seçenek veya değişken tekrar var.')
    previous = token
  }
  return pattern
}

export function validateSettings(format: DocumentFormat, preview: boolean) {
  if (!integer(format.sequence_start, 0, 2_147_483_647) || !integer(format.sequence_step, 1, 2_147_483_647)) {
    throw new Error('Başlangıç en az 0, adım en az 1 ve her ikisi de en fazla 2147483647 olmalıdır.')
  }
  validateSegments(format.segments_config)
  if (preview) return
  if (!periods.includes(format.sequence_reset_period)) throw new Error('Geçersiz sıfırlama periyodu.')
  const hint = periodHint(format.segments_config, format.sequence_reset_period)
  if (hint) throw new Error(hint)
  return validationPattern(format.validation_regex)
}

/** Validate the editor's format before saving. Code uniqueness is enforced by storage. */
export function validateFormat(format: DocumentFormat): void {
  if (typeof format.code !== 'string' || !/^[A-Z0-9_]{1,50}$/.test(format.code)) {
    throw new Error('Kod 1–50 karakter olmalı ve yalnızca A–Z, 0–9 veya _ içermelidir.')
  }
  if (typeof format.name !== 'string' || !format.name.trim() || [...format.name].length > 100) {
    throw new Error('Format adı 1–100 karakter olmalıdır.')
  }
  if (!['draft', 'active', 'deprecated', 'archived'].includes(format.status)) {
    throw new Error('Geçersiz format durumu.')
  }
  if (format.example_output !== undefined &&
      (typeof format.example_output !== 'string' || [...format.example_output].length > 200)) {
    throw new Error('Örnek çıktı en fazla 200 karakter olabilir.')
  }
  validateSettings(format, false)
}
