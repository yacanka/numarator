import { usePublicationWaitStore } from '../stores/publicationWait.ts'
import { session } from '../runtime.ts'
import { asApiError } from '../domain/errors.ts'
import { canonical, fail, hash, requireGrant, type Session } from '../domain/schema.ts'
import { categoryList, detail, formatList, reorderFormats, saveCategory, saveFormat, versions } from '../domain/catalog.ts'
import { documentDetail, issue, revisions, revise, setName, setNote, setStatus, validateNumber, type Issue } from '../domain/documents.ts'
import { creators, history, recent, report, statistics } from '../domain/queries.ts'
import { segmentFavorites, setFavorite, setSegmentFavorite } from '../domain/favorites.ts'
import { savedLists, saveList } from '../domain/savedLists.ts'
import { statusList, saveStatus } from '../domain/statuses.ts'
import { renderNumber, segmentTypes } from '../engine/index.ts'

type Config = {params?:any;signal?:AbortSignal;responseType?:string;timeout?:number}
const success = (data:unknown)=>({success:true,data})

// Keep only the opaque retry key on this tab. A lost response must not mint
// another batch when the operator retries the same input after recovery.
async function generate(s:Session,id:string,input:Issue) {
  const name = 'num:retry:'+await hash(canonical([location.pathname,s.user.id,id,input]))
  const key = sessionStorage.getItem(name) || crypto.randomUUID()
  sessionStorage.setItem(name,key)
  const docs = await issue(s,id,input,key)
  sessionStorage.removeItem(name)
  return docs.length===1?docs[0]:docs
}

async function formats(s:Session,method:string,id:string,action:string,input:any) {
  if (!id) return method==='get'?formatList(s,input):success(await saveFormat(s,'create',undefined,input))
  if (id==='reorder' && method==='post') return success(await reorderFormats(s,input))
  if (id==='stats') return success((await statistics(s)).formats)
  if (id==='segment-types') {
    requireGrant(s.user,'formats.view')
    return success(segmentTypes)
  }
  if (action==='generate') return success(await generate(s,id,input))
  if (action==='favorite' && method==='post') return success(await setFavorite(s,id,input.favorite))
  if (action==='versions') return success(await versions(s,id))
  if (action==='duplicate'||action==='activate'||action==='deactivate') return success(await saveFormat(s,action,id))
  if (method==='delete') return success(await saveFormat(s,'delete',id))
  if (method==='put'||method==='patch') return success(await saveFormat(s,'edit',id,input))
  requireGrant(s.user,'formats.view')
  const f = await detail(s,id)
  return success(action==='preview'?{preview:renderNumber(f,input,s.user.username,0n,s.db.now(),true)}:f)
}
async function documents(s:Session,method:string,id:string,action:string,input:any,signal?:AbortSignal) {
  switch (id) {
    case '': return history(s,input,signal)
    case 'stats': return success((await statistics(s)).documents)
    case 'recent': return success(await recent(s,input.scope,signal))
    case 'creators': return success(await creators(s,signal))
    case 'validate': return success(await validateNumber(s,input.number))
    case 'export': return report(s,input,signal??new AbortController().signal)
    case 'bulk-status': return success(await setStatus(s,input.documents,input.status,input.reason))
  }
  if (!action) return success(await documentDetail(s,id,signal))
  if (action==='revisions') {
    if (method!=='get') return fail('Geçersiz istek yöntemi.',405)
    return success(await revisions(s,id,signal))
  }
  if (action==='revise') {
    if (method!=='post') return fail('Geçersiz istek yöntemi.',405)
    if (!input || typeof input!=='object' || Array.isArray(input) || Object.keys(input).length)
      return fail('Revizyon için ek alan gönderilemez.')
    return success(await revise(s,id))
  }
  if (action==='name') {
    if (method!=='patch') return fail('Geçersiz istek yöntemi.',405)
    return success(await setName(s,id,input))
  }
  if (action==='note') {
    if (method!=='patch') return fail('Geçersiz istek yöntemi.',405)
    return success(await setNote(s,id,input))
  }
  const status = action==='mark-used'?'used':action==='cancel'?'cancelled':input.status
  const [doc] = await setStatus(s,[{id,expected_status:input.expected_status}],status,input.reason)
  return success(doc)
}

/** Preserve the existing views' response contracts without an HTTP proxy. */
async function invoke<T>(method:string,path:string,input:any={},signal?:AbortSignal):Promise<{data:T}> {
  try {
    const s = { ...await session(), onPublicationWait: () => usePublicationWaitStore().begin() }
    signal?.throwIfAborted()
    const [,resource,id='',action=''] = path.split('/')
    let result:unknown
    switch(resource) {
      case 'formats': result = await formats(s,method,id,action,input); break
      case 'documents': result = await documents(s,method,id,action,input,signal); break
      case 'segment-favorites':
        if (method!=='get' && method!=='post') return fail('Geçersiz istek yöntemi.',405)
        result = success(method==='get' ? await segmentFavorites(s) : await setSegmentFavorite(s,input?.type,input?.favorite))
        break
      case 'saved-lists':
        result = success(method==='get'?await savedLists(s):await saveList(s,id||undefined,input,method==='delete'))
        break
      case 'document-statuses':
        result = success(method==='get'?await statusList(s):await saveStatus(s,id||undefined,input,method==='delete'))
        break
      case 'categories':
        result = success(method==='get'?await categoryList(s):await saveCategory(s,id||undefined,input,method==='delete'))
        break
      default: return fail('İşlem tanımlı değil.',404)
    }
    return {data:result as T}
  } catch(error) { throw asApiError(error) }
}
export const apiClient = {
  get:<T=any>(path:string,cfg?:Config)=>invoke<T>('get',path,cfg?.params,cfg?.signal),
  post:<T=any>(path:string,input?:unknown)=>invoke<T>('post',path,input),
  put:<T=any>(path:string,input:unknown)=>invoke<T>('put',path,input),
  patch:<T=any>(path:string,input:unknown)=>invoke<T>('patch',path,input),
  delete:<T=any>(path:string,input?:unknown)=>invoke<T>('delete',path,input),
}
