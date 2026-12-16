import { SpError, type Store, type Row } from '../sharepoint/store.ts'
import { assertColumns, relations, type Relations } from './relations.ts'
import { byKey, canonical, create, decode, encode, fail, gateKey, hash, lists, type Session } from './schema.ts'

type Writable = 'Documents'|'Sequences'|'Formats'|'FormatVersions'|'Categories'
export type Change = {
  table: Writable; key: string; value: unknown
  previous?: {Id:number;etag:string}
  fields?: Record<string,unknown>
}
export type Plan = {changes:Change[]; keys:string[]}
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
  if (row.NumState!=='Committed') fail('Bu istek henüz tamamlanmadı. Kurtarma ekranını kontrol edin.',409)
  return data.keys
}

async function reserve(session:Session,key:string,intent:Intent) {
  const {db} = session
  const deadline = Date.now()+300000
  // Single compare-and-swap across formats also serializes two formats that
  // can render identical numbers. A browser timeout never steals a reservation.
  for (let attempt=0; ;attempt++) {
    const current = await gate(db)
    const previous = !current.NumPending || current.NumPending===key || !attempt
      ? await byKey(db,'Operations',key) : undefined
    if (previous && (previous.NumState==='Committed'||current.NumPending!==key)) return receipt(previous,intent.digest)
    if (!current.NumPending && !previous) {
      try {
        return await db.update(lists.Sequences,current,{
          NumPending:key,NumData:encode({...intent,revision:version(current)}),
        })
      } catch (ex) {
        if (!(ex instanceof SpError) || ex.status!==412) throw ex
      }
    }
    if (Date.now()>deadline) fail('Başka bir işlem sürüyor. Kurtarma ekranını kontrol edin.',409)
    const wait = Math.min(2500,5 * (attempt+1)**2)
    await new Promise(resolve=>setTimeout(resolve,wait*(0.7+Math.random()*0.6)))
  }
}

const idle = (revision:number) => ({NumPending:null,NumNext:null,NumData:encode({revision})})
function canResume(session:Session,row:Row) {
  const intent = pending(row)
  if (!intent) return fail('Kurtarılacak işlem kalmadı.',409)
  if (session.user.id!==intent.actor && !session.user.is_superuser) fail('İşlemi başlatan kullanıcı veya site sahibi gerekli.',403)
  return intent
}
// A status plan carries only the mutable columns. Rebuild from the committed
// row at its checked ETag, preserving large and distinct metadata across recovery.
function payloadFor(c:Change,row?:Row) {
  if (c.table!=='Documents' || !c.previous) return encode(c.value)
  if (!row?.NumData) return fail('Belge verisi alınamadı.',409)
  const patch = c.value as Record<string,unknown>
  const keys = ['status','used_at','cancelled_at','cancellation_reason']
  if (Object.keys(patch).length!==keys.length || !keys.every(k=>Object.hasOwn(patch,k))) fail('Durum alanları geçersiz.')
  return encode({...decode<Record<string,unknown>>(row.NumData),...patch})
}
async function stage(db:Store,key:string,c:Change,links:Relations) {
  const row = await byKey(db,c.table,c.key)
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
async function verify(db:Store,key:string,c:Change,links:Relations) {
  const row = await byKey(db,c.table,c.key)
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
function checkPlan(plan:Plan,intent:Intent) {
  const allowed:Record<string,string[]> = {
    issue:['Documents','Sequences'],status:['Documents','Sequences'],
    format:['Formats','FormatVersions','Sequences'],category:['Categories'],
  }
  if(!plan.changes.length || plan.changes.some(c=>!allowed[intent.kind]?.includes(c.table)
     || c.key===gateKey || Object.keys(c.fields??{}).some(k=>!['NumFormat','NumDate','NumNumber'].includes(k)))) {
    fail('Geçersiz işlem planı.',409)
  }
}
/** The gate is the only publication point. Compaction and receipt finalization
 * are restartable. Never try another number after an uncertain write. */
async function finish(db:Store,locked:Row):Promise<string[]> {
  let current = locked
  const intent = pending(current)!
  const key = current.NumPending
  const plan = decode<Plan>(current.NumNext)
  const links = relations(db)
  checkPlan(plan,intent)
  let op = await byKey(db,'Operations',key)
  if (!op) op = await create(db,'Operations',key,{...intent,keys:plan.keys},{NumState:'Prepared'})
  if (decode(op.NumData).digest!==intent.digest) fail('İşlem özeti farklı.',409)
  if (intent.phase==='staging') {
    // A version may reference the format created by this very plan.
    for (const c of plan.changes.filter(c=>c.table==='Formats')) await stage(db,key,c,links)
    await eachGroup(plan.changes.filter(c=>c.table!=='Formats'),c=>stage(db,key,c,links))
    await eachGroup(plan.changes,async c=>{await verify(db,key,c,links)})
    current = await db.update(lists.Sequences,current,{
      NumData:encode({...intent,phase:'published',revision:version(current)+1}),
    })
  }
  if(current.NumPending!==key || pending(current)?.phase!=='published') fail('İşlem sürümü değişti.',409)
  await eachGroup(plan.changes,async c=>{
    const row = await byKey(db,c.table,c.key)
    const payload = payloadFor(c,row)
    const columns = await links.columns(c.table,c.key,decode(payload))
    if (row && !row.NumPending && row.NumData===payload) return assertColumns(row,columns)
    if (!row || row.NumPending!==key || row.NumNext!==payload) fail('Yayımlanan kayıt değiştirildi.',409)
    const saved = await db.update(lists[c.table],row,{...columns,NumData:row.NumNext,NumNext:null,NumPending:null})
    assertColumns(saved,columns)
  })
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
  let plan:Plan
  let encoded:string
  try {
    plan = await prepare(db.now())
    checkPlan(plan,intent)
    const links = relations(db)
    await eachGroup(plan.changes,async c=>{
      if (c.previous) {
        const row = await db.get(lists[c.table],c.previous.Id)
        if (row.etag!==c.previous.etag || row.NumKey!==c.key) fail('Kayıt değişti.',409)
        await links.verify(c.table,row)
      }
      if (c.table==='Formats' || (!c.previous && c.table!=='FormatVersions'))
        await links.columns(c.table,c.key,c.value)
    })
    encoded = encode(plan)
    if (encoded.length>63000 || plan.changes.some(c=>encode(c.value).length>63000))
      fail('İşlem SharePoint alan sınırını aşıyor. Veri boyutunu azaltın.')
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
