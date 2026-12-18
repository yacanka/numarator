import { SharePointClient } from './sharepoint/client.ts'
import { SpError, type Store } from './sharepoint/store.ts'
import { resolveUser, seedAccess } from './domain/access.ts'
import { initializeGate, schemaVersion, type Session } from './domain/schema.ts'
import { gate } from './domain/publication.ts'
import { upgrade } from './domain/integrity.ts'
export { checkIntegrity } from './domain/integrity.ts'

declare global {
  interface Window { _spPageContextInfo?: {webAbsoluteUrl?:string} }
}
let db:Store|undefined
let demo:Session|undefined
const localOnly = import.meta.env.DEV || import.meta.env.MODE==='browser-test'
export const isDemo = () => localOnly && !!demo

export async function bootstrap(target:Store) {
  if (!(target instanceof SharePointClient) || !(await target.currentUser()).isOwner)
    throw new SpError('Site sahibi gerekli.',403)
  await initializeGate(target,false)
  if ((await gate(target)).NumPending) throw new SpError('Önce eski sürümde bekleyen işlemi tamamlayın.',409)
  await seedAccess(target)
  await upgrade(target)
}
export function database():Store {
  if (db) return db
  const web = window._spPageContextInfo?.webAbsoluteUrl
  if (!web) throw new SpError('Sunucu adresi bulunamadı. Numaratör bağlantısını kontrol edin.')
  db = new SharePointClient(web)
  return db
}

// A site owner must be able to install or repair the lists before a session exists.
export async function isSiteOwner() {
  const target = database()
  return target instanceof SharePointClient && (await target.currentUser()).isOwner
}

export async function initialize(web?: string) {
  if (web) {
    db = new SharePointClient(web)
    return
  }
  if (localOnly && !window._spPageContextInfo &&
    ['localhost','127.0.0.1'].includes(location.hostname)) {
    const {createDemo} = await import('./demo/seed.ts')
    demo = await createDemo()
    db = demo.db
  }
}
// Only coalesce overlapping reads. Recheck identity, assignments and groups for each new action.
let inflight:Promise<Session>|undefined
export function session():Promise<Session> {
  if (localOnly && demo) return Promise.resolve(demo)
  return inflight ??= connect(database()).finally(()=>{inflight=undefined})
}
export async function connect(target:Store):Promise<Session> {
  if (!(target instanceof SharePointClient)) throw new SpError('Kullanıcı oturumu gerekli.')
  const identity = await target.currentUser()
  if ((await gate(target)).NumSchema!==schemaVersion) throw new SpError('Liste yükseltmesi gerekli. Sistem ekranını açın.',503)
  return {db:target,user:await resolveUser(target,identity)}
}
