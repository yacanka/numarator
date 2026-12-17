import type { DocumentStatus } from '../types/index.ts'
import { odataString, type Store, type Row } from '../sharepoint/store.ts'
import { byKey, fail, lists, normalized, requireGrant, type Session } from './schema.ts'
import { change, consistent, gate, transact, visible } from './publication.ts'
import { counts, statusTotals, transferCount } from './counters.ts'
import { isStatusCode, isSystemCode, lifecycle, systemStatuses, type StatusDefinition } from './statusDefinitions.ts'

function validateFields({name,color,order}: Pick<DocumentStatus,'name'|'color'|'order'>) {
  if (typeof name!=='string' || !name.trim() || [...name].length>100 ||
      typeof color!=='string' || !/^#[0-9a-f]{6}$/i.test(color) ||
      !Number.isSafeInteger(order) || order<0 || order>2147483647) fail('Durum alanlarını kontrol edin.')
}

function definition(row:Row|undefined,snap:Row) {
  const def = visible<StatusDefinition>(row,snap)
  if (!def || def.deleted) return
  if (!isStatusCode(def.code) || def.code!==row?.NumKey || def.system!==isSystemCode(def.code)
      || !Number.isSafeInteger(def.revision) || def.revision<1) fail('Durum tanımı doğrulanamadı.',409)
  validateFields(def)
  return def
}

export async function requireStatus(db:Store,snap:Row,code:string) {
  if (!isStatusCode(code) || !definition(await byKey(db,'DocumentStatuses',code),snap)) {
    fail('Geçersiz durum. Listeyi yenileyin.')
  }
}

export async function statusCatalog(db:Store,snap:Row) {
  const result = new Map<string,StatusDefinition>()
  for (const row of await db.rows(lists.DocumentStatuses)) {
    const def = definition(row,snap)
    if (def) result.set(def.code,def)
  }
  if (systemStatuses.some(item=>!result.has(item.code))) fail('Sistem durumu eksik. Kurulumu denetleyin.',409)
  return result
}
function describe({code,name,color,order,system,revision}:StatusDefinition,document_count:number):DocumentStatus {
  return {code,name,color,order,system,revision,document_count}
}
export function statusList({db,user}:Session) {
  const readers = ['categories.view','documents.view','dashboard.view','numbers.generate']
  if (!user.is_staff && !user.permissions?.some(grant=>readers.includes(grant))) fail('Durumları görüntüleme yetkiniz yok.',403)
  return consistent(db,async snap=>{
    const [definitions,stats] = await Promise.all([statusCatalog(db,snap),counts(db,snap)])
    const totals = statusTotals(stats.value)
    return [...definitions.values()].map(def=>describe(def,totals[def.code]??0))
      .sort((a,b)=>a.order-b.order || a.name.localeCompare(b.name,'tr'))
  })
}

// Restrict each indexed query to an ID window under the list threshold. Only
// the lifecycle patch and source ETag need to survive a transfer interruption.
async function* moveDocuments(db:Store,snap:Row,source:string,expected:number,patch:ReturnType<typeof lifecycle>) {
  const statusFilter = 'NumStatus eq '+odataString(source)
  if (expected===0) {
    const [unexpected] = await db.rows(lists.Documents,{filter:statusFilter,select:['Id'],top:1})
    if (unexpected) fail('Belge sayısı tutarsız. İlişkileri denetleyin.',409)
    return
  }
  const [last] = await db.rows(lists.Documents,{select:['Id'],orderBy:'Id desc',top:1})
  let moved = 0
  for (let start=1;start<=(last?.Id??0);start+=500) {
    const filter = 'Id ge '+start+' and Id le '+(start+499)+' and '+statusFilter
    const rows = await db.rows(lists.Documents,{filter})
    for (const row of rows) {
      moved++
      if (visible<{status:string}>(row,snap)?.status!==source || moved>expected) {
        fail('Belge durumu veya sayacı tutarsız. İlişkileri denetleyin.',409)
      }
      yield change('Documents',row.NumKey,patch,row)
    }
  }
  if (moved!==expected) fail('Belge sayısı tutarsız. İlişkileri denetleyin.',409)
}

type Input = Partial<DocumentStatus> & {replacement?:string;reason?:string;expected_document_count?:number}
function buildDefinition(definitions:Map<string,StatusDefinition>,code:string,input:Input,remove:boolean):StatusDefinition {
  const previous = definitions.get(code)
  if (previous && input.revision!==previous.revision) fail('Durum değişti. Sayfayı yenileyin.',409)
  if (input.code!==undefined && input.code!==code) fail('Durum kodu değiştirilemez.')
  const fields = {name:'',color:'#2080f0',order:0,...previous,...(remove?{}:input)}
  validateFields(fields)
  const name = fields.name.trim().normalize('NFC')
  if ([...definitions.values()].some(d=>d.code!==code && normalized(d.name)===normalized(name))) {
    fail('Bu durum adı kullanılıyor.',409)
  }
  return {code,name,color:fields.color,order:fields.order,system:isSystemCode(code),
    revision:(previous?.revision??0)+1,deleted:remove}
}

function validateTransfer(definitions:Map<string,StatusDefinition>,def:StatusDefinition,input:Input,count:number) {
  if (def.system) fail('Sistem durumu silinemez.',409)
  if (input.expected_document_count!==undefined && input.expected_document_count!==count) {
    fail('Bağlı belge sayısı değişti. Listeyi yenileyin.',409)
  }
  const {replacement,reason=''} = input
  if (count && !replacement) fail('Bağlı belgeler için başka bir durum seçin.',409)
  if (replacement!==undefined && (replacement===def.code || !definitions.has(replacement))) fail('Geçersiz hedef durum.')
  if (typeof reason!=='string' || [...reason].length>500) fail('Açıklama en fazla 500 karakter olmalıdır.')
  return {replacement,reason}
}

export async function saveStatus(s:Session,id:string|undefined,input:Input,remove=false) {
  requireGrant(s.user,'categories.manage')
  if (remove && !id) return fail('Silinecek durumu seçin.')
  const code = id ?? 'custom_'+crypto.randomUUID().replaceAll('-','').slice(0,12)
  let saved:DocumentStatus|undefined
  await transact(s,'definition',{code,input,remove},async now=>{
    const snap = await gate(s.db)
    const [definitions,stats] = await Promise.all([statusCatalog(s.db,snap),counts(s.db,snap)])
    if (id && !definitions.has(code)) return fail('Durum bulunamadı.',404)
    const def = buildDefinition(definitions,code,input,remove)
    const row = await byKey(s.db,'DocumentStatuses',code)
    if (id ? definition(row,snap)?.revision!==input.revision : !!row) fail('Durum değişti. Sayfayı yenileyin.',409)
    const changes = [change('DocumentStatuses',code,def,row)]
    const count = statusTotals(stats.value)[code]??0
    saved = describe(def,remove?0:count)
    if (!remove) return {changes,keys:[code]}
    const {replacement,reason} = validateTransfer(definitions,def,input,count)
    if (replacement) {
      requireGrant(s.user,replacement==='cancelled'?'numbers.cancel':'numbers.status')
      transferCount(stats.value,code,replacement,count)
      changes.push(stats.save())
    }
    return {changes,keys:[code],transfer:moveDocuments(s.db,snap,code,count,lifecycle(replacement??code,now,reason))}
  })
  return saved!
}
