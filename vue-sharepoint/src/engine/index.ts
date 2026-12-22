import { creatorName } from '../files/creator.ts'
import type { DocumentFormat, SegmentConfig, SegmentTypeInfo } from '../types/index.ts'
import { dateValues } from './calendar.ts'
import { alphabets, groupedSelections, validateContext, validateSettings } from './validation.ts'

export { dateValues, periodHint, periodKey, periodStart } from './calendar.ts'
export { groupedSelections, validateFormat } from './validation.ts'

export const segmentTypes: SegmentTypeInfo[] = [
  { type: 'static', label: 'Sabit Metin', description: 'Her numarada aynı kalan metin', icon: 'text' },
  { type: 'date', label: 'Tarih', description: 'İstanbul saatine göre tarih veya ISO haftası', icon: 'calendar' },
  { type: 'sequence', label: 'Sıra Numarası', description: 'Belirlenen adımla artan sayaç', icon: 'number' },
  { type: 'select', label: 'Seçim Listesi', description: 'Listeden seçilen kod', icon: 'list' },
  { type: 'user_code', label: 'Kullanıcı Kodu', description: 'İşlemi yapan hesabın kullanıcı adı', icon: 'person' },
  { type: 'random', label: 'Rastgele', description: 'Rastgele harf veya rakamlar', icon: 'shuffle' },
  { type: 'checksum', label: 'Kontrol Basamağı', description: 'Önceki rakamlardan hesaplanan değer', icon: 'check' },
  { type: 'context', label: 'Dinamik Alan', description: 'Üretim sırasında girilen değer', icon: 'tag' },
  { type: 'separator', label: 'Ayraç', description: 'Segmentler arasındaki işaret', icon: 'minus' },
]

function randomText(length = 6, charType = 'alphanumeric'): string {
  const alphabet = alphabets[charType]
  const bytes = new Uint8Array(length)
  // Discard the incomplete final bucket so all characters have equal probability.
  const limit = 256 - (256 % alphabet.length)
  let result = ''
  while (result.length < length) {
    globalThis.crypto.getRandomValues(bytes)
    for (const byte of bytes) {
      if (byte < limit) result += alphabet[byte % alphabet.length]
      if (result.length === length) break
    }
  }
  return result
}

// Python's decimal digit class includes non-ASCII digits. Unicode encodes these
// in contiguous sets of ten, sometimes with several sets next to one another.
function decimalValue(digit: string): number {
  if (digit <= '9') return Number(digit)
  const code = digit.codePointAt(0)!
  let first = code
  while (/\p{Nd}/u.test(String.fromCodePoint(first - 1))) first--
  return (code - first) % 10
}

function checksum(prefix: string, algorithm = 'mod10'): string {
  const digits = (prefix.match(/\p{Nd}/gu) ?? []).reverse()
  const sum = digits.reduce((total, digit, index) => {
    const value = decimalValue(digit)
    if (algorithm === 'mod11') return total + value * (2 + index % 6)
    if (algorithm === 'luhn' && index % 2 === 0) return total + (value > 4 ? value * 2 - 9 : value * 2)
    return total + value
  }, 0)
  if (algorithm === 'mod11') {
    const remainder = sum % 11
    if (remainder === 1) return 'X'
    return String((11 - remainder) % 11)
  }
  return String(algorithm === 'simple' ? sum % 10 : (10 - sum % 10) % 10)
}

/** Use the same verified codes for allocation and rendering, never client-supplied counter keys. */
export function sequenceGroup(segments: SegmentConfig[], context: Record<string, unknown>) {
  const fields = groupedSelections(segments)
  if (!fields.length) return
  return Object.fromEntries(fields.map(field => [field.config.key, fieldValue(field, context, false)]))
}

function fieldValue(segment: SegmentConfig, context: Record<string, any>, preview: boolean): string {
  const { key, options, max_length = 10 } = segment.config
  const provided = Object.hasOwn(context, key)
  const hasDefault = segment.type === 'context' && Object.hasOwn(segment.config, 'default')
  if (preview && !provided) return '[' + (segment.label?.trim() || key.toUpperCase()) + ']'
  const value = provided ? context[key] : segment.config.default
  if (segment.type === 'select') {
    if (!provided || !options.some((option: { code: string }) => option.code === value)) {
      throw new Error('Listeden geçerli bir seçenek belirleyin.')
    }
    return value
  }
  if (!hasDefault && (!provided || !String(value).trim())) throw new Error(key + ' alanını doldurun.')
  return [...String(value).toUpperCase()].slice(0, max_length).join('')
}

/**
 * Render one candidate. The caller supplies the authenticated username, clock
 * and allocated sequence, and owns all storage, uniqueness checks and retries.
 * Previews ignore the allocated sequence and can display unfilled fields.
 */
export function renderNumber(
  format: DocumentFormat,
  context: Record<string, any>,
  username: string,
  sequence: bigint,
  now: Date,
  preview = false,
): string {
  const pattern = validateSettings(format, preview)
  validateContext(context)
  const current = preview ? BigInt(format.sequence_start) : sequence
  if (typeof current !== 'bigint' || current < 0n || current > 9_223_372_036_854_775_807n) {
    throw new Error('Sıra numarası desteklenen aralığın dışında.')
  }
  const date: Record<string, string> = dateValues(now)
  const segments = [...format.segments_config].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  let result = ''
  for (const segment of segments) {
    const config = segment.config ?? {}
    switch (segment.type) {
      case 'static': result += config.value; break
      case 'separator': result += config.value ?? '-'; break
      case 'date': result += date[config.format ?? 'YYYY']; break
      case 'sequence': result += String(current).padStart(config.padding ?? 4, '0'); break
      case 'select':
      case 'context': result += fieldValue(segment, context, preview); break
      case 'user_code': {
        const code = typeof username === 'string' && creatorName(username.trim())
        if (code) result += code
        else if (preview) result += '[KULLANICI]'
        else throw new Error('Kullanıcı adı bulunamadı.')
        break
      }
      case 'random': result += randomText(config.length, config.char_type); break
      case 'checksum': result += checksum(result, config.algorithm); break
    }
  }
  if (preview) return result
  if (!result.trim() || [...result].length > 200) {
    throw new Error('Belge numarası boş bırakılamaz ve 200 karakteri aşamaz.')
  }
  if (pattern && !pattern.test(result)) throw new Error('Belge numarası doğrulama deseniyle eşleşmiyor.')
  return result
}
