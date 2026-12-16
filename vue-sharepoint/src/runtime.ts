import { SharePointClient } from './sharepoint/client.ts'
import { SpError, type Store } from './sharepoint/store.ts'
import { resolveUser, seedAccess } from './domain/access.ts'
import { initializeGate, type Session } from './domain/schema.ts'
import { gate } from './domain/publication.ts'

declare global {
  interface Window { _spPageContextInfo?: {webAbsoluteUrl?:string} }
}
let db:Store|undefined
let demo:Session|undefined
const localOnly = import.meta.env.DEV || import.meta.env.MODE==='browser-test'
export const isDemo = () => localOnly && !!demo

export async function bootstrap(target:Store) {
  await seedAccess(target)
  await initializeGate(target)
}
export function database():Store {
  if (db) return db
  const web = window._spPageContextInfo?.webAbsoluteUrl
  if (!web) throw new SpError('SharePoint site bilgisi bulunamadı. Uygulamayı klasik site sayfasından açın.')
  db = new SharePointClient(web)
  return db
}

export async function initialize() {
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
  if (!(target instanceof SharePointClient)) throw new SpError('SharePoint oturumu gerekli.')
  const identity = await target.currentUser()
  await gate(target)
  return {db:target,user:await resolveUser(target,identity)}
}
