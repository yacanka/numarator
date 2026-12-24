import { readBatchSize, SpError, type Store, type Row } from '../sharepoint/store.ts'
import { assertColumns, relations, type Relations } from './relations.ts'
import { validName, validRevision } from './documentFields.ts'
import { validDisplayOrder } from './formatOrder.ts'
import { isStatusCode } from './statusDefinitions.ts'
import { byKey, canonical, create, decode, encode, fail, gateKey, hash, lists, type Session } from './schema.ts'

type Writable = 'Documents'|'Sequences'|'Formats'|'FormatVersions'|'Categories'|'DocumentStatuses'
export type Change = {
  table: Writable; key: string; value: unknown
  previous?: {Id:number;etag:string}
  fields?: Record<string,unknown>
}
export type Plan = {changes:Change[]; keys:string[]; transfer?:AsyncIterable<Change>}
type Manifest = Omit<Plan,'transfer'> & {head?:string}
type TransferPage = {previous?:string;changes:Change[];operation:string}
type Intent = { actor:number; username:string; kind:string; digest:string; started:string; phase:'planning'|'staging'|'published' }
type Receipt = Omit<Intent,'phase'> & {keys:string[]}

export function change(table:Writable,key:string,value:unknown,previous?:Row,fields?:Record<string,unknown>):Change {
  return {table,key,value,fields,previous:previous && {Id:previous.Id,etag:previous.etag}}
}
export async function gate(db:Store) {
  return await byKey(db,'Sequences',gateKey) ?? fail('Yayımlama kaydı eksik. Kurulumu doğrulayın.',503)
}
export function pending(row:Row):Intent|undefined {
  return row.NumPending ? decode(row.NumData) : undefined
}
/** Resolve both staged and compacted rows at the same publication boundary. */
export function visible<T>(row:Row | undefined, snapshot:Row):T|undefined {
  if (!row) return
  const useNext = row.NumPending && row.NumPending === snapshot.NumPending && pending(snapshot)?.phase === 'published'
  const data = useNext ? row.NumNext : row.NumData
  return data ? decode<T>(data) : undefined
}
export async function consistent<T>(db:Store,read:(snapshot:Row)=>Promise<T>):Promise<T> {
  for (let i=0;i<4;i++) {
    const before = await gate(db)
    const result = await read(before)
    const after = await gate(db)
    if (version(before)===version(after)) return result
  }
  return fail('Kayıtlar sorgu sırasında değişti. Yenileyin.',409)
}
export function version(row:Row) {
  // A planning/staging or published/compacted transition is harmless, but
  // every completed publication increments the generation seen by readers.
  return decode(row.NumData).revision ?? 0
}
function receipt(row:Row,digest:string):string[] {
  const data = decode<Receipt>(row.NumData)
  if (data.digest!==digest) fail('İşlem anahtarı başka bir istek için kullanıldı.',409)
  if (row.NumState!=='Committed') fail('Bu istek henüz tamamlanmadı. Gerekirse yöneticinizden kurtarma isteyin.',409)
  return data.keys
}

async function reserve(session:Session,key:string,intent:Intent) {
  const {db} = session
  const deadline = Date.now()+300000
  let clearWait:(()=>void)|undefined
  try {
    // Single compare-and-swap across formats also serializes two formats that
    // can render identical numbers. A browser timeout never steals a reservation.
    for (let attempt=0; ;attempt++) {
      const current = await gate(db)
      const previous = !current.NumPending || current.NumPending===key || !attempt
        ? await byKey(db,'Operations',key) : undefined
      if (previous && (previous.NumState==='Committed'||current.NumPending!==key)) return receipt(previous,intent.digest)
      if (current.NumPending) clearWait ??= session.onPublicationWait?.()
      if (!current.NumPending && !previous) {
        try {
          return await db.update(lists.Sequences,current,{
            NumPending:key,NumData:encode({...intent,revision:version(current)}),
          })
        } catch (ex) {
          if (!(ex instanceof SpError) || ex.status!==412) throw ex
        }
      }
      if (Date.now()>=deadline) {
        const help = session.user.is_staff ? 'Sistem ve kurtarma ekranını kontrol edin.' : 'Yöneticinize bildirin.'
        fail('Bekleme süresi doldu. Önceki işlem henüz tamamlanmadı. '+help,409)
      }
      const wait = Math.min(2500,5 * (attempt+1)**2)
      await new Promise(resolve=>setTimeout(resolve,wait*(0.7+Math.random()*0.6)))
    }
  } finally {
    clearWait?.()
  }
}

const idle = (revision:number) => ({NumPending:null,NumNext:null,NumData:encode({revision})})

/** Serialize first allocation only. The shared gate never holds private data.
 * A cancelled planner can leave only an empty slot. The caller can populate
 * that slot only after releasing the gate with its own ETag. */
export async function reservePrivateRow(session:Session,table:'SavedLists'|'Favorites'|'SegmentFavorites',listKey:string) {
  const {db,user} = session
  const key = await hash(crypto.randomUUID())
  const lock = await reserve(session,key,{
    kind:table==='SavedLists'?'saved-list':'favorites',actor:user.id,username:user.username,started:db.now().toISOString(),
    phase:'planning',digest:key,
  })
  if (Array.isArray(lock) || lock.NumPending!==key || pending(lock)?.phase!=='planning')
    return fail('İşlem kilidi değişti.',409)
  try {
    return await byKey(db,table,listKey) ?? await create(db,table,listKey,table==='SavedLists'?{deleted:true}:[])
  } finally {
    await db.update(lists.Sequences,lock,idle(version(lock)))
  }
}

function canResume(session:Session,row:Row) {
  const intent = pending(row)
  if (!intent) return fail('Kurtarılacak işlem kalmadı.',409)
  if (!session.user.is_staff) fail('Kurtarma için yönetici yetkisi gerekli.',403)
  return intent
}
// Notes, status changes and reorders carry only the affected columns. Rebuild
// from the committed row at its checked ETag, including during recovery.
function payloadFor(c:Change,row?:Row) {
  const reorder = c.table==='Formats' && exactFields(c.value,['display_order'])
  if ((!reorder && c.table!=='Documents') || !c.previous) return encode(c.value)
  if (!row?.NumData) return fail('Kayıt verisi alınamadı.',409)
  const patch = c.value as Record<string,unknown>
  return encode({...decode<Record<string,unknown>>(row.NumData),...patch})
}
async function stage(db:Store,key:string,c:Change,links:Relations,row?:Row) {
  const payload = payloadFor(c,row)
  if (row?.NumPending===key && row?.NumNext===payload) return
  const changes = {NumPending:key,NumNext:payload}
  if (!c.previous && !row) {
    const fields = await links.columns(c.table,c.key,c.value)
    await db.create(lists[c.table],{Title:c.key,NumKey:c.key,...c.fields,...fields,...changes})
  } else if (row && c.previous?.Id===row.Id && row.etag===c.previous.etag && !row.NumPending) {
    await db.update(lists[c.table],row,changes)
  } else {
    fail('İşlemin dayandığı kayıt değiştirildi. Yönetici incelemesi gerekiyor.',409)
  }
}
async function verify(db:Store,key:string,c:Change,links:Relations,row?:Row) {
  if (!row || row.NumPending!==key || row.NumNext!==payloadFor(c,row) ||
    Object.entries(c.fields??{}).some(([name,value])=>name!=='NumDate' && row[name]!==value)) {
    return fail('Yazılan kayıt doğrulanamadı. İşlem yayımlanmadı.',409)
  }
  // Updates retain their committed projections until the publication switch.
  assertColumns(row,await links.columns(c.table,c.key,decode(c.previous?row.NumData:row.NumNext)))
  return row
}
async function eachGroup<T>(values:T[],action:(c:T)=>Promise<void>) {
  for(let index=0;index<values.length;index+=6) {
    const results = await Promise.allSettled(values.slice(index,index+6).map(action))
    for(const result of results) if (result.status==='rejected') throw result.reason
  }
}
// Share only reads within one phase. Every phase must see a fresh snapshot
// and every update still uses its individual ETag and post-write verification.
async function eachChange(db:Store, intent:Intent, changes:Change[],
  action:(change:Change,row?:Row)=>Promise<unknown>) {
  const batched = intent.kind==='reorder' ? 'Formats'
    : intent.kind==='issue' || intent.kind==='history' ? 'Documents' : undefined
  const lookup = batched && db.lookupMany?.bind(db)
  const size = lookup ? readBatchSize : changes.length || 1
  for (let i=0;i<changes.length;i+=size) {
    const group = changes.slice(i,i+size)
    const keys = group.filter(c=>c.table===batched).map(c=>c.key)
    const rows = batched && lookup && keys.length>1 ? await lookup(lists[batched],'NumKey',keys) : undefined
    await eachGroup(group,async c=>{
      const row = rows && c.table===batched ? rows.get(c.key) : await byKey(db,c.table,c.key)
      await action(c,row)
    })
  }
}

function exactFields(value:unknown,keys:string[]):value is Record<string,unknown> {
  return !!value && typeof value==='object' && Object.keys(value).length===keys.length
    && keys.every(k=>Object.hasOwn(value,k))
}
// A revision transaction may only retire its source, advance the original
// reservation, insert one document and update inventory (never a sequence).
function validRevisionPlan(changes:Change[],intent:Intent) {
  if (changes.length!==3 && changes.length!==4) return false
  const [root,...rest] = changes
  const stats = rest.pop()!
  const next = rest.pop()!
  const doc = next.value as import('../types/index.ts').GeneratedDocument
  if (stats.table!=='Sequences' || stats.key!=='counts' || stats.fields ||
      next.table!=='Documents' || next.previous || !doc || !validRevision(doc.revision_number) ||
      doc.revision_number<2 || !doc.is_latest || doc.is_historical!==false ||
      doc.generated_by!==intent.actor || doc.generated_by_username!==intent.username ||
      !validName(doc.document_name) || doc.name_revision!==0 || !isStatusCode(doc.status) || doc.status==='cancelled' ||
      'shared_note' in doc || 'channel' in doc || 'latest_revision' in doc ||
      next.fields?.NumFormat!==doc.format || next.fields?.NumDate!==doc.generated_at ||
      typeof next.fields?.NumNumber!=='string' || !next.fields.NumNumber.endsWith(':'+doc.revision_number)) return false
  if (root.table!=='Documents' || !root.previous || root.fields || !exactFields(root.value,['is_latest','latest_revision'])
      || root.value.is_latest!==false || root.value.latest_revision!==doc.revision_number) return false
  if (doc.revision_number===2) return rest.length===0
  const [prior] = rest
  return prior?.table==='Documents' && !!prior.previous && prior.key!==root.key && !prior.fields &&
    exactFields(prior.value,['is_latest']) && prior.value.is_latest===false
}
// Validate again when replaying a persisted plan. A note cannot create a document
// or modify its lifecycle, and a lifecycle change cannot replace its note.
function validDocumentChange(c:Change,intent:Intent) {
  if (intent.kind==='issue') return !c.previous && !(c.value as {is_historical?:boolean})?.is_historical
  if (intent.kind==='history') {
    const doc = c.value as import('../types/index.ts').GeneratedDocument
    return !c.previous && doc?.is_historical===true && doc.status==='active' &&
      doc.imported_by===intent.actor && doc.imported_by_username===intent.username &&
      doc.generated_by===null && doc.sequence_value===null && doc.generated_by_username==='' &&
      c.fields?.NumFormat===doc.format && c.fields?.NumDate===doc.generated_at && typeof c.fields?.NumNumber==='string'
  }
  if (!c.previous || c.fields) return false
  if (intent.kind==='name')
    return exactFields(c.value,['document_name','name_revision']) && validName(c.value.document_name) &&
      validRevision(c.value.name_revision)
  if (intent.kind!=='note') return exactFields(c.value,['status','used_at','cancelled_at','cancellation_reason'])
  if (!exactFields(c.value,['shared_note'])) return false
  const value = c.value.shared_note
  return exactFields(value,['note','note_revision','note_updated_at','note_updated_by_username'])
    && typeof value.note==='string' && [...value.note].length<=2000 && !value.note.includes('\0')
    && typeof value.note_revision==='number' && Number.isInteger(value.note_revision)
    && value.note_revision>0 && value.note_revision<=2**31-1
    && typeof value.note_updated_at==='string' && Number.isFinite(Date.parse(value.note_updated_at))
    && value.note_updated_by_username===intent.username
}
function validOrderChange(c:Change) {
  return !!c.previous && !c.fields && exactFields(c.value,['display_order'])
    && validDisplayOrder(c.value.display_order)
}
function checkPlan(changes:Change[],intent:Intent,transfer=false) {
  const allowed:Record<string,string[]> = {
    issue:['Documents','Sequences'],history:['Documents','Sequences'],status:['Documents','Sequences'],
    note:['Documents'],name:['Documents'],revise:['Documents','Sequences'],
    format:['Formats','FormatVersions','Sequences'],category:['Categories'],reorder:['Formats'],
    definition:['DocumentStatuses','Sequences'],
  }
  const transfers:Record<string,string[]> = {category:['Formats','FormatVersions'],definition:['Documents'],reorder:['Formats'],history:['Documents']}
  const tables = (transfer?transfers:allowed)[intent.kind]
  if(!changes.length || (['note','name'].includes(intent.kind) && changes.length!==1)
     || (intent.kind==='revise' && !validRevisionPlan(changes,intent))
     || changes.some(c=>!tables?.includes(c.table)
     || (c.table==='Documents' && intent.kind!=='revise' && !validDocumentChange(c,intent))
     || (intent.kind==='history' && c.table==='Sequences' && c.key!=='counts')
     || (intent.kind==='reorder' && !validOrderChange(c))
     || c.key===gateKey || Object.keys(c.fields??{}).some(k=>!['NumFormat','NumDate','NumNumber'].includes(k)))) {
    fail('Geçersiz işlem planı.',409)
  }
}
async function preflight(db:Store,intent:Intent,changes:Change[],links:Relations) {
  async function check(c:Change,row?:Row) {
    if (c.previous) {
      if (!row || row.Id!==c.previous.Id || row.NumPending || row.etag!==c.previous.etag || row.NumKey!==c.key)
        fail('Kayıt değişti.',409)
      await links.verify(c.table,row)
    }
    const payload = payloadFor(c,row)
    if (payload.length>63000) fail('İşlem alan sınırını aşıyor. Veri boyutunu azaltın.')
    if (c.table==='Formats' || (!c.previous && c.table!=='FormatVersions'))
      await links.columns(c.table,c.key,decode(payload))
  }
  if (intent.kind==='reorder') return eachChange(db,intent,changes,check)
  await eachGroup(changes,async c=>check(c,c.previous ? await db.get(lists[c.table],c.previous.Id) : undefined))
}

// The gate must fit a single Note field, even for transfers affecting every
// document. Save bounded pages in Operations, addressed by a hash of their
// contents and predecessor. Until the gate references them they are inert.
async function prepareTransfer(db:Store,operation:string,intent:Intent,transfer:AsyncIterable<Change>,links:Relations) {
  let head:string|undefined
  async function storePage(changes:Change[]):Promise<void> {
    const data = encode({operation,previous:head,changes})
    if (data.length>63000) {
      if (changes.length===1) fail('Aktarım kaydı alan sınırını aşıyor.')
      const middle = Math.floor(changes.length/2)
      await storePage(changes.slice(0,middle))
      return storePage(changes.slice(middle))
    }
    checkPlan(changes,intent,true)
    await preflight(db,intent,changes,links)
    head = 'transfer:' + await hash(data)
    const saved = await db.create(lists.Operations,{Title:head,NumKey:head,NumData:data,NumState:'Transfer'})
    if (saved.NumData!==data || saved.NumKey!==head) fail('Aktarım kaydı doğrulanamadı.',409)
  }
  let batch:Change[] = []
  for await (const c of transfer) {
    batch.push(c)
    if (batch.length===100) {
      await storePage(batch)
      batch = []
    }
  }
  if (batch.length) await storePage(batch)
  return head
}
async function* pages(db:Store,operation:string,intent:Intent,plan:Manifest) {
  yield plan.changes
  let key = plan.head
  while (key) {
    const row = await byKey(db,'Operations',key)
    if (row?.NumState!=='Transfer' || 'transfer:' + await hash(row.NumData) !== key) {
      return fail('Aktarım parçası doğrulanamadı.',409)
    }
    const page = decode<TransferPage>(row.NumData)
    if (page.operation!==operation) fail('Aktarım işlemi farklı.',409)
    checkPlan(page.changes,intent,true)
    yield page.changes
    key = page.previous
  }
}
async function compact(db:Store,key:string,c:Change,links:Relations,row?:Row) {
  const payload = payloadFor(c,row)
  const columns = await links.columns(c.table,c.key,decode(payload))
  if (row && !row.NumPending && row.NumData===payload) return assertColumns(row,columns)
  if (!row || row.NumPending!==key || row.NumNext!==payload) fail('Yayımlanan kayıt değiştirildi.',409)
  const saved = await db.update(lists[c.table],row,{...columns,NumData:row.NumNext,NumNext:null,NumPending:null})
  assertColumns(saved,columns)
}
/** The gate is the only publication point. Compaction and receipt finalization
 * are restartable. Never try another number after an uncertain write. */
async function finish(db:Store,locked:Row):Promise<string[]> {
  let current = locked
  const intent = pending(current)!
  const key = current.NumPending
  const plan = decode<Manifest>(current.NumNext)
  const links = relations(db)
  checkPlan(plan.changes,intent)
  let op = await byKey(db,'Operations',key)
  if (!op) op = await create(db,'Operations',key,{...intent,keys:plan.keys},{NumState:'Prepared'})
  if (decode(op.NumData).digest!==intent.digest) fail('İşlem özeti farklı.',409)
  if (intent.phase==='staging') {
    for await (const changes of pages(db,key,intent,plan)) {
      // A version may reference the format created by this very plan.
      await eachChange(db,intent,changes.filter(c=>c.table==='Formats'),(c,row)=>stage(db,key,c,links,row))
      await eachChange(db,intent,changes.filter(c=>c.table!=='Formats'),(c,row)=>stage(db,key,c,links,row))
    }
    for await (const changes of pages(db,key,intent,plan)) {
      await eachChange(db,intent,changes,(c,row)=>verify(db,key,c,links,row))
    }
    current = await db.update(lists.Sequences,current,{
      NumData:encode({...intent,phase:'published',revision:version(current)+1}),
    })
  }
  if(current.NumPending!==key || pending(current)?.phase!=='published') fail('İşlem sürümü değişti.',409)
  for await (const changes of pages(db,key,intent,plan)) {
    await eachChange(db,intent,changes,(c,row)=>compact(db,key,c,links,row))
  }
  if (!await byKey(db,'AuditLogs',key)) {
    await create(db,'AuditLogs',key,{actor:intent.actor,kind:intent.kind,started:intent.started,count:plan.keys.length})
  }
  if (op.NumState!=='Committed') await db.update(lists.Operations,op,{NumState:'Committed'})
  await db.update(lists.Sequences,current,idle(version(current)))
  return plan.keys
}

/** Only a planning lock with no durable changes may be cancelled. ETag
 * invalidation stops a delayed planner from writing after cancellation. */
export async function recover(session:Session,expected:Row) {
  const intent = canResume(session,expected)
  const current = await gate(session.db)
  if (current.etag!==expected.etag || current.NumPending!==expected.NumPending) fail('İşlem değişti, yenileyin.',409)
  if (intent.phase==='planning' && !current.NumNext) {
    await session.db.update(lists.Sequences,current,idle(version(current)))
    return []
  }
  return finish(session.db,current)
}
export async function transact(session:Session,kind:string,request:unknown,
  prepare:(now:Date)=>Promise<Plan>,requestId:string=crypto.randomUUID()) {
  if (!requestId.trim() || requestId.length>200) fail('Geçerli bir işlem anahtarı girin.')
  const {db,user} = session
  const key = await hash(canonical([user.id,requestId]))
  const intent:Intent = {kind,actor:user.id,username:user.username,started:db.now().toISOString(),
    phase:'planning',digest:await hash(canonical([kind,request]))}
  const lock = await reserve(session,key,intent)
  if (Array.isArray(lock)) return lock
  if (lock.NumPending!==key || pending(lock)?.phase!=='planning') fail('İşlem kilidi değişti.',409)
  let encoded:string
  try {
    const {changes,keys,transfer} = await prepare(db.now())
    checkPlan(changes,intent)
    const links = relations(db)
    await preflight(db,intent,changes,links)
    const head = transfer ? await prepareTransfer(db,key,intent,transfer,links) : undefined
    encoded = encode({changes,keys,head})
    if (encoded.length>63000) fail('İşlem alan sınırını aşıyor. Veri boyutunu azaltın.')
  } catch(ex) {
    await db.update(lists.Sequences,lock,idle(version(lock)))
    throw ex
  }
  const ready = await db.update(lists.Sequences,lock,{
    NumNext:encoded,NumData:encode({...intent,phase:'staging',revision:version(lock)}),
  })
  if (ready.NumPending!==key || pending(ready)?.phase!=='staging') fail('İşlem durumu değişti.',409)
  return finish(db,ready)
}
