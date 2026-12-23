import type { GeneratedDocument as Document, DocumentFormat, ListChoice } from '../types/index.ts'
import { odataString, type Row } from '../sharepoint/store.ts'
import { dateValues, periodStart } from '../engine/index.ts'
import { exportWorkbook } from '../files/index.ts'
import { creatorName } from '../files/creator.ts'
import { fail, lists, page, pageBounds, requireGrant, type Session } from './schema.ts'
import { consistent, gate, version } from './publication.ts'
import { catalog } from './catalog.ts'
import { total } from './counters.ts'
import { readDocument } from './documents.ts'
import { statusCatalog } from './statuses.ts'

export type Filters = {
  format_id?:string; segment_filters?:string; category?:string|number; status?:string; search?:string; generated_by?:number
  external_reference?:string; document_number?:string; date_from?:string; date_to?:string; page?:number;page_size?:number
}
function dayKey(date:Date) {
  const {YYYY,MM,DD} = dateValues(date)
  return [YYYY,MM,DD].join('-')
}
function matches(doc:Document,format:DocumentFormat,f:Filters,segments:[string,string][]) {
  if (f.format_id && doc.format!==f.format_id) return false
  for (const [key,code] of segments) if (doc.context_data?.[key]!==code) return false
  if (f.category && format.category!==String(f.category)) return false
  if (f.status && doc.status!==f.status) return false
  if (f.generated_by && doc.generated_by!==f.generated_by) return false
  if (f.external_reference!==undefined && doc.external_reference!==f.external_reference) return false
  if (f.document_number && doc.document_number!==f.document_number) return false
  if (f.search) {
    const term = f.search.toLowerCase()
    if (!doc.document_number.toLowerCase().includes(term) && !doc.document_name?.toLowerCase().includes(term)) return false
  }
  if (!f.date_from && !f.date_to) return true
  const day = dayKey(new Date(doc.generated_at))
  return (!f.date_from || day>=f.date_from) && (!f.date_to || day<=f.date_to)
}
type Catalog = Awaited<ReturnType<typeof catalog>>

function segmentFilters(s:Session,source:Catalog,{format_id,segment_filters}:Filters,allowed?:string[]):[string,string][] {
  if (segment_filters===undefined || segment_filters==='') return []
  requireGrant(s.user,'formats.view')
  const invalid = () => fail('Seçilen formatın liste filtrelerini kontrol edin.')
  if (!format_id || (allowed && !allowed.includes(format_id))) return invalid()
  if (typeof segment_filters!=='string' || segment_filters.length>4096) return invalid()
  let codes:unknown
  try { codes = JSON.parse(segment_filters) } catch { return invalid() }
  if (!codes || typeof codes!=='object' || Array.isArray(codes)) return invalid()
  const entries = Object.entries(codes)
  const segments = source.formats.get(format_id)?.segments_config
  if (!segments || !entries.length) return invalid()
  for (const [key,code] of entries) {
    const field = segments.find(item=>item.type==='select' && item.config.key===key)
    if (!field?.config.options.some((option:ListChoice)=>option.code===code)) return invalid()
  }
  return entries
}

// Resolve each local calendar boundary separately rather than adding 24 hours
// to the first UTC instant. Historical Istanbul days can cross a DST change.
function dateClause(value:string|undefined,upper:boolean) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return ''
  const day = new Date(value+'T12:00:00Z')
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0,10)!==value) return ''
  if (upper) day.setUTCDate(day.getUTCDate()+1)
  const utc = periodStart(day,'daily')!.toISOString().replace('.000Z','Z')
  return ' and NumDate '+(upper?'lt':'ge')+' datetime'+odataString(utc)
}

function singleFormat(source:Catalog,f:Filters,allowed?:string[]) {
  if (f.format_id) return f.format_id
  if (allowed?.length===1) return allowed[0]
  if (!f.category) return
  const candidates = [...source.formats.values()].filter(format=>
    format.category===String(f.category) && (!allowed || allowed.includes(format.id)))
  if (candidates.length===1) return candidates[0].id
}

function indexedClauses(source:Catalog,f:Filters,allowed?:string[]) {
  const fields = [
    ['NumFormat',singleFormat(source,f,allowed)], ['NumStatus',f.status],
    ['NumActor',f.generated_by && String(f.generated_by)], ['NumReference',f.external_reference],
    // The indexed Text column is bounded in UTF-16 units. Match longer
    // numbers against the complete document payload below.
    ['NumDocumentNumber',f.document_number && f.document_number.length<=255 ? f.document_number : undefined],
  ] as const
  let clauses = ''
  for (const [name,value] of fields) {
    // An empty external reference projects to null. Check it against the
    // stored payload locally, alongside partial searches and format policies.
    if (value) clauses += ' and '+name+' eq '+odataString(value)
  }
  return clauses+dateClause(f.date_from,false)+dateClause(f.date_to,true)
}

/** Anchor once, then read bounded ID windows. Neither $skip nor an unindexed
 * substring filter is safe on lists past SharePoint's list view threshold. */
async function* documentWindows({db}:Session,select:string[],signal?:AbortSignal,clauses='',windowSize=2000) {
  const [anchor] = await db.rows(lists.Documents,{select:['Id'],orderBy:'Id desc',top:1,signal})
  for(let end=anchor?.Id??0;end>0;end-=windowSize) {
    const start = Math.max(1,end-windowSize+1)
    yield await db.rows(lists.Documents,{filter:'Id ge '+start+' and Id le '+end+clauses,select,orderBy:'Id desc',signal})
  }
}

export async function* scan(s:Session,snap:Row,source:Catalog,filters:Filters,signal?:AbortSignal,allowed?:string[],windowSize=2000) {
  const segments = segmentFilters(s,source,filters,allowed)
  // A published NumNext may be visible before NumStatus has been compacted.
  const clauses = snap.NumPending ? '' : indexedClauses(source,filters,allowed)
  for await (const rows of documentWindows(s,['NumData','NumNext','NumPending'],signal,clauses,windowSize)) {
    for (const row of rows) {
      signal?.throwIfAborted()
      const doc = readDocument(row,snap)
      if (!doc || (allowed && !allowed.includes(doc.format))) continue
      const f = source.formats.get(doc.format)
      if (!f) return fail('Belgenin formatı eksik. Liste bütünlüğünü doğrulayın.',409)
      if (matches(doc,f,filters,segments)) yield {...doc,format_name:f.name,format_code:f.code,category_name:f.category_name??null}
    }
  }
}
export async function recent(s:Session,scope:unknown,signal?:AbortSignal) {
  requireGrant(s.user,'dashboard.view')
  requireGrant(s.user,'documents.view')
  if (scope!=='mine' && scope!=='all') return fail('Üretim kapsamı geçersiz.')
  if (!Number.isSafeInteger(s.user.id) || s.user.id<1) return fail('Oturum doğrulanamadı.',403)
  const mine = scope==='mine'
  const filters = mine ? {generated_by:s.user.id} : {}
  return consistent(s.db,async snap=>{
    const source = await catalog(s.db,snap)
    const docs:Document[] = []
    for await (const doc of scan(s,snap,source,filters,signal,undefined,mine?2000:100)) {
      if (doc.is_historical) continue
      if (mine && 'channel' in doc && doc.channel) continue
      docs.push(doc)
      if (docs.length===5) break
    }
    return docs
  })
}

// Read only the identity projections, not the full document archive or the
// administrator's account directory. Staged rows need a visibility check.
export async function creators(s:Session,signal?:AbortSignal) {
  requireGrant(s.user,'documents.view')
  return consistent(s.db,async snap=>{
    const users = new Map<number,string>()
    for await (const rows of documentWindows(s,['NumActor','NumLogin','NumPending'],signal)) {
      for (const row of rows) {
        signal?.throwIfAborted()
        const id = Number(row.NumActor)
        if (!Number.isSafeInteger(id) || id<1 || users.has(id)) continue
        if (row.NumPending && !readDocument(await s.db.get(lists.Documents,row.Id),snap)) continue
        const username = creatorName(row.NumLogin)
        if (username) users.set(id,username)
      }
    }
    return [...users].map(([id,username])=>({id,username}))
      .sort((a,b)=>a.username.localeCompare(b.username,'tr') || a.id-b.id)
  })
}
export function history(s:Session,filters:Filters={},signal?:AbortSignal,allowed?:string[]) {
  requireGrant(s.user,'documents.view')
  return consistent(s.db,async snap=>{
    const source = await catalog(s.db,snap)
    const unfiltered = !allowed && filters.external_reference===undefined && !Object.entries(filters).some(([key,v])=>
      !['page','page_size'].includes(key) && v!==undefined && v!==null && v!=='')
    const {size:page_size,start} = pageBounds(filters)
    const docs:Document[] = []
    let count = 0
    for await(const doc of scan(s,snap,source,filters,signal,allowed,unfiltered && start<500?Math.max(100,page_size):2000)) {
      if (count++>=start && docs.length<page_size) docs.push(doc)
      if (unfiltered && docs.length===page_size) break
    }
    return page(docs,filters,unfiltered?total(source.stats):count,true)
  })
}
export async function report(s:Session,filters:Filters,signal:AbortSignal) {
  requireGrant(s.user,'documents.export')
  const snap = await gate(s.db)
  const [source,definitions] = await Promise.all([catalog(s.db,snap),statusCatalog(s.db,snap)])
  const statuses = [...definitions.values()].map(({code,name,color})=>({code,name,color}))
  const category = source.categories.get(String(filters.category))?.name ?? filters.category
  const file = await exportWorkbook(scan(s,snap,source,filters,signal),{...filters,category},signal,s.db.now(),statuses)
  if (version(snap)!==version(await gate(s.db))) fail('Dışa aktarma sırasında veriler değişti. Raporu yenileyin.',409)
  return file
}
export function statistics(s:Session) {
  requireGrant(s.user,'dashboard.view')
  return consistent(s.db,async snap=>{
    const {formats,stats} = await catalog(s.db,snap)
    const today = dayKey(s.db.now())
    const end = Date.parse(today)
    const day = 86400000
    const previous = new Date(end)
    if (today.endsWith('-02-29')) previous.setUTCDate(28)
    previous.setUTCFullYear(previous.getUTCFullYear()-1)
    const activity:{date:string;count:number}[] = []
    for(let t=previous.getTime()+day;t<=end;t+=day) {
      const date = new Date(t).toISOString().slice(0,10)
      activity.push({date,count:stats.days[date]??0})
    }
    const recent = (days:number)=>activity.slice(-days).reduce((sum,d)=>sum+d.count,0)
    const month = recent(new Date(end).getUTCDate())
    const week = recent((new Date(end).getUTCDay()+6)%7+1)
    const by_format = [...formats.values()].map(f=>({
      format__code:f.code,format__name:f.name,count:f.total_generated,
    })).filter(f=>f.count).sort((a,b)=>b.count-a.count).slice(0,10)
    return {
      formats:{total_formats:formats.size,active_formats:[...formats.values()].filter(f=>f.status==='active').length,
        total_documents:total(stats),today_documents:recent(1),month_documents:month},
      documents:{total_generated:total(stats),active_count:stats.active,cancelled_count:stats.cancelled,
        used_count:stats.used,today_count:recent(1),this_week_count:week,this_month_count:month,
        by_format,activity,daily_trend:activity.slice(-30).filter(item=>item.count)},
    }
  })
}
