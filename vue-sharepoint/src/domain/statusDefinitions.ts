import type { DocumentStatus } from '../types/index.ts'

export const systemStatuses = [
  {code:'active',name:'Aktif',color:'#18a058'},
  {code:'used',name:'Kullanıldı',color:'#2080f0'},
  {code:'cancelled',name:'İptal Edildi',color:'#d03050'},
  {code:'expired',name:'Süresi Doldu',color:'#f0a020'},
] as const
export type SystemCode = typeof systemStatuses[number]['code']
export type StatusDefinition = Omit<DocumentStatus,'revision'|'document_count'> & {revision:number;deleted:boolean}

export function isSystemCode(code:string):code is SystemCode {
  return systemStatuses.some(item=>item.code===code)
}
export function isStatusCode(code:unknown):code is string {
  return typeof code==='string' && (isSystemCode(code) || /^custom_[a-f0-9]{12}$/.test(code))
}
export function statusColumns(def:StatusDefinition) {
  return {Title:def.name,NumCode:def.code,NumName:def.name,NumStatus:def.deleted?'deleted':'active'}
}
export function lifecycle(status:string,now:Date,reason:string) {
  return {status,
    cancelled_at:status==='cancelled'?now.toISOString():null,
    cancellation_reason:status==='cancelled'?reason:'',
    used_at:status==='used'?now.toISOString():null,
  }
}
