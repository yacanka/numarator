import { SpError, type Row } from '../sharepoint/store.ts'
import { byKey, decode, encode, fail, lists, requireGrant, type Session } from './schema.ts'
import { consistent, reservePrivateRow, visible } from './publication.ts'

function ownerKey({user}:Session) {
  requireGrant(user,'formats.view')
  requireGrant(user,'numbers.generate')
  if (!Number.isSafeInteger(user.id) || user.id<1) fail('Oturum doğrulanamadı.',403)
  return String(user.id)
}

// One ordered list per account. SharePoint assigns AuthorId, including for
// owners who can read across accounts regardless of item-level permissions.
function readIds(row:Row|undefined,owner:number):string[] {
  if (!row) return []
  if (row.AuthorId!==owner || row.NumKey!==String(owner)) return fail('Favori sahibi doğrulanamadı.',403)
  const ids = decode<unknown>(row.NumData)
  if (!Array.isArray(ids) || !ids.every(id=>typeof id==='string')) return fail('Favori listesi geçersiz.',409)
  return ids
}

export async function favoriteRanks(s:Session) {
  const row = await byKey(s.db,'Favorites',ownerKey(s))
  return new Map(readIds(row,s.user.id).map((id,index)=>[id,index]))
}

export async function setFavorite(s:Session,id:string,favorite:unknown) {
  const key = ownerKey(s)
  if (typeof favorite!=='boolean') return fail('Favori seçimi geçersiz.')
  if (favorite) {
    const f = await consistent(s.db,async snap=>
      visible<{id:string;status:string;deleted?:boolean}>(await byKey(s.db,'Formats',id),snap))
    if (!f || f.deleted || f.id!==id || f.status!=='active') return fail('Aktif format bulunamadı.',404)
  }

  // Serialize only the initial allocation. Reapply this one change to the
  // latest ordering on a definite ETag conflict between tabs or devices.
  for (let attempt=0;attempt<3;attempt++) {
    let row = await byKey(s.db,'Favorites',key)
    if (!row && favorite) row = await reservePrivateRow(s,'Favorites',key)
    const ids = readIds(row,s.user.id)
    if (!row || ids.includes(id)===favorite) return {is_favorite:favorite}
    const NumData = encode(favorite ? [id,...ids] : ids.filter(item=>item!==id))
    if (NumData.length>63000) return fail('Favori listesi doldu. Önce bir favoriyi kaldırın.')
    try {
      const saved = await s.db.update(lists.Favorites,row,{NumData})
      if (readIds(saved,s.user.id).includes(id)===favorite) return {is_favorite:favorite}
      break
    } catch (error) {
      if (!(error instanceof SpError) || error.status!==412 || error.uncertain) throw error
    }
  }
  return fail('Favoriler değişti. Sayfayı yenileyin.',409)
}
