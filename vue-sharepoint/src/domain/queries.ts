import type { GeneratedDocument as Document, DocumentFormat } from '../types/index.ts'
import { odataString, type Row } from '../sharepoint/store.ts'
import { dateValues, periodStart } from '../engine/index.ts'
import { exportWorkbook } from '../files/index.ts'
import { fail, lists, page, pageBounds, requireGrant, type Session } from './schema.ts'
import { consistent, gate, version } from './publication.ts'
import { catalog } from './catalog.ts'
import { total } from './counters.ts'
import { readDocument } from './documents.ts'
import { statusCatalog } from './statuses.ts'

export type Filters = {
  format_id?:string; category?:string|number; status?:string; search?:string; generated_by?:number
  external_reference?:string; document_number?:string; date_from?:string; date_to?:string; page?:number;page_size?:number
}
function dayKey(date:Date) {
  const {YYYY,MM,DD} = dateValues(date)
  return [YYYY,MM,DD].join('-')
}
function matches(doc:Document,format:DocumentFormat,f:Filters) {
  if (f.format_id && doc.format!==f.format_id) return false
  if (f.category && format.category!==String(f.category)) return false
  if (f.status && doc.status!==f.status) return false
  if (f.generated_by && doc.generated_by!==f.generated_by) return false
  if (f.external_reference!==undefined && doc.external_reference!==f.external_reference) return false
  if (f.document_number && doc.document_number!==f.document_number) return false
  if (f.search && !doc.document_number.toLowerCase().includes(f.search.toLowerCase())) return false
  if (!f.date_from && !f.date_to) return true
  const day = dayKey(new Date(doc.generated_at))
  return (!f.date_from || day>=f.date_from) && (!f.date_to || day<=f.date_to)
}
type Catalog = Awaited<ReturnType<typeof catalog>>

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
    ['NumDocumentNumber',f.document_number],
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
export async function* scan(s:Session,snap:Row,source:Catalog,filters:Filters,signal?:AbortSignal,allowed?:string[],windowSize=2000) {
  const {db} = s
  // A published NumNext may be visible before NumStatus has been compacted.
  const clauses = snap.NumPending ? '' : indexedClauses(source,filters,allowed)
  const [anchor] = await db.rows(lists.Documents,{select:['Id'],orderBy:'Id desc',top:1,signal})
  for(let end=anchor?.Id??0;end>0;end-=windowSize) {
    const start = Math.max(1,end-windowSize+1)
    const rows = await db.rows(lists.Documents,{filter:'Id ge '+start+' and Id le '+end+clauses,
      select:['NumData','NumNext','NumPending'],orderBy:'Id desc',signal})
    for (const row of rows) {
      signal?.throwIfAborted()
      const doc = readDocument(row,snap)
      if (!doc || (allowed && !allowed.includes(doc.format))) continue
      const f = source.formats.get(doc.format)
      if (!f) return fail('Belgenin formatı eksik. Liste bütünlüğünü doğrulayın.',409)
      if (matches(doc,f,filters)) yield {...doc,format_name:f.name,format_code:f.code,category_name:f.category_name??null}
    }
  }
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
