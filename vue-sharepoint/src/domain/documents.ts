import type { DocumentFormat, GeneratedDocument as Document } from '../types/index.ts'
import type { Store, Row } from '../sharepoint/store.ts'
import { odataString, readBatchSize } from '../sharepoint/store.ts'
import { renderNumber, sequenceGroup } from '../engine/index.ts'
import { byKey, hash, fail, lists, requireGrant, type Session } from './schema.ts'
import { change, consistent, gate, transact, visible, type Change } from './publication.ts'
import { counts, addCount, counter, transferCount } from './counters.ts'
import { lifecycle } from './statusDefinitions.ts'
import { requireStatus } from './statuses.ts'
import { catalog, requireFormat } from './catalog.ts'
import { relations } from './relations.ts'
import { initialFields, revisionKey, validName, validRevision } from './documentFields.ts'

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
type Note = {
  note:string; note_revision:number; note_updated_at:string|null; note_updated_by_username:string|null
}
function documentRecord(row:Row | undefined,snap:Row) {
  const data = visible<Document & {shared_note?:Note;latest_revision?:number}>(row,snap)
  if (!row || !data) return
  const {shared_note,latest_revision,...document} = data
  return {document:{...initialFields,...document,id:String(row.Id)},shared_note,latest_revision:latest_revision??1}
}
// History, validation, export, and replayed generation receipts share this projection.
export function readDocument(row:Row | undefined,snap:Row) {
  return documentRecord(row,snap)?.document
}
export async function numbered(db:Store,digest:string) {
  return (await db.rows(lists.Documents,{filter:'NumNumber eq '+odataString(digest),top:1}))[0]
}
async function materialize(db:Store,keys:string[]) {
  return consistent(db,async snap=>{
    if (keys.length>1 && db.lookupMany) {
      const rows = await db.lookupMany(lists.Documents,'NumKey',keys)
      return keys.map(key=>readDocument(rows.get(key),snap)??fail('Belge doğrulanamadı.',409))
    }
    const docs:Document[] = []
    for (let i=0;i<keys.length;i+=6) {
      docs.push(...await Promise.all(keys.slice(i,i+6).map(async key=>
        readDocument(await byKey(db,'Documents',key),snap)??fail('Belge doğrulanamadı.',409))))
    }
    return docs
  })
}
type Render = (seq:bigint)=>string
async function candidatesFor(last:bigint,step:bigint,required:number,length:number,render:Render) {
  const rendered = []
  for (let i=0;i<length;i++) {
    const sequence = last + BigInt(i+1)*step
    try {
      rendered.push({sequence,number:render(sequence)})
    } catch (error) {
      // Lookahead can cross the length, validation or integer boundary.
      // A later iteration will surface this error if that value is needed.
      if (i<required) throw error
      break
    }
  }
  return Promise.all(rendered.map(async item=>({...item,digest:await hash(item.number)})))
}

// Consume candidate sequences in order. A collision advances the sequence,
// but never consumes an output slot or allocates beyond the last accepted number.
async function allocate(db:Store, count:number, start:bigint, step:bigint, format:DocumentFormat, render:Render) {
  const accepted = []
  const used = new Set<string>()
  const sequential = format.segments_config.some(segment=>segment.type==='sequence')
  const deterministic = sequential && !format.segments_config.some(segment=>segment.type==='random')
  let lookahead = false
  let last = start
  let attempts = 0
  while (accepted.length < count) {
    const remaining = count-accepted.length
    const length = db.lookupMany ? (lookahead ? readBatchSize : Math.min(remaining,readBatchSize)) : 1
    const candidates = await candidatesFor(last,step,remaining,length,render)
    const found = candidates.length>1 && db.lookupMany
      ? await db.lookupMany(lists.Documents,'NumNumber',candidates.map(c=>c.digest)) : undefined
    for (const candidate of candidates) {
      last = candidate.sequence
      const digest = candidate.digest
      if (used.has(digest) || (found ? found.has(digest) : await numbered(db,digest))) {
        // A visible sequence keeps advancing across arbitrarily long occupied
        // runs. Without it, a constant or random format may never converge.
        if (!sequential && ++attempts===5) fail('Benzersiz numara üretilemedi. Formatı kontrol edin.',409)
        lookahead = deterministic
        continue
      }
      used.add(digest)
      accepted.push(candidate)
      if (accepted.length===count) break
      attempts = 0
      lookahead = false
    }
  }
  return {accepted,last}
}

export async function issue(s:Session,formatId:string,input:Issue={},requestId?:string,channel?:string) {
  requireGrant(s.user,'numbers.generate')
  const {db,user} = s
  const {count=1,context_data={},metadata={},external_reference=''} = input
  if (!Number.isInteger(count) || count<1 || count>100) fail('1 ile 100 arasında bir adet girin.')
  if (count > 1) requireGrant(user, 'numbers.bulk_generate')
  if (typeof external_reference!=='string' || external_reference.length>200) fail('Dış referans geçersiz.')
  checkSize(context_data,8192)
  checkSize(metadata,16384)
  const {expected_revision} = input
  const keys = await transact(s,'issue',{formatId,count,context_data,metadata,external_reference,channel,expected_revision},async now=>{
    const snap = await gate(db)
    const [format,stats] = await Promise.all([
      byKey(db,'Formats',formatId),counts(db,snap),
      requireStatus(db,snap,'active'),
    ])
    const f = visible<DocumentFormat & {deleted?:boolean}>(format,snap)
    if (!f || f.deleted || f.status!=='active') return fail('Yalnızca aktif formatlardan numara üretilebilir.',409)
    if (expected_revision !== undefined && expected_revision !== f.revision)
      return fail('Format değişti. Formatı yeniden seçin.',409)
    const [sequence] = await Promise.all([
      counter(db,snap,formatId,now,sequenceGroup(f.segments_config,context_data)),
      relations(db).verify('Formats',format!),
    ])
    const value = sequence.current(f.sequence_reset_period)
    const step = BigInt(f.sequence_step)
    const start = value===undefined ? BigInt(f.sequence_start)-step : BigInt(value)
    const {accepted,last} = await allocate(db,count,start,step,f,seq=>renderNumber(f,context_data,user.username,seq,now))
    const changes:Change[] = []
    const issueKeys:string[] = []
    for (const {sequence,number,digest} of accepted) {
      const key = crypto.randomUUID()
      const doc:Document = {
        ...initialFields,
        id:'',document_number:number,format:f.id,format_name:f.name,format_code:f.code,status:'active',
        sequence_value:sequence.toString(),context_data,metadata,external_reference,
        generated_by:user.id,generated_by_username:user.username,generated_at:now.toISOString(),
        used_at:null,cancelled_at:null,cancellation_reason:'',
      }
      changes.push(change('Documents',key,{...doc,channel},undefined,{
        NumFormat:f.id,NumDate:doc.generated_at,NumNumber:digest,
      }))
      issueKeys.push(key)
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
  if (typeof reason!=='string' || reason.length>500)
    fail('Durumu ve açıklamayı kontrol edin.')
  const keys = await transact(s,'status',{targets,status,reason},async now=>{
    const snap = await gate(s.db)
    const [stats] = await Promise.all([counts(s.db,snap),requireStatus(s.db,snap,status)])
    const changes:Change[] = []
    for (const target of targets) {
      const row = await s.db.get(lists.Documents,documentId(target.id))
      const doc = readDocument(row,snap)
      if (!doc || (allowed && !allowed.includes(doc.format))) return fail('Belge bulunamadı.',404)
      if (target.expected_status && target.expected_status!==doc.status) fail('Belge durumu değişti. Listeyi yenileyin.',409)
      transferCount(stats.value,doc.status,status,1)
      changes.push(change('Documents',row.NumKey,lifecycle(status,now,reason),row))
    }
    return {changes:[...changes,stats.save()],keys:changes.map(c=>c.key)}
  })
  return materialize(s.db,keys)
}
type SavedDocument = NonNullable<ReturnType<typeof readDocument>>

function checkedRevision(row:Row|undefined,snap:Row,first:SavedDocument,n:number,latest:number) {
  const doc = readDocument(row,snap)
  if (!doc || doc.document_number!==first.document_number || doc.format!==first.format ||
      doc.revision_number!==n || doc.is_latest!==(n===latest)) fail('Belge revizyonu doğrulanamadı.',409)
  return doc
}

// Resolve a whole family through its indexed reservation even when the
// original document is outside the current page or hidden by list filters.
async function reservation(db:Store,snap:Row,number:string) {
  const digest = await hash(number)
  const row = await numbered(db,digest)
  const record = documentRecord(row,snap)
  if (!row || !record) return
  const {document:first,latest_revision:latest} = record
  if (first.document_number!==number || !validRevision(latest) || first.revision_number!==1 ||
      first.is_latest!==(latest===1)) fail('Belge revizyonları tutarsız.',409)
  return {digest,row,first,latest}
}

export async function revisions(s:Session,id:string,signal?:AbortSignal) {
  requireGrant(s.user,'documents.view')
  return consistent(s.db,async snap=>{
    signal?.throwIfAborted()
    const selected = readDocument(await s.db.get(lists.Documents,documentId(id)),snap)
    if (!selected) return fail('Belge bulunamadı.',404)
    const {digest,first,latest} = await reservation(s.db,snap,selected.document_number) ??
      fail('Belge revizyonları doğrulanamadı.',409)
    const results:SavedDocument[] = []
    const size = s.db.lookupMany ? readBatchSize : 6
    for (let end=latest;end>1;end-=size) {
      signal?.throwIfAborted()
      const keys = Array.from({length:Math.min(size,end-1)},(_,index)=>revisionKey(digest,end-index))
      const rows = s.db.lookupMany ? await s.db.lookupMany(lists.Documents,'NumNumber',keys) :
        new Map(await Promise.all(keys.map(async key=>[key,await numbered(s.db,key)] as const)))
      keys.forEach((key,index)=>results.push(checkedRevision(rows.get(key),snap,first,end-index,latest)))
    }
    signal?.throwIfAborted()
    results.push(first)
    if (!results.some(doc=>doc.id===id)) fail('Belge revizyonları tutarsız.',409)
    return results
  })
}

export async function revise(s:Session,id:string) {
  requireGrant(s.user,'documents.view')
  requireGrant(s.user,'numbers.generate')
  const pk = documentId(id)
  const {db,user} = s
  const keys = await transact(s,'revise',{id},async now=>{
    const snap = await gate(db)
    const row = await db.get(lists.Documents,pk)
    const current = readDocument(row,snap)
    if (!current) return fail('Belge bulunamadı.',404)
    if (!current.is_latest || current.status==='cancelled')
      fail('Yalnızca iptal edilmemiş son revizyon ilerletilebilir.',409)
    const {digest,row:root,first,latest} = await reservation(db,snap,current.document_number) ??
      fail('Belge revizyonları doğrulanamadı.',409)
    checkedRevision(row,snap,first,latest,latest)
    if (row.NumNumber!==revisionKey(digest,latest) || !validRevision(latest+1)) fail('Geçersiz revizyon.',409)
    const [stats] = await Promise.all([counts(db,snap),requireStatus(db,snap,current.status)])
    const key = crypto.randomUUID()
    // Copy only the document's business data. Notes, files, import metadata,
    // and integration credentials stay attached to the originating record.
    const doc:Document = {
      ...initialFields,id:'',document_number:current.document_number,document_name:current.document_name,
      revision_number:latest+1,format:current.format,format_code:current.format_code,format_name:current.format_name,
      sequence_value:current.sequence_value,context_data:current.context_data,metadata:current.metadata,
      external_reference:current.external_reference,generated_at:now.toISOString(),
      generated_by:user.id,generated_by_username:user.username,is_historical:false,
      status:current.status,used_at:current.used_at,cancelled_at:null,cancellation_reason:'',
    }
    const changes = [change('Documents',root.NumKey,{is_latest:false,latest_revision:latest+1},root)]
    if (latest>1) changes.push(change('Documents',row.NumKey,{is_latest:false},row))
    changes.push(change('Documents',key,doc,undefined,{
      NumFormat:doc.format,NumDate:doc.generated_at,NumNumber:revisionKey(digest,latest+1),
    }))
    addCount(stats.value,doc.format,now,1)
    transferCount(stats.value,'active',doc.status,1)
    changes.push(stats.save())
    return {changes,keys:[key]}
  })
  return (await materialize(db,keys))[0]
}

export async function setName(s:Session,id:string,input:{document_name:string;expected_revision:number}) {
  requireGrant(s.user,'documents.view')
  requireGrant(s.user,'numbers.status')
  const pk = documentId(id)
  if (!input || Object.keys(input).length!==2 || !validName(input.document_name) ||
      !Number.isInteger(input.expected_revision) || !validRevision(input.expected_revision+1))
    fail('Belge adı ve sürüm bilgilerini kontrol edin.')
  const saved = {document_name:input.document_name.trim(),name_revision:input.expected_revision+1}
  await transact(s,'name',{id,...saved},async()=>{
    const snap = await gate(s.db)
    const row = await s.db.get(lists.Documents,pk)
    const doc = readDocument(row,snap)
    if (!doc) return fail('Belge bulunamadı.',404)
    if (doc.name_revision!==input.expected_revision) fail('Belge adı değişti. Güncel adı kontrol edin.',409)
    return {changes:[change('Documents',row.NumKey,saved,row)],keys:[row.NumKey]}
  })
  return saved
}

export function validateNumber(s:Session,number:string,allowed?:string[]) {
  requireGrant(s.user,'documents.view')
  if (typeof number!=='string' || !number.trim() || [...number].length>200) fail('Geçerli bir belge numarası girin.')
  return consistent(s.db,async snap=>{
    const family = await reservation(s.db,snap,number)
    if (!family || (allowed && !allowed.includes(family.first.format)))
      return {valid:false,exists:false}
    const {first,latest,digest} = family
    const doc = latest===1 ? first : checkedRevision(await numbered(s.db,revisionKey(digest,latest)),snap,first,latest,latest)
    return {valid:doc.status==='active',exists:true,status:doc.status,document:doc}
  })
}
function loadDetail(s:Session,id:string,signal?:AbortSignal,allowed?:string[]) {
  requireGrant(s.user,'documents.view')
  return consistent(s.db,async snap=>{
    signal?.throwIfAborted()
    const record = documentRecord(await s.db.get(lists.Documents,documentId(id)),snap)
    const doc = record?.document
    if (!doc || (allowed && !allowed.includes(doc.format))) return fail('Belge bulunamadı.',404)
    const f = requireFormat((await catalog(s.db,snap)).formats,doc.format)
    signal?.throwIfAborted()
    const detail = {...doc,format_name:f.name,format_code:f.code,category_name:f.category_name??null,
      format_description:f.description,format_total:f.total_generated}
    return {detail,shared_note:record.shared_note}
  })
}
export async function integrationDocument(s:Session,id:string,allowed?:string[]) {
  return (await loadDetail(s,id,undefined,allowed)).detail
}
export async function documentDetail(s:Session,id:string,signal?:AbortSignal) {
  const {detail,shared_note} = await loadDetail(s,id,signal)
  return {...detail,note:shared_note?.note??'',note_revision:shared_note?.note_revision??0,
    note_updated_at:shared_note?.note_updated_at??null,note_updated_by_username:shared_note?.note_updated_by_username??null}
}

export async function setNote(s:Session,id:string,input:{note:string;expected_revision:number}) {
  requireGrant(s.user,'documents.view')
  requireGrant(s.user,'numbers.status')
  const pk = documentId(id)
  if (!input || Object.keys(input).length!==2 || typeof input.note!=='string' || input.note.includes('\0')
    || [...input.note].length>2000 || !Number.isInteger(input.expected_revision)
    || input.expected_revision<0 || input.expected_revision>2**31-2) fail('Not ve sürüm bilgilerini kontrol edin.')
  const {note,expected_revision} = input
  let saved:Note|undefined
  await transact(s,'note',{id,note,expected_revision},async now=>{
    const snap = await gate(s.db)
    const row = await s.db.get(lists.Documents,pk)
    const record = documentRecord(row,snap)
    if (!record) return fail('Belge bulunamadı.',404)
    if ((record.shared_note?.note_revision??0)!==expected_revision) fail('Not değişti. Güncel notu kontrol edin.',409)
    saved = {note,note_revision:expected_revision+1,note_updated_at:now.toISOString(),note_updated_by_username:s.user.username}
    return {changes:[change('Documents',row.NumKey,{shared_note:saved},row)],keys:[row.NumKey]}
  })
  return saved ?? fail('Not kaydı doğrulanamadı. Güncel notu kontrol edin.',409)
}
