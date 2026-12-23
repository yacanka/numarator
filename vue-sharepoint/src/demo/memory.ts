import { type Store, type Query, type Row, SpError } from '../sharepoint/store.ts'
import { groups } from '../sharepoint/names.ts'
import { everyone, type GroupPrincipal } from '../sharepoint/principals.ts'

// Match only the repository's OData subset. A quoted reference can itself
// contain " and " or doubled apostrophes, so never split it on whitespace.
type Fields = Record<string,unknown>
export function compileFilter(expression:string) {
  const clause = /(?:^| and )(\w+) (eq|le|ge|gt|lt) (?:(datetime)?'((?:[^']|'')*)'|(\d+))/y
  const predicates:((row:Fields)=>boolean)[] = []
  while (clause.lastIndex<expression.length) {
    const match = clause.exec(expression)
    if (!match) throw new Error('Desteklenmeyen deneme filtresi: '+expression)
    const [,key,op,date,str,num] = match
    const value = date ? Date.parse(str) : str===undefined ? Number(num) : str.replaceAll("''","'")
    predicates.push(row=>{
      const actual = date ? Date.parse(String(row[key])) : row[key]
      if (op==='eq') return actual===value
      if (typeof actual!=='number' && typeof actual!=='string') return false
      if (op==='le') return actual<=value
      if (op==='ge') return actual>=value
      return op==='gt' ? actual>value : actual<value
    })
  }
  return (row:Fields) => predicates.every(test=>test(row))
}
export function matchesFilter(row:Fields,expression:string) {
  return compileFilter(expression)(row)
}
export class MemoryStore implements Store {
  private accounts = new Map<string,number>()
  private membership = new Map<string,Set<string>>()
  async resolveGroupPrincipal(principal: typeof everyone) {
    return { ...principal, id: (await this.ensureUser(principal.login)).Id }
  }
  async hasReaderPrincipal(principal: GroupPrincipal) {
    return this.membership.get(groups.reader)?.has(principal.login) ?? false
  }
  async setReaderPrincipal(principal: GroupPrincipal, active: boolean) {
    const members = this.membership.get(groups.reader) ?? new Set<string>()
    if (active) members.add(principal.login)
    else members.delete(principal.login)
    this.membership.set(groups.reader, members)
  }
  async searchPeople(query: string, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const term = query.trim().toLocaleLowerCase('tr')
    return [
      { login: 'DEMO\\deneme1', name: 'Deneme Hesabı 1', email: 'deneme1@example.invalid' },
      { login: 'DEMO\\deneme2', name: 'Deneme Hesabı 2', email: 'deneme2@example.invalid' },
    ].filter(person => [person.login, person.name].some(value => value.toLocaleLowerCase('tr').includes(term)))
  }
  async ensureUser(login:string) {
    if (!this.accounts.has(login)) this.accounts.set(login,this.accounts.size+2)
    return {Id:this.accounts.get(login)!,LoginName:login,Title:login}
  }
  async changeGroup(group:string,login:string,add:boolean) {
    const names = this.membership.get(group) ?? new Set<string>()
    if(add) names.add(login)
    else names.delete(login)
    this.membership.set(group,names)
  }
  private tables = new Map<string,Map<number,Row>>()
  private indexes = new Map<string,number>()
  private files = new Map<string,Blob>()
  now() { return new Date() }
  private table(name:string) {
    if (!this.tables.has(name)) this.tables.set(name,new Map())
    return this.tables.get(name)!
  }
  async rows(list:string,query:Query={}) {
    query.signal?.throwIfAborted()
    const table = this.table(list)
    const lookup = /^(NumKey|NumNumber) eq '([a-z0-9_:.-]+)'$/i.exec(query.filter||'')
    if (lookup) {
      const id = this.indexes.get([list,lookup[1],lookup[2]].join('/'))
      return id ? [{...table.get(id)!}] : []
    }
    let rows = [...table.values()]
    if (query.filter) rows = rows.filter(compileFilter(query.filter))
    if (query.orderBy) {
      const [key,dir] = query.orderBy.split(' ')
      rows.sort((a,b)=> (a[key]===b[key]?0:a[key]>b[key]?1:-1)*(dir==='desc'?-1:1))
    }
    return rows.slice(0,query.top).map(row=>({...row}))
  }
  async get(list:string,id:number) {
    const row = this.table(list).get(id)
    if (!row) throw new SpError('Kayıt yok.',404)
    return {...row}
  }
  async create(list:string,fields:Record<string,unknown>) {
    const table = this.table(list)
    const keys = ['NumKey','NumNumber'].filter(k=>fields[k]).map(k=>[list,k,fields[k]].join('/'))
    if (keys.some(k=>this.indexes.has(k))) throw new SpError('Anahtar kullanılıyor.',409)
    const row = {Title:'',AuthorId:1,...fields, Id:table.size+1,etag:'"1"'}
    keys.forEach(k=>this.indexes.set(k,row.Id))
    table.set(row.Id,row)
    return {...row}
  }
  async update(list:string,row:Row,changes:Record<string,unknown>) {
    const table = this.table(list)
    const current = table.get(row.Id)
    if (!current || current.etag!==row.etag) throw new SpError('Kayıt değişti.',412)
    const next = {...current,...changes,etag:'"'+(Number(row.etag.slice(1,-1))+1)+'"'}
    table.set(row.Id,next)
    return {...next}
  }
  async attach(list:string,id:number,name:string,data:Blob,signal?:AbortSignal,progress?:(pct:number)=>void) {
    signal?.throwIfAborted()
    const key = [list,id,name].join('/')
    if (this.files.has(key)) throw new SpError('Ek zaten var.',409)
    this.files.set(key,data); progress?.(100)
  }
  async download(list:string,id:number,name:string) {
    const file = this.files.get([list,id,name].join('/'))
    if (!file) throw new SpError('Ek bulunamadı.',404)
    return file
  }
}
