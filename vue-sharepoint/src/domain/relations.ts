import type { Row, Store } from '../sharepoint/store.ts'
import { byKey, decode, fail, lists, type Table } from './schema.ts'
import { isStatusCode, statusColumns } from './statusDefinitions.ts'

type Columns = Record<string,string|number|null>
const label = (value:string) => value.slice(0,255).replace(/[\uD800-\uDBFF]$/,'')

export function assertColumns(row:Row, columns:Columns) {
  for (const [field,expected] of Object.entries(columns)) {
    if ((row[field]??null)!==expected) fail('İlişki veya sütun uyuşmazlığı · kayıt '+row.Id+' · '+field,409)
  }
}

export function attachmentColumns(parent:Row,data:any):Columns {
  if (!parent.NumKey) return fail('Belge anahtarı eksik.',409)
  return {Title:data.original_name,NumFileName:data.original_name,NumStatus:data.state,
    NumDocument:String(parent.Id),DocumentLookupId:parent.Id,NumDocumentKey:parent.NumKey}
}

// Cache parent lookups only for a single operation or audit. Resolve IDs from
// the target web, never from a client-provided lookup ID or display name.
export function relations(db:Store) {
  const cache = new Map<string,Promise<Row>>()
  function parent(table:'Formats'|'Categories',key:string) {
    const name = table+':'+key
    if (!cache.has(name)) cache.set(name,(async()=>{
      const row = await byKey(db,table,key)
      if (!row || row.NumKey!==key || decode(row.NumNext||row.NumData).id!==key)
        return fail('Bağlı kayıt bulunamadı · '+lists[table]+' · '+key,409)
      return row
    })())
    return cache.get(name)!
  }
  async function columns(table:Table,key:string,data:any):Promise<Columns> {
    switch (table) {
      case 'DocumentStatuses':
        if (!isStatusCode(key) || data.code!==key) return fail('Durum kodu farklı · '+key,409)
        return statusColumns(data)
      case 'Categories':
      case 'Formats': {
        if (data.id!==key) return fail('Kayıt anahtarı farklı · '+key,409)
        const result:Columns = {Title:data.name,NumCode:data.code,NumName:data.name,
          NumStatus:data.deleted?'deleted':data.status??'active'}
        if (table==='Formats') {
          const category = data.category ? await parent('Categories',data.category) : null
          result.NumCategory = category?.NumKey??null
          result.CategoryLookupId = category?.Id??null
        }
        return result
      }
      case 'FormatVersions': {
        const f = await parent('Formats',data.config.id)
        if (key!==f.NumKey+':'+data.version) return fail('Sürüm anahtarı farklı · '+key,409)
        return {Title:data.config.code+' v'+data.version,NumVersion:String(data.version),
          NumCode:data.config.code,NumFormat:f.NumKey,FormatLookupId:f.Id}
      }
      case 'Documents': {
        const f = await parent('Formats',data.format)
        const imported = data.is_historical === true
        if (imported && (data.sequence_value !== null || data.generated_by !== null ||
            data.generated_by_username !== '' || !Number.isSafeInteger(data.imported_by) || data.imported_by < 1 ||
            !data.imported_by_username || !Number.isFinite(Date.parse(data.imported_at))))
          return fail('Geçmiş belge aktarım bilgileri eksik.',409)
        return {Title:label(data.document_number),NumDocumentNumber:label(data.document_number),
          NumFormat:f.NumKey,FormatLookupId:f.Id,NumStatus:data.status,NumSequence:data.sequence_value==null?null:String(data.sequence_value),
          NumActor:imported?null:String(data.generated_by),GeneratedById:data.generated_by,NumLogin:imported?null:label(data.generated_by_username),
          NumReference:data.external_reference||null}
      }
      case 'Sequences':
        if (key.startsWith('counter:')) {
          const match = /^counter:([^:]+)(?::[0-9a-f]{64})?$/.exec(key)
          if (!match) return fail('Geçersiz sayaç anahtarı.',409)
          return {NumFormat:(await parent('Formats',match[1])).NumKey}
        }
        return {}
      default: return {}
    }
  }
  async function verify(table:Table,row:Row) {
    assertColumns(row,await columns(table,row.NumKey,decode(row.NumData)))
  }
  return {columns,verify}
}
export type Relations = ReturnType<typeof relations>
