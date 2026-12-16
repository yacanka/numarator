import { checkName, groupInfo, guid, listFields, listInfo, marker } from './catalog.ts'
import type { SharePointClient } from './client.ts'
import { createMissingAccess, grant, missingRoles, optional, roles, type Access } from './permissions.ts'
import type { Entity, SharePointRest } from './rest.ts'
import { SpError } from './store.ts'

const types = ['Text', 'Note', 'Number', 'DateTime', 'Boolean'] as const
export type FieldSpec = {
  name: string
  type: typeof types[number]
  indexed?: boolean
  unique?: boolean
  required?: boolean
}
export type ListSpec = {
  title: string
  fields: FieldSpec[]
  attachments?: boolean
  ownItems?: boolean
  read: string[]
  write: string[]
}
export type Check = { name: string; ok: boolean; message: string }
type Info = Awaited<ReturnType<typeof listInfo>>

function validate(lists: ListSpec[]) {
  const names = new Set<string>()
  const groups = new Set<string>()
  for (const list of lists) {
    const title = checkName(list.title).toLowerCase()
    if (names.has(title)) throw new SpError('Tekrarlanan liste adı.')
    names.add(title)
    for (const name of [...list.read, ...list.write]) groups.add(checkName(name))
    const seen = new Set(['title', 'id'])
    for (const field of list.fields) {
      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(field.name) || seen.has(field.name.toLowerCase())
          || !types.includes(field.type) || ((field.unique || field.indexed) && ['Note', 'Boolean'].includes(field.type)))
        throw new SpError('Geçersiz sütun adı, türü veya dizin tanımı.')
      seen.add(field.name.toLowerCase())
    }
  }
  if (!names.size) throw new SpError('Kurulum için liste tanımı gerekli.')
  return [...groups]
}

function fieldXml(field: FieldSpec) {
  // Both interpolated identifiers are allow-listed in validate().
  const { name, type, indexed, unique, required } = field
  const attributes = [`Type="${type}" Name="${name}" StaticName="${name}" DisplayName="${name}"`]
  if (required) attributes.push('Required="TRUE"')
  if (unique || indexed) attributes.push('Indexed="TRUE"')
  if (unique) attributes.push('EnforceUniqueValues="TRUE"')
  if (type === 'Note') attributes.push('RichText="FALSE" AppendOnly="FALSE"')
  if (type === 'DateTime') attributes.push('Format="DateTime"')
  return `<Field ${attributes.join(' ')} />`
}

function missingFields(spec: ListSpec, fields: Entity[]) {
  const missing: FieldSpec[] = []
  for (const field of spec.fields) {
    const actual = fields.find(item => item.InternalName === field.name)
    if (!actual) {
      missing.push(field)
      continue
    }
    if (actual.TypeAsString !== field.type || actual.ReadOnlyField || actual.RichText || actual.AppendOnly
        || !!actual.Required !== !!field.required || !!actual.EnforceUniqueValues !== !!field.unique
        || ((field.indexed || field.unique) && !actual.Indexed))
      throw new SpError(`${field.name} sütununun türü, zorunluluğu veya dizini farklı.`)
  }
  return missing
}

async function inspect(rest: SharePointRest, info: Info, spec: ListSpec, access: Access) {
  if (!info.meta.HasUniqueRoleAssignments) throw new SpError('Liste siteden izin devralıyor.')
  if (info.meta.EnableAttachments !== !!spec.attachments) throw new SpError('Ek dosya ayarı beklenenden farklı.')
  if (spec.ownItems && (info.meta.ReadSecurity !== 2 || info.meta.WriteSecurity !== 2))
    throw new SpError('Okuma ve yazma erişimi kayıt sahibi ile sınırlı değil.')
  const fields = missingFields(spec, await listFields(rest, info.path))
  const grants = await missingRoles(rest, info.path, spec, access, info.installer)
  return { fields, grants }
}

function failure(name: string, error: unknown): Check {
  return { name, ok: false, message: error instanceof SpError ? error.message : 'SharePoint denetimi tamamlanamadı.' }
}

/** Read-only. Does not refresh a digest, create objects or change existing permissions. */
export async function audit(client: SharePointClient, lists: ListSpec[]): Promise<Check[]> {
  const names = validate(lists)
  const checks: Check[] = []
  const { rest } = client
  let access: Access
  try {
    const account = await client.currentUser()
    checks.push({ name: 'Oturum', ok: account.isOwner, message: account.isOwner
      ? 'Site izinlerini yönetebilir.' : 'Tüm liste izinlerini denetlemek için site yöneticisi gerekli.' })
    access = { levels: await roles(rest), groups: new Map() }
    const ok = !!access.levels.write
    checks.push({ name: 'NUM_Test_AddEdit', ok, message: ok
      ? 'Ekleme ve düzenleme izni doğrulandı.' : 'Silme yetkisi içermeyen özel yazma düzeyi eksik.' })
  } catch (error) {
    return [...checks, failure('Site izinleri', error)]
  }
  for (const name of names) {
    try {
      access.groups.set(name, await groupInfo(rest, name))
      checks.push({ name, ok: true, message: 'Grup ve üyelik ayarları doğrulandı.' })
    } catch (error) {
      checks.push(failure(name, error))
    }
  }
  for (const spec of lists) {
    try {
      const info = await listInfo(rest, spec.title)
      const { fields, grants } = await inspect(rest, info, spec, access)
      const problems = []
      if (fields.length) problems.push('Eksik sütunlar ' + fields.map(field => field.name).join(', '))
      if (grants.size) problems.push(`${grants.size} izin ataması eksik.`)
      checks.push({ name: spec.title, ok: !problems.length,
        message: problems.join(' • ') || 'Sütunlar, dizinler, ekler ve izinler doğrulandı.' })
    } catch (error) {
      checks.push(failure(spec.title, error))
    }
  }
  return checks
}

async function createList(rest: SharePointRest, spec: ListSpec, installer: number) {
  const result = await rest.post('web/lists', {
    __metadata: { type: 'SP.List' }, Title: spec.title, Description: marker + '; installer=' + installer,
    BaseTemplate: 100, EnableAttachments: !!spec.attachments, OnQuickLaunch: false,
    ...(spec.ownItems ? { ReadSecurity: 2, WriteSecurity: 2 } : {}),
  })
  const info = await listInfo(rest, spec.title)
  if (guid(result.Id) !== guid(info.meta.Id) || info.installer !== installer || info.meta.ItemCount !== 0)
    throw new SpError('Yeni listenin kimliği doğrulanamadı. İzinleri denetleyin.')
  return info
}

async function configure(rest: SharePointRest, info: Info, spec: ListSpec, access: Access, installer: number) {
  // Only resume empty marked lists from the same installer. Populated lists are audit-only.
  if (info.installer !== installer || info.meta.ItemCount !== 0) return
  if (info.meta.HasUniqueRoleAssignments === false) {
    await rest.post(info.path + '/breakroleinheritance(copyRoleAssignments=false,clearSubscopes=false)')
    await grant(rest, info.path, access.levels.ownerGroup, access.levels.admin)
    const refreshed = await listInfo(rest, spec.title)
    if (refreshed.path !== info.path) throw new SpError('Liste kimliği değişti.')
    info = refreshed
  }
  const { fields, grants } = await inspect(rest, info, spec, access)
  for (const field of fields) {
    await rest.post(info.path + '/fields/createfieldasxml', {
      parameters: {
        __metadata: { type: 'SP.XmlSchemaFieldCreationInformation' },
        SchemaXml: fieldXml(field), Options: 8, // AddFieldInternalNameHint
      },
    })
  }
  if (fields.length && missingFields(spec, await listFields(rest, info.path)).length)
    throw new SpError('Yeni sütunlar doğrulanamadı. Grup izinleri verilmedi.')
  for (const [principal, role] of grants) await grant(rest, info.path, principal, role)
}

/** Explicit administrator action. No deletes, permissions replacement or automatic retries. */
export async function provision(client: SharePointClient, lists: ListSpec[], confirmation: string): Promise<Check[]> {
  if (confirmation !== 'KUR') throw new SpError('Kurulum için KUR yazın.')
  const names = validate(lists)
  const account = await client.currentUser()
  if (!account.isOwner) throw new SpError('Kurulum için site izinlerini yönetme yetkisi gerekli.', 403)
  const { rest } = client
  const access: Access = { levels: await roles(rest), groups: new Map() }
  // Resolve every name before the first mutation. A collision is never an invitation to adopt a list.
  for (const name of names) {
    const id = await optional(() => groupInfo(rest, name))
    if (id) access.groups.set(name, id)
  }
  const existing = new Map<string, Info>()
  for (const { title } of lists) {
    const info = await optional(() => listInfo(rest, title))
    if (info) existing.set(title, info)
  }
  client.clearSchema()
  try {
    await createMissingAccess(rest, access, names)
    for (const spec of lists) {
      const info = existing.get(spec.title) ?? await createList(rest, spec, account.Id)
      await configure(rest, info, spec, access, account.Id)
    }
  } catch (error) {
    return [failure('Kurulum durdu. Yeniden denemeden önce denetleyin.', error), ...await audit(client, lists)]
  }
  return audit(client, lists)
}
