import type { GeneratedDocument, ResetPeriod } from '../types/index.ts'
import type { Store, Row } from '../sharepoint/store.ts'
import { dateValues, periodKey } from '../engine/index.ts'
import { byKey } from './schema.ts'
import { visible, change } from './publication.ts'

type Status = GeneratedDocument['status']
type Counts = Record<Status,number> & {
  formats:Record<string,number>
  days:Record<string,number>
}
export async function counts(db:Store,snapshot:Row) {
  const row = await byKey(db,'Sequences','counts')
  const value:Counts = visible<Counts>(row,snapshot) ?? {
    active:0,used:0,cancelled:0,expired:0,formats:{},days:{},
  }
  return {value,save:()=>change('Sequences','counts',value,row)}
}
export function addCount(value:Counts,format:string,now:Date,n:number) {
  const d = dateValues(now)
  const day = [d.YYYY,d.MM,d.DD].join('-')
  value.days[day] = (value.days[day]??0)+n
  value.formats[format] = (value.formats[format]??0)+n
  value.active += n
}
export function total(c:Counts) { return c.active+c.used+c.expired+c.cancelled }

// Maintain the maximum for each reset policy in one row, so switching
// policies needs no scan of the document history. Server time is authoritative.
const policies:ResetPeriod[] = ['never','yearly','quarterly','monthly','weekly','daily']
type Maxima = Partial<Record<ResetPeriod,{period:string;value:string}>>
export async function counter(db:Store,snapshot:Row,id:string,now:Date) {
  const key = 'counter:'+id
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
