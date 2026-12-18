import { guid, listInfo, marker } from './catalog.ts'
import { grant, missingRoles, type Access } from './permissions.ts'
import { checkId, type Entity, type SharePointRest } from './rest.ts'
import { SpError } from './store.ts'

export type DirectorySpec = { adminGroup: string; labels: ReadonlyMap<string, string> }
type Lists = Map<string, Awaited<ReturnType<typeof listInfo>>>
type Directory = { path: string; meta: Entity; installer: number }

const title = 'Numaratör'
const stamp = marker + '; directory; installer='
const select = 'Id,Title,Description,BaseTemplate,ListItemEntityTypeFullName,HasUniqueRoleAssignments,ItemCount,Hidden'

// The only exception to the technical NUM_Test_ prefix is this fixed Links list.
// Never accept an existing list based on its title alone.
export async function findDirectory(rest: SharePointRest): Promise<Directory | undefined> {
  const rows = await rest.all("web/lists?$select=" + select + "&$filter=Title%20eq%20'" + encodeURIComponent(title) + "'", 2)
  const meta = rows[0]
  if (!meta) return
  const installer = Number(String(meta.Description).slice(stamp.length))
  if (rows.length !== 1 || meta.Title !== title || meta.BaseTemplate !== 103 ||
      meta.Description !== stamp + installer || !/^SP\.Data\.[\p{L}\p{N}_]+$/u.test(meta.ListItemEntityTypeFullName) ||
      typeof meta.Hidden !== 'boolean' || !Number.isSafeInteger(meta.ItemCount) || meta.ItemCount < 0)
    throw new SpError('Numaratör adlı liste bu kuruluma ait değil veya türü farklı.')
  return { path: "web/lists(guid'" + guid(meta.Id) + "')", meta, installer: checkId(installer) }
}

async function refresh(rest: SharePointRest, previous: Directory) {
  const current = await findDirectory(rest)
  if (!current || previous.path !== current.path || previous.installer !== current.installer)
    throw new SpError('Numaratör bağlantı listesi değişti.')
  return current
}

async function createDirectory(rest: SharePointRest, account: number) {
  const result = await rest.post('web/lists', {
    __metadata: { type: 'SP.List' }, Title: title, Description: stamp + account,
    BaseTemplate: 103, Hidden: true, OnQuickLaunch: false,
  })
  const created = await findDirectory(rest)
  if (!created || guid(result.Id) !== guid(created.meta.Id) || created.installer !== account ||
      !created.meta.Hidden || created.meta.ItemCount !== 0)
    throw new SpError('Yeni bağlantı listesi doğrulanamadı.')
  return created
}

function permissions(spec: DirectorySpec) {
  return { title, fields: [], read: [spec.adminGroup], write: [] }
}

// Breaking inheritance automatically grants the installer full control.
// Replace that temporary grant with the owners group before adding links.
async function secure(rest: SharePointRest, dir: Directory, spec: DirectorySpec, access: Access, account: number) {
  const { path, installer } = dir
  const empty = dir.meta.Hidden && dir.meta.ItemCount === 0 && installer === account
  if (!dir.meta.HasUniqueRoleAssignments) {
    if (!empty || dir.meta.HasUniqueRoleAssignments !== false) throw new SpError('Bağlantı listesi siteden izin devralıyor.')
    await rest.post(path + '/breakroleinheritance(copyRoleAssignments=false,clearSubscopes=false)')
    dir = await refresh(rest, dir)
  }
  if (dir.meta.HasUniqueRoleAssignments !== true) throw new SpError('Bağlantı listesi izinleri ayrılamadı.')
  const missing = await missingRoles(rest, path, permissions(spec), access, empty ? installer : undefined)
  if (missing.size && !empty) throw new SpError('Bağlantı listesi izinleri eksik. Site sahibi denetlemeli.')
  for (const [principal, role] of missing) await grant(rest, path, principal, role)
  if (empty) {
    if (missing.size && (await missingRoles(rest, path, permissions(spec), access, installer)).size)
      throw new SpError('Yönetici izinleri doğrulanamadı. Kurulum hesabının erişimi korundu.')
    const roles = await rest.all(path + '/roleassignments?$select=PrincipalId')
    if (roles.some(row => row.PrincipalId === installer)) {
      await rest.post(path + '/roleassignments/removeroleassignment(principalid=' + installer +
        ',roledefid=' + access.levels.admin + ')')
    }
  }
  if ((await missingRoles(rest, path, permissions(spec), access)).size)
    throw new SpError('Bağlantı listesi izinleri doğrulanamadı.')
}

async function hasKey(rest: SharePointRest, path: string) {
  const fields = await rest.all(path + "/fields?$filter=InternalName%20eq%20'NumKey'")
  const key = fields.find(f => f.InternalName === 'NumKey')
  if (!key) return false
  if (key.TypeAsString !== 'Text' || key.ReadOnlyField || key.Hidden || !key.Indexed || !key.EnforceUniqueValues || !key.Required)
    throw new SpError('Bağlantı listesindeki NumKey sütunu doğrulanamadı.')
  return true
}

async function missingLinks(rest: SharePointRest, dir: Directory, spec: DirectorySpec, lists: Lists) {
  const expected = new Map<string, { Url: string; Description: string }>()
  for (const [key, label] of spec.labels) {
    const info = lists.get(key)
    if (!info || info.meta.HasUniqueRoleAssignments !== true || typeof info.meta.Hidden !== 'boolean')
      throw new SpError(key + ' liste özellikleri doğrulanamadı.')
    expected.set(key, { Url: rest.listViewUrl(info.meta.DefaultViewUrl), Description: label })
  }
  const rows = await rest.all(dir.path + '/items?$select=Id,NumKey,URL', expected.size + 1)
  for (const row of rows) {
    const target = expected.get(row.NumKey)
    if (!target || target.Url !== row.URL?.Url || target.Description !== row.URL?.Description)
      throw new SpError('Beklenmeyen veya değiştirilmiş bağlantı var. Site sahibi listeyi denetlemeli.')
    expected.delete(row.NumKey)
  }
  return expected
}

export async function checkDirectory(rest: SharePointRest, spec: DirectorySpec, lists: Lists, access: Access) {
  const dir = await findDirectory(rest)
  if (!dir || dir.meta.Hidden && !dir.meta.ItemCount) return false
  if (dir.meta.HasUniqueRoleAssignments !== true ||
      (await missingRoles(rest, dir.path, permissions(spec), access)).size)
    throw new SpError('Numaratör bağlantı listesi izinleri doğrulanamadı.')
  if (dir.meta.Hidden || lists.size !== spec.labels.size || !await hasKey(rest, dir.path)) return false
  return !(await missingLinks(rest, dir, spec, lists)).size && [...lists.values()].every(info => info.meta.Hidden)
}

export async function setupDirectory(rest: SharePointRest, spec: DirectorySpec, lists: Lists, access: Access, account: number) {
  if (spec.labels.size !== lists.size || [...lists.keys()].some(name => !spec.labels.has(name)))
    throw new SpError('Teknik liste sayısı veya adları uyuşmuyor.')
  let dir = await findDirectory(rest) ?? await createDirectory(rest, account)
  await secure(rest, dir, spec, access, account)
  if (!await hasKey(rest, dir.path)) {
    if (dir.meta.ItemCount) throw new SpError('Dolu bağlantı listesinde NumKey eksik.')
    await rest.post(dir.path + '/fields/createfieldasxml', { parameters: {
      __metadata: { type: 'SP.XmlSchemaFieldCreationInformation' }, Options: 8,
      SchemaXml: '<Field Type="Text" Name="NumKey" StaticName="NumKey" DisplayName="NumKey" Required="TRUE" Indexed="TRUE" EnforceUniqueValues="TRUE"/>',
    } })
    if (!await hasKey(rest, dir.path)) throw new SpError('Bağlantı anahtarı oluşturulamadı.')
  }
  for (const [key, link] of await missingLinks(rest, dir, spec, lists)) {
    await rest.post(dir.path + '/items', {
      __metadata: { type: dir.meta.ListItemEntityTypeFullName }, NumKey: key,
      URL: { __metadata: { type: 'SP.FieldUrlValue' }, ...link },
    })
  }
  dir = await refresh(rest, dir)
  if ((await missingLinks(rest, dir, spec, lists)).size) throw new SpError('Eksik bağlantılar var.')
  if (dir.meta.Hidden) await rest.setHidden(dir.path, false, dir.meta.__metadata?.etag)
  dir = await refresh(rest, dir)
  if (dir.meta.Hidden || dir.meta.HasUniqueRoleAssignments !== true ||
      (await missingRoles(rest, dir.path, permissions(spec), access)).size)
    throw new SpError('Yönetici bağlantı listesi açılamadı.')
  // Only now hide the verified lists. Never move, rename or rewrite their contents.
  for (const [key, previous] of lists) {
    if (previous.meta.Hidden) continue
    const current = await listInfo(rest, key)
    if (current.path !== previous.path || current.meta.DefaultViewUrl !== previous.meta.DefaultViewUrl ||
        current.meta.HasUniqueRoleAssignments !== true) throw new SpError(key + ' kurulum sırasında değişti.')
    await rest.setHidden(current.path, true, current.meta.__metadata?.etag)
  }
}
