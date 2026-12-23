import type { SharePointClient } from '../sharepoint/client.ts'
import { everyone, isEveryonePrincipal, type GroupIdentity, type GroupPrincipal } from '../sharepoint/principals.ts'
import { SpError, type Row, type Store } from '../sharepoint/store.ts'
import { byKey, create, decode, encode, fail, lists } from './schema.ts'

export const viewerPermissions = ['dashboard.view', 'documents.view', 'formats.view', 'categories.view']
type GroupGrant = { principal: GroupPrincipal; role: 'viewer'; is_active: boolean; pending: boolean }
export type GroupAccess = GroupGrant & { version: string }
export type GroupChange = GroupIdentity & Pick<GroupAccess, 'role' | 'is_active' | 'version'> & { confirmed: boolean }
type GroupDirectory = Pick<SharePointClient, 'resolveGroupPrincipal' | 'hasReaderPrincipal' | 'setReaderPrincipal'>

// Group grants have their own keys. They never become people in NUM_Users.
const key = 'group-access:' + everyone.kind

function directory(db: Store) {
  const client = db as Store & Partial<GroupDirectory>
  if (!client.resolveGroupPrincipal || !client.hasReaderPrincipal || !client.setReaderPrincipal)
    fail('Grup üyeliği doğrulanamıyor.', 503)
  return client as Store & GroupDirectory
}

function grant(row: Row): GroupAccess {
  const data = decode<GroupGrant>(row.NumData)
  if (row.NumKey !== key || !isEveryonePrincipal(data?.principal) || data.role !== 'viewer'
    || typeof data.is_active !== 'boolean' || typeof data.pending !== 'boolean')
    fail('Grup erişim kaydı doğrulanamadı.', 403)
  return { ...data, version: row.etag }
}

export async function groupAccess(db: Store, verify = false) {
  const row = await byKey(db, 'Settings', key)
  if (!row) return
  const access = grant(row)
  if (verify && !access.pending)
    access.pending = await directory(db).hasReaderPrincipal(access.principal) !== access.is_active
  return access
}

// Everyone covers authenticated identities even when currentuser/groups only
// returns direct memberships. Verify the claim itself in the managed group.
export async function everyoneApplies(db: Store) {
  const access = await groupAccess(db)
  return !!access?.is_active && !access.pending && await directory(db).hasReaderPrincipal(access.principal)
}

/** Stage the desired state before touching SharePoint. A pending grant never admits users. */
export async function syncGroupAccess(db: Store, change: GroupChange, checkRole: () => Promise<void>) {
  if (change?.kind !== everyone.kind || change.login !== everyone.login || change.role !== 'viewer'
    || typeof change.is_active !== 'boolean' || change.confirmed !== true)
    fail('Everyone için İzleyici rolünü ve kapsamı onaylayın.')
  const client = directory(db)
  const previous = await byKey(db, 'Settings', key)
  if ((previous?.etag ?? '') !== change.version || (!previous && !change.is_active))
    fail('Grup ataması değişti. Listeyi yenileyin.', 409)
  if (change.is_active) await checkRole()
  const existing = previous && grant(previous)
  const principal = change.is_active ? await client.resolveGroupPrincipal(everyone) : existing!.principal
  if (!isEveryonePrincipal(principal) || (existing && existing.principal.id !== principal.id))
    fail('Grup kimliği değişti. SharePoint üyeliğini kontrol edin.', 409)
  const data: GroupGrant = { principal, role: 'viewer', is_active: change.is_active, pending: true }
  const staged = previous
    ? await db.update(lists.Settings, previous, { NumData: encode(data) })
    : await create(db, 'Settings', key, data, { Title: 'Everyone' })
  if (staged.NumData !== encode(data)) fail('Grup ataması değişti.', 409)
  try {
    if (data.is_active) await checkRole()
    if ((await db.get(lists.Settings, staged.Id)).etag !== staged.etag) fail('Grup ataması değişti.', 409)
    await client.setReaderPrincipal(principal, data.is_active)
    if (await client.hasReaderPrincipal(principal) !== data.is_active) fail('Grup üyeliği doğrulanamadı.', 409)
    if (data.is_active) await checkRole()
    const complete = encode({ ...data, pending: false })
    const saved = await db.update(lists.Settings, staged, { NumData: complete })
    if (saved.NumData !== complete) fail('Grup ataması değişti.', 409)
  } catch (error) {
    throw new SpError('Everyone erişimi doğrulanamadı. NUM_Readers üyeliğini kontrol edip yeniden eşitleyin.',
      error instanceof SpError ? error.status : 503, true)
  }
}
