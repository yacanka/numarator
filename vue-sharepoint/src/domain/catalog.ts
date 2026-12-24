import type { DocumentFormat, FormatCategory } from '../types/index.ts'
import type { Row, Store } from '../sharepoint/store.ts'
import { odataString, readBatchSize } from '../sharepoint/store.ts'
import { dateValues, groupedSelections, renderNumber, validateFormat } from '../engine/index.ts'
import { byKey, fail, lists, page, requireGrant, type Session } from './schema.ts'
import { change, consistent, gate, transact, visible } from './publication.ts'
import { counter, counts } from './counters.ts'
import { favoriteRanks } from './favorites.ts'
import { displayOrders } from './formatOrder.ts'

type Stored<T> = T & {deleted?:boolean}
type Category = Stored<FormatCategory>
type Format = Stored<DocumentFormat> & { display_order?: number }
type Filters = {page?:number;page_size?:number;category?:string;status?:string;search?:string;compact?:number;production?:number}

export async function catalog(db:Store,snapshot:Row,includeDeleted=false) {
  const [cats,rows,stats] = await Promise.all([
    db.rows(lists.Categories),db.rows(lists.Formats,{orderBy:'Id desc'}),counts(db,snapshot),
  ])
  const categories = new Map<string,Category>()
  for (const row of cats) {
    const c = visible<Category>(row,snapshot)
    if (c && (includeDeleted || !c.deleted)) categories.set(c.id,{...c,format_count:0,document_count:0})
  }
  const formats = new Map<string,Format>()
  for (const row of rows) {
    const f = visible<Format>(row,snapshot)
    if (!f || (f.deleted && !includeDeleted)) continue
    const cat = f.category && categories.get(f.category)
    const category = cat && !cat.deleted ? cat : undefined
    if (category && !f.deleted) {
      category.format_count = (category.format_count??0)+1
      category.document_count = (category.document_count??0)+(stats.value.formats[f.id]??0)
    }
    formats.set(f.id,{...f,category:category?.id??null,category_name:category?.name,
      category_color:category?.color,total_generated:stats.value.formats[f.id]??0})
  }
  return {categories,formats,stats:stats.value}
}
export function categoryList(s:Session) {
  requireGrant(s.user,'categories.view')
  return consistent(s.db,async snap=>[...(await catalog(s.db,snap)).categories.values()]
    .sort((a,b)=>a.order-b.order || a.name.localeCompare(b.name,'tr')))
}
export function formatList(s:Session,filters:Filters={},allowed?:string[]) {
  requireGrant(s.user,'formats.view')
  return consistent(s.db,async snap=>{
    const [{formats},ranks] = await Promise.all([
      catalog(s.db,snap),filters.production===1 ? favoriteRanks(s) : undefined,
    ])
    const text = filters.search?.toLocaleLowerCase('tr')
    const items = [...formats.values()].filter(f=>(!allowed || allowed.includes(f.id))
      && (!ranks || f.status==='active')
      && (!filters.status || f.status===filters.status)
      && (!filters.category || f.category===String(filters.category))
      && (!text || [f.name,f.code,f.description,...f.tags].join(' ').toLocaleLowerCase('tr').includes(text)))
    // Stable ties preserve the original descending list ID order for legacy rows.
    items.sort((a,b) => (ranks ? (ranks.get(a.id)??ranks.size)-(ranks.get(b.id)??ranks.size) : 0)
      || (a.display_order??0)-(b.display_order??0))
    const result = page(items,filters)
    return {...result,data:result.data.map(f=>{
      const item = filters.compact ? {id:f.id,code:f.code,name:f.name,status:f.status} :
        {...f,preview:renderNumber(f,{},s.user.username,0n,s.db.now(),true)}
      return ranks ? {...item,is_favorite:ranks.has(f.id)} : item
    })}
  })
}
type FormatOrder = { expected_ids: string[]; ids: string[] }

export async function reorderFormats(s:Session, input:FormatOrder) {
  requireGrant(s.user,'formats.edit')
  const {expected_ids, ids} = input
  if (!Array.isArray(expected_ids) || !Array.isArray(ids) || !ids.length || ids.length!==expected_ids.length)
    fail('Format listesi eksik.')
  const expected = new Set(expected_ids)
  if (new Set(ids).size!==ids.length || ids.some(id=>typeof id!=='string' || !expected.has(id)))
    fail('Her formatı tam bir kez seçin.')
  await transact(s,'reorder',input,async()=>{
    const snap = await gate(s.db)
    const rows = await s.db.rows(lists.Formats,{orderBy:'Id desc'})
    const entries = rows.flatMap(row=>{
      const format = visible<Format>(row,snap)
      return format && !format.deleted ? [{format,row}] : []
    }).sort((a,b)=>(a.format.display_order??0)-(b.format.display_order??0))
    if (entries.length!==ids.length || entries.some(({format},i)=>format.id!==expected_ids[i]))
      fail('Format sırası değişti. Listeyi yeniden yükleyin.',409)
    const byId = new Map(entries.map(entry=>[entry.format.id,entry]))
    const ordered = ids.map(id=>byId.get(id)!)
    const positions = displayOrders(ordered.map(({format})=>format.display_order??0))
    const changes = ordered.flatMap(({format,row},index)=>{
      const display_order = positions[index]
      return format.display_order===display_order ? [] :
        [change('Formats',format.id,{display_order},row)]
    })
    // Stage the remaining rows on bounded transfer pages. One gate publishes the entire order.
    if (!changes.length) return fail('Format sırası değişmedi.')
    const first = changes.splice(0,readBatchSize)
    async function* remaining() { yield* changes }
    return {changes:first,keys:[first[0].key],transfer:remaining()}
  })
}

export function requireFormat(formats:Map<string,Format>,id:string) {
  const f = formats.get(id)
  if (!f || f.deleted) return fail('Format bulunamadı.',404)
  return f
}
export async function detail(s:Session,id:string) {
  return consistent(s.db,async snap=>{
    const f = requireFormat((await catalog(s.db,snap)).formats,id)
    const now = s.db.now()
    return {...f,preview:renderNumber(f,{},s.user.username,0n,now,true),preview_dates:dateValues(now),
      current_sequence:groupedSelections(f.segments_config).length ? null
        : (await counter(s.db,snap,id,now)).current(f.sequence_reset_period)}
  })
}
export async function versions(s:Session,id:string) {
  requireGrant(s.user,'formats.view')
  return consistent(s.db,async snap=>(await s.db.rows(lists.FormatVersions,{
    filter:'NumFormat eq '+odataString(id),orderBy:'Id desc',
  })).map(row=>visible(row,snap)).filter(Boolean))
}
function verifyRevision(current?:number,expected?:number) {
  if (expected!==undefined && current!==expected) fail('Kayıt değişti. Sayfayı yenileyin.',409)
}
function versionChange(next:Format,action:string,username:string) {
  return change('FormatVersions',next.id+':'+next.revision,{
    version:next.revision,created_at:next.updated_at,created_by:username,action,config:next,segments_config:next.segments_config,
  },undefined,{NumFormat:next.id})
}

async function* moveFormats(s:Session,formats:Map<string,Format>,snap:Row,source:string,target:string|null,now:Date) {
  for (const f of formats.values()) {
    if (f.deleted || f.category!==source) continue
    const row = await byKey(s.db,'Formats',f.id)
    const current = visible<Format>(row,snap)
    if (!row || !current || current.category!==source || current.revision!==f.revision) {
      return fail('Bağlı format değişti. Sayfayı yenileyin.',409)
    }
    const next = {...current,category:target,updated_at:now.toISOString(),revision:(current.revision??0)+1}
    yield change('Formats',f.id,next,row)
    yield versionChange(next,'edit',s.user.username)
  }
}

type CategoryInput = Partial<Category> & {
  replacement?:string|null; expected_format_count?:number; expected_document_count?:number
}
export async function saveCategory(s:Session,id:string|undefined,input:CategoryInput,remove=false) {
  requireGrant(s.user,'categories.manage')
  if (remove && !id) fail('Silinecek kategoriyi seçin.')
  const key = id || crypto.randomUUID()
  let result:Category|undefined
  await transact(s,'category',{key,input,remove},async now=>{
    const snap = await gate(s.db)
    const {categories,formats} = await catalog(s.db,snap,true)
    const previous = categories.get(key)
    if (id && (!previous || previous.deleted)) fail('Kategori bulunamadı.',404)
    verifyRevision(previous?.revision,input.revision)
    const {name,code,color,icon,order} = {name:'',code:'',color:'#1890ff',icon:'',order:0,...previous,...(remove?{}:input)}
    if (typeof name!=='string' || !name.trim() || name.length>100 || typeof code!=='string' || !/^[A-Z0-9_]{1,50}$/.test(code) ||
      typeof icon!=='string' || typeof color!=='string' || !/^#[0-9a-f]{6}$/i.test(color) || !Number.isSafeInteger(order)) {
      fail('Kategori alanlarını kontrol edin.')
    }
    if ([...categories.values()].some(c=>c.id!==key && !c.deleted && (c.code===code || c.name===name.trim())))
      fail('Kategori adı veya kodu kullanılıyor.',409)
    result = {id:key,name:name.trim(),code,color,icon,order,deleted:remove,revision:(previous?.revision??0)+1}
    const row = previous ? await byKey(s.db,'Categories',key) : undefined
    const plan = {keys:[key],changes:[change('Categories',key,result,row)]}
    if (!remove || !previous) return plan
    const {replacement,expected_format_count,expected_document_count} = input
    if ((expected_format_count!==undefined && expected_format_count!==previous.format_count) ||
        (expected_document_count!==undefined && expected_document_count!==previous.document_count)) {
      fail('Bağlı kayıt sayısı değişti. Listeyi yenileyin.',409)
    }
    if (replacement!==undefined && replacement!==null &&
        (replacement===key || !categories.has(replacement) || categories.get(replacement)?.deleted)) fail('Geçersiz hedef kategori.')
    if (!previous.format_count) return plan
    if (replacement===undefined) return fail('Önce bağlı formatlar için bir hedef kategori seçin.',409)
    return {...plan,transfer:moveFormats(s,formats,snap,key,replacement,now)}
  })
  return result
}
type Action = 'create'|'edit'|'duplicate'|'activate'|'deactivate'|'delete'
function duplicated(f:Format,used:Set<string>):Partial<Format> {
  for(let i=1;i<=10000;i++) {
    const suffix = '_COPY'+(i===1?'':i)
    const code = f.code.slice(0,50-suffix.length)+suffix
    if (!used.has(code)) return {...f,code,name:f.name.slice(0,92)+' (Kopya)',status:'draft'}
  }
  return fail('Benzersiz kopya adı bulunamadı.')
}
function checkGrouping(source:Format,next:Format) {
  if (!source.total_generated || !Array.isArray(next.segments_config)) return
  const keys = (f:Format)=>groupedSelections(f.segments_config).map(s=>s.config.key).sort()
  const previous = keys(source)
  if (JSON.stringify(previous)!==JSON.stringify(keys(next)) ||
      (previous.length && !next.segments_config.some(s=>s?.type==='sequence'))) {
    fail('Bu formatla numara üretildiği için sayaç gruplandırması değiştirilemez. Farklı bir yapılandırma için formatı kopyalayabilirsiniz.',409)
  }
}

export async function saveFormat(s:Session,action:Action,id?:string,input:Partial<DocumentFormat>={}) {
  const grant = {create:'create',edit:'edit',duplicate:'create',activate:'activate',deactivate:'activate',delete:'delete'}
  requireGrant(s.user,'formats.'+grant[action])
  if (input.status && !(action==='create' && input.status==='draft')) requireGrant(s.user,'formats.activate')
  const fresh = action==='create' || action==='duplicate'
  const key = fresh ? crypto.randomUUID() : id!
  await transact(s,'format',{action,id,input},async now=>{
    const {categories,formats} = await catalog(s.db,await gate(s.db),true)
    const source = action!=='create' ? requireFormat(formats,id!) : undefined
    verifyRevision(source?.revision,input.revision)
    if (action==='delete' && source?.total_generated) fail('Belge üretilen format silinemez.',409)
    const used = new Set([...formats.values()].filter(f=>f.id!==key).map(f=>f.code))
    const data = action==='duplicate'?duplicated(source!,used):{...source,...input}
    const status = action==='activate'?'active':action==='deactivate'?'deprecated':data.status??'draft'
    const timestamp = now.toISOString()
    const next:Format = {
      id:key,code:data.code?.trim()??'',name:data.name?.trim()??'',description:data.description??'',
      status,category:data.category || null,tags:data.tags??[],segments_config:data.segments_config??[],
      sequence_reset_period:data.sequence_reset_period??'never',sequence_start:data.sequence_start??1,
      sequence_step:data.sequence_step??1,validation_regex:data.validation_regex??'',example_output:data.example_output??'',
      display_order:fresh ? 1+[...formats.values()].reduce((max,f)=>Math.max(max,f.display_order??0),0)
        : source!.display_order,
      total_generated:0,preview:'',created_at:fresh?timestamp:source!.created_at,updated_at:timestamp,
      revision:fresh?1:(source?.revision??0)+1,deleted:action==='delete',
    }
    if (used.has(next.code)) fail('Format kodu kullanılıyor.',409)
    if (next.category && (!categories.has(next.category)||categories.get(next.category)?.deleted)) fail('Geçersiz kategori.')
    if (!Array.isArray(next.tags)||next.tags.some(t=>typeof t!=='string')) fail('Geçersiz etiketler.')
    if (!fresh && source) checkGrouping(source,next)
    validateFormat(next)
    const changes = [change('Formats',key,next,fresh?undefined:await byKey(s.db,'Formats',key))]
    changes.push(versionChange(next,action,s.user.username))
    return {changes,keys:[key]}
  })
  return action==='delete'?null:detail(s,key)
}
