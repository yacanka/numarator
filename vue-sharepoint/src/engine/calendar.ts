import type { ResetPeriod, SegmentConfig } from '../types/index.ts'

const istanbul = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Istanbul',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

// The UTC fields of this temporary Date hold Istanbul wall time. All calendar
// arithmetic below is independent of the time zone configured on the device.
function wallTime(now: Date): Date {
  if (!Number.isFinite(now.getTime())) throw new Error('Geçersiz tarih.')
  const fields: Record<string, number> = {}
  for (const part of istanbul.formatToParts(now)) {
    if (part.type !== 'literal') fields[part.type] = Number(part.value)
  }
  const time = new Date(0)
  time.setUTCFullYear(fields.year, fields.month - 1, fields.day)
  time.setUTCHours(fields.hour, fields.minute, fields.second)
  return time
}

function isoWeek(date: Date) {
  // ISO weeks belong to the year containing their Thursday.
  const thursday = new Date(date)
  thursday.setUTCHours(0, 0, 0, 0)
  thursday.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7))
  const first = new Date(thursday)
  first.setUTCMonth(0, 1)
  const week = 1 + Math.floor((thursday.getTime() - first.getTime()) / (7 * 86_400_000))
  return { year: String(thursday.getUTCFullYear()).padStart(4, '0'), week: String(week).padStart(2, '0') }
}

export function dateValues(now: Date) {
  const local = wallTime(now)
  const year = String(local.getUTCFullYear()).padStart(4, '0')
  const month = String(local.getUTCMonth() + 1).padStart(2, '0')
  const day = String(local.getUTCDate()).padStart(2, '0')
  const iso = isoWeek(local)
  return {
    YYYY: year, YY: year.slice(-2), MM: month, DD: day,
    YYYYMMDD: year + month + day, DDMMYYYY: day + month + year, YYYYMM: year + month,
    Q: String(Math.floor(local.getUTCMonth() / 3) + 1),
    WW: iso.week, IYYY: iso.year, IYYYWW: iso.year + iso.week,
  }
}

export function periodKey(now: Date, period: ResetPeriod): string {
  const date = dateValues(now)
  switch (period) {
    case 'never': return 'ALL'
    case 'daily': return date.YYYYMMDD
    case 'weekly': return `${date.IYYY}-W${date.WW}`
    case 'monthly': return date.YYYYMM
    case 'quarterly': return `${date.YYYY}-Q${date.Q}`
    case 'yearly': return date.YYYY
    default: throw new Error('Geçersiz sıfırlama periyodu.')
  }
}

/** UTC instant of Istanbul midnight at the start of the period, or no lower bound. */
export function periodStart(now: Date, period: ResetPeriod): Date | null {
  if (period === 'never') return null
  const start = wallTime(now)
  start.setUTCHours(0, 0, 0, 0)
  switch (period) {
    case 'daily': break
    case 'weekly': start.setUTCDate(start.getUTCDate() + 1 - (start.getUTCDay() || 7)); break
    case 'monthly': start.setUTCDate(1); break
    case 'quarterly': start.setUTCMonth(3 * Math.floor(start.getUTCMonth() / 3), 1); break
    case 'yearly': start.setUTCMonth(0, 1); break
    default: throw new Error('Geçersiz sıfırlama periyodu.')
  }
  return fromWallTime(start)
}

/** A date-only historical document uses local noon, away from DST transitions. */
export function istanbulNoon(day: string) {
  return fromWallTime(new Date(day + 'T12:00:00Z'))
}

function fromWallTime(start: Date) {
  // Resolve the offset at the boundary, which may differ from today's offset
  // for dates before Turkey switched to permanent UTC+3.
  const utc = new Date(start)
  for (let i = 0; i < 2; i++) {
    const correction = start.getTime() - wallTime(utc).getTime()
    if (!correction) break
    utc.setTime(utc.getTime() + correction)
  }
  return utc
}

/** Return the editor hint for a date combination that would reuse sequence numbers. */
export function periodHint(segments: SegmentConfig[], period: ResetPeriod): string {
  if (period === 'never' || !segments.some(s => s.type === 'sequence')) return ''
  const dates = new Set(segments.filter(s => s.type === 'date').map(s => s.config?.format ?? 'YYYY'))
  const full = dates.has('YYYYMMDD') || dates.has('DDMMYYYY')
  const year = full || dates.has('YYYYMM') || dates.has('YYYY') || dates.has('YY')
  const month = full || dates.has('YYYYMM') || dates.has('MM')
  const day = full || dates.has('DD')
  const week = dates.has('IYYYWW') || (dates.has('IYYY') && dates.has('WW'))
  if (year && month && day) return ''
  switch (period) {
    case 'yearly': return year ? '' : 'Yıllık sıfırlama için yıl ekleyin (YYYY veya YY).'
    case 'quarterly': return year && (month || dates.has('Q')) ? '' : 'Yıl ve çeyrek (YYYY + Q) veya yıl ve ay ekleyin.'
    case 'monthly': return year && month ? '' : 'Yıl ve ay ekleyin (YYYYMM).'
    case 'weekly': return week ? '' : 'ISO hafta yılı ve hafta (IYYYWW) veya tam tarih ekleyin.'
    case 'daily': return 'Yıl, ay ve gün ekleyin (YYYYMMDD).'
  }
}
