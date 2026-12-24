import type { ListSpec, FieldSpec } from '../sharepoint/provision.ts'
import { groups, lists, names, type Table } from '../sharepoint/names.ts'
import { odataString, SpError, type Store, type Row } from '../sharepoint/store.ts'
import { strFromU8, strToU8, zlibSync, unzlibSync } from 'fflate'
import { statusColumns, systemStatuses } from './statusDefinitions.ts'

export { groups, lists, names, prefix, type Table } from '../sharepoint/names.ts'
// Older clients omit historical imports from the daily counts used by the dashboard.
export const schemaVersion = '13'
const labels: Record<Table, string> = {
  Categories: 'Kategoriler', Formats: 'Formatlar', FormatVersions: 'Format sürümleri',
  Sequences: 'Sayaçlar', Documents: 'Belgeler', Operations: 'İşlemler', Attachments: 'Ekler',
  Roles: 'Roller', Users: 'Kullanıcılar', Integrations: 'Entegrasyonlar',
  AuditLogs: 'Denetim günlükleri', Settings: 'Ayarlar', Profiles: 'Profiller',
  DocumentStatuses: 'Belge durumları', SavedLists: 'Kişisel seçim listeleri', Favorites: 'Favori formatlar',
  Announcements: 'Duyurular', AnnouncementReads: 'Duyuru okuma kayıtları',
  SegmentFavorites: 'Favori segment türleri',
  Feedback: 'Geri bildirimler', FeedbackReads: 'Yanıt okuma kayıtları',
}
export const directory = {
  adminGroup: groups.admin,
  labels: new Map(names.map(name => [lists[name], labels[name]])),
}
const indexed = (name: string, unique = false): FieldSpec => ({ name, type: 'Text', indexed: true, unique })
const note = (name: string): FieldSpec => ({ name, type: 'Note' })
const text = (name:string):FieldSpec => ({name,type:'Text'})
const link = (name:string,target:Table):FieldSpec => ({
  name,type:'Lookup',target:lists[target],indexed:true,
})
const projections:Partial<Record<Table,FieldSpec[]>> = {
  Sequences:[text('NumSchema'),indexed('NumFormat')],
  Categories:[indexed('NumCode'),text('NumName'),text('NumStatus')],
  DocumentStatuses:[indexed('NumCode'),text('NumName'),text('NumStatus')],
  Formats:[indexed('NumCode'),text('NumName'),indexed('NumStatus'),indexed('NumCategory'),link('CategoryLookup','Categories')],
  FormatVersions:[link('FormatLookup','Formats'),text('NumVersion'),text('NumCode')],
  Documents:[link('FormatLookup','Formats'),indexed('NumDocumentNumber'),indexed('NumStatus'),
    indexed('NumActor'),indexed('NumReference'),text('NumSequence'),text('NumLogin'),
    {name:'GeneratedBy',type:'User'}],
  Attachments:[indexed('NumDocumentKey'),link('DocumentLookup','Documents'),text('NumFileName'),text('NumStatus')],
  Users:[indexed('NumRole'),link('RoleLookup','Roles'),text('NumLogin'),indexed('NumRoleCode')],
  Roles:[indexed('NumCode'),text('NumName')],
  Announcements:[indexed('NumStatus')],
  AnnouncementReads:[indexed('NumRecipient')],
  Feedback:[indexed('NumStatus'),note('NumReplies')],
}
const acl: Record<Exclude<Table,'Feedback'|'FeedbackReads'>, string[]> = {
  Categories:[groups.designer], Formats:[groups.designer], FormatVersions:[groups.designer],
  Documents:[groups.writer], Operations:[groups.writer,groups.designer],
  Sequences:[groups.writer,groups.designer], AuditLogs:[groups.writer,groups.designer,groups.uploader],
  Attachments:[groups.uploader], Users:[], Roles:[], Integrations:[], Settings:[], Profiles:[groups.reader],
  DocumentStatuses:[groups.designer], SavedLists:[groups.designer], Favorites:[groups.writer],
  Announcements:[], AnnouncementReads:[groups.reader],
  SegmentFavorites:[groups.designer],
}
export const schema: ListSpec[] = names.map(table => {
  // Only the owners group may edit submissions. Receipts are append-only too.
  if (table==='Feedback' || table==='FeedbackReads') {
    const fields: FieldSpec[] = [{...indexed('NumKey'),required:true},...(projections[table]??[])]
    if (table==='Feedback') fields.push(note('NumData'))
    return {title:lists[table],fields,read:[],write:[],submit:[groups.reader],ownItems:true}
  }
  // SharePoint 2019 can reject unique columns on author-only lists (ReadSecurity=2).
  const ownItems = table==='SavedLists' || table==='Favorites' || table==='AnnouncementReads' || table==='SegmentFavorites'
  const fields: FieldSpec[] = [{...indexed('NumKey',!ownItems),required:true},note('NumData')]
  if (['Categories','Formats','FormatVersions','Sequences','Documents','Operations','DocumentStatuses'].includes(table)) {
    fields.push(note('NumNext'),indexed('NumPending'))
  }
  if (table === 'Documents') fields.push(indexed('NumNumber',true),indexed('NumFormat'),
    {name:'NumDate',type:'DateTime',indexed:true})
  if (table === 'FormatVersions') fields.push(indexed('NumFormat'))
  if (table === 'Attachments') fields.push(indexed('NumDocument'))
  if (table === 'Operations') fields.push(indexed('NumState'))
  fields.push(...(projections[table]??[]))
  const read = ownItems ? [] : table === 'Attachments' ? [groups.downloader] :
    table === 'AuditLogs' ? [] : [groups.reader]
  return {title:lists[table],fields,read,write:[...acl[table],groups.admin],attachments:table === 'Attachments',
    ownItems}
})

export function fail(message: string, status = 400): never { throw new SpError(message, status) }
export function normalized(name: string) {
  return name.normalize('NFC').toLowerCase().replace(/\u0307/g, '').trim().replace(/\s+/g, ' ')
}
export function requireGrant(user: {is_staff:boolean;permissions?:string[]}, grant:string) {
  if (!user.is_staff && !user.permissions?.includes(grant)) fail('Bu işlem için yetkiniz yok.',403)
}
export async function byKey(db:Store,table:Table,key:string):Promise<Row | undefined> {
  return (await db.rows(lists[table],{filter:'NumKey eq ' + odataString(key),top:1}))[0]
}

export function encode(value: unknown): string {
  const json = JSON.stringify(value)
  if (json.length < 30000) return json
  // Repeated context across a large batch compresses particularly well.
  const bytes = zlibSync(strToU8(json))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return '~' + btoa(binary)
}
export function decode<T = any>(text:string): T {
  const json = text.startsWith('~')
    ? strFromU8(unzlibSync(Uint8Array.from(atob(text.slice(1)), c => c.charCodeAt(0))))
    : text
  return JSON.parse(json)
}
export async function hash(text:string):Promise<string> {
  const result = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(result), b => b.toString(16).padStart(2,'0')).join('')
}
export function canonical(value:unknown):string {
  return JSON.stringify(value, (_,obj) => obj && typeof obj === 'object' && !Array.isArray(obj)
    ? Object.fromEntries(Object.keys(obj).sort().map(key => [key,obj[key]])) : obj)
}
export function create(db:Store,table:Table,key:string,data:unknown,extra:Record<string,unknown>={}) {
  return db.create(lists[table], {Title:key,NumKey:key,NumData:encode(data),...extra})
}
export const gateKey = 'publication'
export async function seedStatuses(db:Store) {
  for (const [order,item] of systemStatuses.entries()) {
    if (await byKey(db,'DocumentStatuses',item.code)) continue
    const def = {...item,order,revision:1,system:true,deleted:false}
    await create(db,'DocumentStatuses',item.code,def,statusColumns(def))
  }
}
export async function initializeGate(db:Store,ready=true) {
  if (await byKey(db,'Sequences',gateKey)) return
  if (ready) await seedStatuses(db)
  await create(db,'Sequences',gateKey,{revision:0},{NumSchema:ready?schemaVersion:null})
}

export type Session = {
  user:import('../types/index.ts').User
  db:Store
  /** Called once when a publication has to wait. Its cleanup runs on every exit. */
  onPublicationWait?:()=>()=>void
}
type PageOptions = {page?:number;page_size?:number}
export function pageBounds(filters:PageOptions) {
  const size = Math.max(1,Math.min(100,filters.page_size || 20))
  const current = Math.max(1,filters.page || 1)
  if (!Number.isSafeInteger(current) || !Number.isSafeInteger(size)) fail('Geçersiz sayfa boyutu veya numarası.')
  return {size,current,start:(current-1)*size}
}
export function page<T>(rows:T[],filters:PageOptions={},count=rows.length,alreadyPaged=false) {
  const {size,current,start} = pageBounds(filters)
  const totalPages = Math.max(1,Math.ceil(count/size))
  if (current>totalPages) fail('Sayfa bulunamadı.',404)
  return {success:true, data:alreadyPaged ? rows : rows.slice(start,start+size),
    pagination:{count, page_size:size,total_pages:totalPages,current_page:current,
      next:current*size<count?'?page='+(current+1):null,previous:current>1?'?page='+(current-1):null}}
}
