import type { GeneratedDocument as Document } from '../types/index.ts'
import type { Store, Row } from '../sharepoint/store.ts'
import { odataString } from '../sharepoint/store.ts'
import { renderNumber } from '../engine/index.ts'
import { byKey, hash, fail, lists, requireGrant, type Session } from './schema.ts'
import { change, consistent, gate, transact, visible, type Change } from './publication.ts'
import { counts, addCount, counter } from './counters.ts'
import { catalog, requireFormat } from './catalog.ts'
import { relations } from './relations.ts'

export type Issue = {
  count?:number
  expected_revision?:number
  context_data?:Record<string,unknown>
  metadata?:Record<string,unknown>
  external_reference?:string
}
type Status = Document['status']
type Target = {id:string;expected_status?:Status}
function checkSize(object:unknown,limit:number) {
  if (!object || typeof object!=='object' || Array.isArray(object)
    || new TextEncoder().encode(JSON.stringify(object)).length>limit) fail('Geçersiz veya çok büyük veri alanı.')
}
export function documentId(id:string) {
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) fail('Geçersiz belge kimliği.')
  return Number(id)
}
export function readDocument(row:Row | undefined,snap:Row) {
  const data = visible<Document>(row,snap)
  return row && data ? {...data,id:String(row.Id)} : undefined
}
async function numbered(db:Store,digest:string) {
  return (await db.rows(lists.Documents,{filter:'NumNumber eq '+odataString(digest),top:1}))[0]
}
async function materialize(db:Store,keys:string[]) {
  return consistent(db,async snap=>{
    const docs:Document[] = []
    for (let i=0;i<keys.length;i+=6) {
      docs.push(...await Promise.all(keys.slice(i,i+6).map(async key=>
        readDocument(await byKey(db,'Documents',key),snap)??fail('Belge doğrulanamadı.',409))))
    }
    return docs
  })
}
export async function issue(s:Session,formatId:string,input:Issue={},requestId?:string,channel?:string) {
  requireGrant(s.user,'numbers.generate')
  const {db,user} = s
  const {count=1,context_data={},metadata={},external_reference=''} = input
  if (!Number.isInteger(count) || count<1 || count>100) fail('1 ile 100 arasında bir adet girin.')
  if (typeof external_reference!=='string' || external_reference.length>200) fail('Dış referans geçersiz.')
  checkSize(context_data,8192)
  checkSize(metadata,16384)
  const {expected_revision} = input
  const keys = await transact(s,'issue',{formatId,count,context_data,metadata,external_reference,channel,expected_revision},async now=>{
    const snap = await gate(db)
    const [format,sequence,stats] = await Promise.all([
      byKey(db,'Formats',formatId),counter(db,snap,formatId,now),counts(db,snap),
    ])
    const f = visible<import('../types/index.ts').DocumentFormat & {deleted?:boolean}>(format,snap)
    if (!f || f.deleted || f.status!=='active') return fail('Yalnızca aktif formatlardan numara üretilebilir.',409)
    if (expected_revision !== undefined && expected_revision !== f.revision)
      return fail('Format değişti. Formatı yeniden seçin.',409)
    await relations(db).verify('Formats',format!)
    const value = sequence.current(f.sequence_reset_period)
    const step = BigInt(f.sequence_step)
    let last = value===undefined ? BigInt(f.sequence_start)-step : BigInt(value)
    const changes:Change[] = []
    const numbers = new Set<string>()
    const issueKeys:string[] = []
    for (let index=0;index<count;index++) {
      for (let attempt=0; ;attempt++) {
        if (attempt===5) fail('Benzersiz numara üretilemedi. Formatı kontrol edin.',409)
        last += step
        const number = renderNumber(f,context_data,user.username,last,now)
        const digest = await hash(number)
        if (numbers.has(digest) || await numbered(db,digest)) continue
        numbers.add(digest)
        const key = crypto.randomUUID()
        const doc:Document = {
          id:'',document_number:number,format:f.id,format_name:f.name,format_code:f.code,status:'active',
          sequence_value:last.toString(),context_data,metadata,external_reference,
          generated_by:user.id,generated_by_username:user.username,generated_at:now.toISOString(),
          used_at:null,cancelled_at:null,cancellation_reason:'',
        }
        changes.push(change('Documents',key,{...doc,channel},undefined,{
          NumFormat:f.id,NumDate:doc.generated_at,NumNumber:digest,
        }))
        issueKeys.push(key)
        break
      }
    }
    addCount(stats.value,f.id,now,count)
    changes.push(sequence.save(last),stats.save())
    return {changes,keys:issueKeys}
  },requestId)
  return materialize(db,keys)
}
export async function setStatus(s:Session,targets:Target[],status:Status,reason='',allowed?:string[]) {
  requireGrant(s.user,status==='cancelled'?'numbers.cancel':'numbers.status')
  if (!Array.isArray(targets) || !targets.length || targets.length>100 ||
    new Set(targets.map(t=>documentId(t.id))).size!==targets.length) fail('1–100 farklı belge seçin.')
  if (!['active','used','cancelled','expired'].includes(status) || typeof reason!=='string' || reason.length>500)
    fail('Durumu ve açıklamayı kontrol edin.')
  const keys = await transact(s,'status',{targets,status,reason},async now=>{
    const snap = await gate(s.db)
    const stats = await counts(s.db,snap)
    const changes:Change[] = []
    for (const target of targets) {
      const row = await s.db.get(lists.Documents,documentId(target.id))
      const doc = readDocument(row,snap)
      if (!doc || (allowed && !allowed.includes(doc.format))) return fail('Belge bulunamadı.',404)
      if (target.expected_status && target.expected_status!==doc.status) fail('Belge durumu değişti. Listeyi yenileyin.',409)
      stats.value[doc.status]--
      stats.value[status]++
      changes.push(change('Documents',row.NumKey,{status,
        cancelled_at:status==='cancelled'?now.toISOString():null,
        cancellation_reason:status==='cancelled'?reason:'',
        used_at:status==='used'?now.toISOString():null,
      },row))
    }
    return {changes:[...changes,stats.save()],keys:changes.map(c=>c.key)}
  })
  return materialize(s.db,keys)
}
export function validateNumber(s:Session,number:string,allowed?:string[]) {
  requireGrant(s.user,'documents.view')
  if (typeof number!=='string' || !number.trim() || [...number].length>200) fail('Geçerli bir belge numarası girin.')
  return consistent(s.db,async snap=>{
    const doc = readDocument(await numbered(s.db,await hash(number)),snap)
    if (!doc || doc.document_number!==number || (allowed && !allowed.includes(doc.format)))
      return {valid:false,exists:false}
    return {valid:doc.status==='active',exists:true,status:doc.status,document:doc}
  })
}
export function documentDetail(s:Session,id:string,signal?:AbortSignal,allowed?:string[]) {
  requireGrant(s.user,'documents.view')
  return consistent(s.db,async snap=>{
    signal?.throwIfAborted()
    const doc = readDocument(await s.db.get(lists.Documents,documentId(id)),snap)
    if (!doc || (allowed && !allowed.includes(doc.format))) return fail('Belge bulunamadı.',404)
    const f = requireFormat((await catalog(s.db,snap)).formats,doc.format)
    signal?.throwIfAborted()
    return {...doc,format_name:f.name,format_code:f.code,category_name:f.category_name??null,
      format_description:f.description,format_total:f.total_generated}
  })
}
