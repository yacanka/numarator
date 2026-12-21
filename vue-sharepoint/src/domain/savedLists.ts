import { validateOptions } from '../engine/validation.ts'
import { SpError, type Row } from '../sharepoint/store.ts'
import type { SavedList, User } from '../types/index.ts'
import { byKey, canonical, decode, encode, fail, hash, lists, normalized, type Session } from './schema.ts'
import { reservePrivateRow } from './publication.ts'

function requireEditor(user:User) {
  if (!Number.isSafeInteger(user.id) || user.id<1 ||
      (!user.is_staff && !user.permissions?.some(p=>p==='formats.edit' || p==='formats.create'))) {
    fail('Kişisel liste yönetimi için format düzenleme veya oluşturma yetkisi gerekli.',403)
  }
}
function nameOf(name:unknown) {
  if (typeof name!=='string' || !name.trim() || [...name.trim()].length>100) {
    return fail('Liste adı 1–100 karakter olmalıdır.')
  }
  return name.trim().normalize('NFC')
}

// SharePoint owns AuthorId. Even a site owner who can see other authors' rows
// through REST must only see and modify their own lists through this interface.
function readList(row:Row,owner:number):SavedList|undefined {
  if (row.AuthorId!==owner) return fail('Liste bulunamadı.',404)
  const data = decode(row.NumData)
  if (data.deleted) return
  validateOptions(data.options)
  return {id:row.NumKey,name:nameOf(data.name),options:data.options,revision:row.etag}
}
export async function savedLists({db,user}:Session) {
  requireEditor(user)
  const rows = await db.rows(lists.SavedLists,{filter:'AuthorId eq '+user.id})
  return rows.map(row=>readList(row,user.id)).filter(list=>list!==undefined)
    .sort((a,b)=>a.name.localeCompare(b.name,'tr'))
}

export async function saveList(session:Session,id:string|undefined,input:Partial<SavedList>,remove=false) {
  const {db,user} = session
  requireEditor(user)
  if (remove && !id) return fail('Liste seçin.')
  const key = id ?? await hash(canonical([user.id,normalized(nameOf(input.name))]))
  const existing = await byKey(db,'SavedLists',key)
  if (!existing && id!==undefined) return fail('Liste bulunamadı.',404)
  if (!remove) validateOptions(input.options)
  const row = existing ?? await reservePrivateRow(session,'SavedLists',key)
  const previous = readList(row,user.id)
  if (id && !previous) return fail('Liste bulunamadı.',404)
  if (!id && previous) return fail('Bu adla bir listeniz var. Farklı bir ad girin.',409)
  if (previous && input.revision!==previous.revision) return fail('Liste değişti. Yeniden yükleyin.',409)
  if (remove) {
    // AddEdit has no delete right. Clear both the name and the actual choices.
    await db.update(lists.SavedLists,row,{Title:key,NumData:encode({deleted:true})})
    return
  }
  const name = nameOf(input.name ?? previous?.name)
  if (previous && previous.name!==name) return fail('Liste adını değiştirmek için yeni liste olarak kaydedin.')
  const value = {name,options:input.options}
  if (previous && canonical(previous.options)===canonical(value.options)) return fail('Liste değişmedi.')
  let saved:Row
  try {
    saved = await db.update(lists.SavedLists,row,{Title:name,NumData:encode(value)})
  } catch (error) {
    if (error instanceof SpError && error.status===412) return fail('Liste değişti. Yeniden yükleyin.',409)
    throw error
  }
  const result = readList(saved,user.id)
  if (!result || result.name!==name || canonical(result.options)!==canonical(value.options)) {
    return fail('Liste değişti. Yeniden yükleyin.',409)
  }
  return result
}
