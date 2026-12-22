import type { ResetPeriod } from '../types/index.ts'
import type { Store, Row } from '../sharepoint/store.ts'
import { dateValues, periodKey } from '../engine/index.ts'
import { byKey, canonical, fail, hash } from './schema.ts'
import { visible, change } from './publication.ts'
import { isStatusCode, isSystemCode, type SystemCode } from './statusDefinitions.ts'

type Counts = Record<SystemCode,number> & {
  custom:Record<string,number>
  formats:Record<string,number>
  days:Record<string,number>
}
export async function counts(db:Store,snapshot:Row) {
  const row = await byKey(db,'Sequences','counts')
  const value:Counts = visible<Counts>(row,snapshot) ?? {
    active:0,used:0,cancelled:0,expired:0,formats:{},days:{},custom:{},
  }
  value.custom ??= {}
  return {value,save:()=>change('Sequences','counts',value,row)}
}
export function addCount(value:Counts,format:string,now:Date,n:number) {
  const d = dateValues(now)
  const day = [d.YYYY,d.MM,d.DD].join('-')
  value.days[day] = (value.days[day]??0)+n
  addDocuments(value,format,n)
}
/** Historical documents contribute to inventory but never production activity. */
export function addDocuments(value:Counts,format:string,n:number) {
  value.formats[format] = (value.formats[format]??0)+n
  value.active += n
}
export function statusTotals({active,used,expired,cancelled,custom}:Counts):Record<string,number> {
  return {active,used,expired,cancelled,...custom}
}
export function transferCount(c:Counts,from:string,to:string,count:number) {
  function adjust(code:string,delta:number) {
    if (!isStatusCode(code)) fail('Geçersiz durum.',409)
    const next = (isSystemCode(code)?c[code]:c.custom[code]??0)+delta
    if (!Number.isSafeInteger(next) || next<0) fail('Durum sayacı tutarsız. İlişkileri denetleyin.',409)
    if (isSystemCode(code)) c[code] = next
    else if (next) c.custom[code] = next
    else delete c.custom[code]
  }
  adjust(from,-count)
  adjust(to,count)
}
export function total(c:Counts) { return Object.values(statusTotals(c)).reduce((sum,n)=>sum+n,0) }

// Maintain the maximum for each reset policy in one row, so switching
// policies needs no scan of the document history. Server time is authoritative.
const policies:ResetPeriod[] = ['never','yearly','quarterly','monthly','weekly','daily']
type Maxima = Partial<Record<ResetPeriod,{period:string;value:string}>>
export async function counter(db:Store,snapshot:Row,id:string,now:Date,group?:Record<string,string>) {
  const key = 'counter:'+id+(group ? ':'+await hash(canonical(group)) : '')
  const row = await byKey(db,'Sequences',key)
  const maxima = visible<Maxima>(row,snapshot) ?? {}
  function current(policy:ResetPeriod) {
    const item = maxima[policy]
    return item?.period===periodKey(now,policy) ? item.value : undefined
  }
  function save(next:bigint) {
    for (const policy of policies) {
      const period = periodKey(now,policy)
      if (maxima[policy] && maxima[policy]!.period>period) throw new Error('Sunucu saati önceki döneme döndü.')
      if (BigInt(current(policy)??'-1')<next) maxima[policy] = {period,value:next.toString()}
    }
    return change('Sequences',key,maxima,row)
  }
  return {current,save}
}
