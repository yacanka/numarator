import { creatorName } from '../files/creator.ts'
import type { AnalysisFilters, AnalysisReport } from '../types/analytics.ts'
import type { GeneratedDocument } from '../types/index.ts'
import { catalog } from './catalog.ts'
import { gate, version } from './publication.ts'
import { scan } from './queries.ts'
import { fail, type Session } from './schema.ts'
import { statusCatalog } from './statuses.ts'

const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Istanbul', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
})

const identifier = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function validate({ date_from, date_to, generated_by, source, category, format_id }: AnalysisFilters) {
  for (const day of [date_from, date_to]) {
    if (day === undefined) continue
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day))
        || new Date(day).toISOString().slice(0, 10) !== day) fail('Geçerli bir tarih girin.')
  }
  if (date_from && date_to && date_from > date_to) fail('Başlangıç tarihi bitiş tarihinden sonra olamaz.')
  if (source !== undefined && source !== 'manual' && source !== 'integration') fail('Üretim kaynağı geçersiz.')
  if (generated_by !== undefined && (!Number.isSafeInteger(generated_by) || generated_by < 1)) fail('Kullanıcı geçersiz.')
  if (format_id !== undefined && !identifier.test(format_id)) fail('Format geçersiz.')
  if (category !== undefined && !identifier.test(String(category))) fail('Kategori geçersiz.')
}

function increment<K>(counts: Map<K, number>, key: K) {
  counts.set(key, (counts.get(key) ?? 0) + 1)
}

function byCount(a: { count: number; code: string }, b: { count: number; code: string }) {
  return b.count - a.count || a.code.localeCompare(b.code)
}

function totals() {
  const days = new Map<string, number>()
  const hours = new Map<number, number>()
  const formats = new Map<string, number>()
  const statuses = new Map<string, number>()
  const users = new Map<number, AnalysisReport['users'][number]>()
  let integration = 0
  let manual = 0

  function add(doc: GeneratedDocument, automated: boolean) {
    if (automated) integration++
    else manual++
    if (!automated && doc.generated_by) {
      const id = doc.generated_by
      const entry = users.get(id) ?? {
        id, username: creatorName(doc.generated_by_username) ?? '', last_at: doc.generated_at, count: 0,
      }
      entry.count++
      if (entry.last_at < doc.generated_at) entry.last_at = doc.generated_at
      users.set(id, entry)
    }
    const [day, month, year, hour] = clock.format(new Date(doc.generated_at)).split(/\D+/)
    const date = [year, month, day].join('-')
    const weekday = (new Date(date).getUTCDay() + 6) % 7
    increment(days, date)
    increment(hours, weekday * 24 + Number(hour))
    increment(formats, doc.format)
    increment(statuses, doc.status)
  }

  function report(source: Awaited<ReturnType<typeof catalog>>, definitions: Awaited<ReturnType<typeof statusCatalog>>): AnalysisReport {
    const dates = [...days.keys()].sort()
    return {
      total: manual + integration, manual, integration, first_day: dates[0] ?? null,
      days: dates.map(date => ({ date, count: days.get(date)! })),
      hours: [...hours.keys()].sort((a, b) => a - b)
        .map(key => ({ weekday: Math.floor(key / 24), hour: key % 24, count: hours.get(key)! })),
      formats: [...formats].map(([id, count]) => {
        const { name, code } = source.formats.get(id)!
        return { id, name, code, count }
      }).sort(byCount),
      statuses: [...definitions.values()].map(({ code, name, color }) => ({
        code, name, color, count: statuses.get(code) ?? 0,
      })).sort(byCount),
      users: [...users.values()].sort((a, b) => b.count - a.count || a.username.localeCompare(b.username, 'tr') || a.id - b.id),
    }
  }
  return { add, report }
}

/** Aggregate published documents one bounded ID window at a time, using the
 * same visibility and Istanbul date boundaries as the document export. */
export async function analysis(s: Session, filters: AnalysisFilters, signal?: AbortSignal): Promise<AnalysisReport> {
  if (!s.user.is_staff) fail('Yönetici yetkisi gerekli.', 403)
  signal?.throwIfAborted()
  validate(filters)
  const { date_from, date_to, format_id, category, generated_by, source } = filters
  const result = totals()
  const snap = await gate(s.db)
  const [data, definitions] = await Promise.all([catalog(s.db, snap), statusCatalog(s.db, snap)])
  if (generated_by && source === 'integration') return result.report(data, definitions)
  const query = { date_from, date_to, format_id, category, generated_by }
  const requested = generated_by ? 'manual' : source
  for await (const doc of scan(s, snap, data, query, signal)) {
    if (doc.is_historical) continue
    const origin = 'channel' in doc && doc.channel ? 'integration' : 'manual'
    if (!definitions.has(doc.status)) fail('Belge durumu bulunamadı. Raporu yenileyin.', 409)
    if (!requested || origin === requested) result.add(doc, origin === 'integration')
  }
  if (version(snap) !== version(await gate(s.db))) fail('Analiz sırasında veriler değişti. Raporu yenileyin.', 409)
  signal?.throwIfAborted()
  return result.report(data, definitions)
}
