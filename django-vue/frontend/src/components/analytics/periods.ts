import type { AnalysisReport } from '@/types/analytics'

export type DateRange = [string, string]
export type Interval = 'day' | 'week' | 'month'

export const periods = [
  { value: 'today', label: 'Bugün' }, { value: 'week', label: 'Son 7 gün' },
  { value: 'thirty', label: 'Son 30 gün' }, { value: 'month', label: 'Bu ay' },
  { value: 'lastMonth', label: 'Geçen ay' }, { value: 'year', label: 'Bu yıl' },
  { value: 'all', label: 'Tüm zamanlar' }, { value: 'custom', label: 'Özel tarih aralığı' },
]

// Report dates are Istanbul calendar dates. UTC arithmetic keeps browser DST out of date-only ranges.
const dayMs = 86_400_000
const istanbul = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit',
})
export function today() {
  return istanbul.format(new Date())
}

export function shift(day: string, delta: number) {
  return new Date(Date.parse(day) + delta * dayMs).toISOString().slice(0, 10)
}

export function duration([from, to]: DateRange) {
  return (Date.parse(to) - Date.parse(from)) / dayMs + 1
}

export function preceding(range: DateRange): DateRange | null {
  const start = shift(range[0], -duration(range))
  if (!/^\d{4}-/.test(start) || start.startsWith('0000')) return null
  return [start, shift(range[0], -1)]
}

export function periodRange(key: string, date: string): DateRange | null {
  const month = date.slice(0, 7) + '-01'
  switch (key) {
    case 'today': return [date, date]
    case 'week': return [shift(date, -6), date]
    case 'thirty': return [shift(date, -29), date]
    case 'month': return [month, date]
    case 'lastMonth': {
      const end = shift(month, -1)
      return [end.slice(0, 7) + '-01', end]
    }
    case 'year': return [date.slice(0, 4) + '-01-01', date]
    default: return null
  }
}

export function displayDate(day: string) {
  return day.split('-').reverse().join('.')
}

export function displayRange(range: DateRange) {
  return range[0] === range[1] ? displayDate(range[0]) : range.map(displayDate).join(' – ')
}

export function number(value: number) {
  return value.toLocaleString('tr-TR', { maximumFractionDigits: 2 })
}

export function percent(count: number, total: number) {
  return total ? '%' + number(100 * count / total) : '—'
}

export function change(total: number, previous: number) {
  const diff = total - previous
  if (!previous) return '+' + number(total) + ' adet'
  return (diff > 0 ? '+' : diff < 0 ? '−' : '') + percent(Math.abs(diff), previous)
}

function bucket(day: string, interval: Interval) {
  if (interval === 'month') return day.slice(0, 7) + '-01'
  if (interval === 'week') return shift(day, -((new Date(day).getUTCDay() + 6) % 7))
  return day
}

function nextBucket(start: string, interval: Interval) {
  if (interval !== 'month') return shift(start, interval === 'week' ? 7 : 1)
  const next = new Date(start)
  next.setUTCMonth(next.getUTCMonth() + 1)
  return next.toISOString().slice(0, 10)
}

// Bound memory use for long, sparse custom ranges. The most recent page is always full if possible.
export function trendWindow(range: DateRange, interval: Interval, pageSize: number) {
  const first = bucket(range[0], interval)
  const last = bucket(range[1], interval)
  const monthIndex = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1
  const stride = interval === 'week' ? 7 : 1
  const distance = interval === 'month' ? monthIndex(last) - monthIndex(first)
    : (duration([first, last]) - 1) / stride
  const pages = Math.ceil((distance + 1) / pageSize)
  function back(count: number) {
    if (interval !== 'month') return shift(last, -count * stride)
    const date = new Date(last)
    date.setUTCMonth(date.getUTCMonth() - count)
    return date.toISOString().slice(0, 10)
  }
  function bounds(page: number): DateRange {
    const offset = (pages - page) * pageSize
    return [page === 1 ? range[0] : back(offset + pageSize - 1), page === pages ? range[1] : shift(back(offset - 1), -1)]
  }
  return { pages, bounds }
}

// Include zero-production dates and clip the partial weeks/months at the range boundaries.
export function trend(days: AnalysisReport['days'], range: DateRange, interval: Interval) {
  const counts = new Map<string, number>()
  for (const { date, count } of days) {
    if (date < range[0] || date > range[1]) continue
    const key = bucket(date, interval)
    counts.set(key, (counts.get(key) ?? 0) + count)
  }
  const points = []
  let key = bucket(range[0], interval)
  while (key <= range[1]) {
    const next = nextBucket(key, interval)
    const from = key < range[0] ? range[0] : key
    const to = next > range[1] || next <= key ? range[1] : shift(next, -1)
    points.push({ from, to, count: counts.get(key) ?? 0 })
    if (next <= key) break
    key = next
  }
  return points
}
