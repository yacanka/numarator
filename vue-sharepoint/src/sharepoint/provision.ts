import { checkName, findGroupInfo, findListInfo, guid, itemSecurity, listInfo, marker } from './catalog.ts'
import type { SharePointClient } from './client.ts'
import { lists as titles, roleName, submitRole } from './names.ts'
import { createMissingAccess, grant, missingRoles, roles, type Access } from './permissions.ts'
import type { Entity, SharePointRest } from './rest.ts'
import { checkDirectory, findDirectory, setupDirectory, type DirectorySpec } from './directory.ts'
import { SpError } from './store.ts'

const types = ['Text', 'Note', 'Number', 'DateTime', 'Boolean', 'Lookup', 'User'] as const
export type FieldSpec = {
  name: string
  type: typeof types[number]
  /** A physical list title and the internal display column for a single protected lookup. */
  target?: string
  display?: string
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
  /** Read and add only. These lists cannot retain a personal installer grant. */
  submit?: string[]
}
export type Check = { name: string; ok: boolean; missing?: boolean; message: string }
type Info = Awaited<ReturnType<typeof listInfo>>
type ListMap = Map<string, Info>

function validateTarget(field: FieldSpec, lists: ListSpec[]) {
  if (field.type !== 'Lookup') {
    if (field.target !== undefined || field.display !== undefined)
      throw new SpError('Yalnızca Lookup sütunlarında hedef belirtilebilir.')
    return
  }
  const target = lists.find(spec => spec.title === field.target)
  const display = field.display ?? 'Title'
  if (!target || (!['Title', 'ID'].includes(display) &&
      !target.fields.some(column => column.name === display && column.type === 'Text')))
    throw new SpError(`${field.name} için hedef liste veya gösterim sütunu geçersiz.`)
}

function validate(lists: ListSpec[]) {
  const names = new Set<string>()
  const groups = new Set<string>()
  for (const list of lists) {
    const title = checkName(list.title).toLowerCase()
    if (names.has(title)) throw new SpError('Tekrarlanan liste adı.')
    names.add(title)
    for (const name of [...list.read, ...list.write, ...list.submit ?? []]) groups.add(checkName(name))
    const seen = new Set(['title', 'id'])
    for (const field of list.fields) {
      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(field.name) || seen.has(field.name.toLowerCase())
          || !types.includes(field.type) || ((field.unique || field.indexed) && ['Note', 'Boolean'].includes(field.type)))
        throw new SpError('Geçersiz sütun adı, türü veya dizin tanımı.')
      validateTarget(field, lists)
      seen.add(field.name.toLowerCase())
      if (field.type === 'Lookup' || field.type === 'User') {
        const property = field.name.toLowerCase() + 'id'
        if (seen.has(property)) throw new SpError('İlişki kimliği başka bir sütunla çakışıyor.')
        seen.add(property)
      }
    }
  }
  if (!names.size) throw new SpError('Kurulum için liste tanımı gerekli.')
  return [...groups]
}

function targetGuid(field: FieldSpec, lists: ListMap) {
  const target = field.target && lists.get(field.target)
  if (!target) throw new SpError(`${field.name} için hedef liste doğrulanamadı.`)
  return guid(target.meta.Id).toLowerCase()
}

function fieldXml(field: FieldSpec, lists: ListMap) {
  // All identifiers are allow-listed in validate(), and list GUIDs are checked separately.
  const { name, type, indexed, unique, required } = field
  const attributes = [`Type="${type}" Name="${name}" StaticName="${name}" DisplayName="${name}"`]
  if (required) attributes.push('Required="TRUE"')
  if (unique || indexed || type === 'Lookup') attributes.push('Indexed="TRUE"')
  if (unique) attributes.push('EnforceUniqueValues="TRUE"')
  if (type === 'Note') attributes.push('RichText="FALSE" AppendOnly="FALSE"')
  if (type === 'DateTime') attributes.push('Format="DateTime"')
  if (type === 'Lookup') attributes.push(
    `List="{${targetGuid(field, lists)}}" ShowField="${field.display ?? 'Title'}"`,
    'Mult="FALSE" RelationshipDeleteBehavior="Restrict"',
  )
  if (type === 'User') attributes.push('List="UserInfo" ShowField="ImnName" UserSelectionMode="PeopleOnly" Mult="FALSE"')
  return `<Field ${attributes.join(' ')} />`
}

function verifyRelation(field: FieldSpec, actual: Entity, lists: ListMap) {
  // SharePoint verbose REST returns numeric enum values for Restrict (2) and PeopleOnly (0).
  if (field.type === 'Lookup' && (actual.AllowMultipleValues !== false || actual.Indexed !== true
      || guid(actual.LookupList).toLowerCase() !== targetGuid(field, lists)
      || actual.LookupField !== (field.display ?? 'Title')
      || ![2, 'Restrict'].includes(actual.RelationshipDeleteBehavior)))
    throw new SpError(`${field.name} ilişkisinin hedefi, dizini veya silme kısıtı farklı.`)
  if (field.type === 'User' && (actual.AllowMultipleValues !== false || ![0, 'PeopleOnly'].includes(actual.SelectionMode)))
    throw new SpError(`${field.name} tek bir kullanıcıyla sınırlı olmalı.`)
}

async function missingFields(rest: SharePointRest, info: Info, spec: ListSpec, lists: ListMap) {
  // Hidden fields also reserve internal names. Never create a second field in their place.
  const fields = await rest.all(info.path + '/fields')
  const missing: FieldSpec[] = []
  for (const field of spec.fields) {
    const actual = fields.find(item => item.InternalName?.toLowerCase() === field.name.toLowerCase())
    if (!actual) {
      missing.push(field)
      continue
    }
    // Keep a stricter key if an earlier installation successfully created it.
    const legacyKey = spec.title === titles.SavedLists && field.name === 'NumKey' && actual.EnforceUniqueValues === true
    if (actual.InternalName !== field.name || actual.Hidden || actual.TypeAsString !== field.type
        || actual.ReadOnlyField || actual.RichText || actual.AppendOnly
        || !!actual.Required !== !!field.required || (!legacyKey && !!actual.EnforceUniqueValues !== !!field.unique)
        || ((field.indexed || field.unique) && !actual.Indexed))
      throw new SpError(`${field.name} sütununun türü, zorunluluğu veya dizini farklı.`)
    verifyRelation(field, actual, lists)
  }
  return missing
}

async function inspect(rest: SharePointRest, info: Info, spec: ListSpec, access: Access, lists: ListMap, preparing = false) {
  if (info.meta.HasUniqueRoleAssignments !== true) throw new SpError('Liste siteden izin devralıyor.')
  if (info.meta.EnableAttachments !== !!spec.attachments) throw new SpError('Ek dosya ayarı beklenenden farklı.')
  if (spec.title === titles.Feedback && info.meta.EnableVersioning !== false)
    throw new SpError('Geri bildirim listesinde sürüm geçmişi kapalı olmalı.')
  const security = itemSecurity(spec.title, spec.ownItems)
  const upgradeProfile = spec.title === titles.Profiles && info.meta.ReadSecurity === 2 && info.meta.WriteSecurity === 2
  if (security && !upgradeProfile &&
      (info.meta.ReadSecurity !== security.ReadSecurity || info.meta.WriteSecurity !== security.WriteSecurity))
    throw new SpError(`${spec.title} öğe okuma veya düzenleme ayarları beklenenden farklı.`)
  const fields = await missingFields(rest, info, spec, lists)
  const installer = !spec.submit || preparing ? info.installer : undefined
  const grants = await missingRoles(rest, info.path, spec, access, installer)
  return { fields, grants, upgradeProfile }
}

function missing(name: string, message: string): Check {
  return { name, ok: false, missing: true, message }
}

function failure(name: string, error: unknown): Check {
  return { name, ok: false, message: error instanceof SpError ? error.message : 'Kurulum denetimi tamamlanamadı.' }
}

/** Read-only. Does not refresh a digest, create objects or change existing permissions. */
export async function audit(client: SharePointClient, lists: ListSpec[], directory?: DirectorySpec): Promise<Check[]> {
  const names = validate(lists)
  const checks: Check[] = []
  const { rest } = client
  let access: Access
  let accountId: number
  try {
    const account = await client.currentUser()
    accountId = account.Id
    checks.push({ name: 'Oturum', ok: account.isOwner, message: account.isOwner
      ? 'Site izinlerini yönetebilir.' : 'Tüm liste izinlerini denetlemek için site yöneticisi gerekli.' })
    access = { levels: await roles(rest), groups: new Map() }
    checks.push(access.levels.write
      ? { name: roleName, ok: true, message: 'Ekleme ve düzenleme izni doğrulandı.' }
      : missing(roleName, 'Silme yetkisi içermeyen özel yazma düzeyi eksik.'))
    if (lists.some(spec => spec.submit?.length)) {
      checks.push(access.levels.submit
        ? { name: submitRole, ok: true, message: 'Okuma ve ekleme izni doğrulandı.' }
        : missing(submitRole, 'Düzenleme yetkisi içermeyen özel gönderim düzeyi eksik.'))
    }
  } catch (error) {
    return [...checks, failure('Site izinleri', error)]
  }
  for (const name of names) {
    try {
      const id = await findGroupInfo(rest, name)
      if (id === undefined) {
        checks.push(missing(name, 'Grup henüz oluşturulmamış.'))
        continue
      }
      access.groups.set(name, id)
      checks.push({ name, ok: true, message: 'Grup ve üyelik ayarları doğrulandı.' })
    } catch (error) {
      checks.push(failure(name, error))
    }
  }
  const existing: ListMap = new Map()
  for (const { title } of lists) {
    try {
      const info = await findListInfo(rest, title)
      if (info) existing.set(title, info)
      else checks.push(missing(title, 'Liste henüz oluşturulmamış.'))
    } catch (error) {
      checks.push(failure(title, error))
    }
  }
  for (const spec of lists) {
    try {
      const info = existing.get(spec.title)
      if (!info) continue
      const { fields, grants, upgradeProfile } = await inspect(rest, info, spec, access, existing)
      const problems = []
      if (upgradeProfile && info.installer !== accountId)
        throw new SpError('Profil okuma ayarını güncellemek için ilk kurulum hesabını kullanın.')
      if (info.meta.ItemCount !== 0 && (grants.size || fields.some(field => field.required)))
        throw new SpError('Kayıt bulunan listede izin veya zorunlu sütun eksik. Otomatik güncelleme durduruldu.')
      if (upgradeProfile) problems.push('İlk kurulum hesabıyla KUR işlemi profil okumayı tüm yetkili kullanıcılara açar.')
      if (fields.length) problems.push('Eksik sütunlar ' + fields.map(field => field.name).join(', '))
      if (grants.size) problems.push(`${grants.size} izin ataması eksik.`)
      checks.push({ name: spec.title, ok: !problems.length, missing: problems.length > 0 && info.installer === accountId,
        message: problems.join(' • ') || 'Sütunlar, dizinler, ekler ve izinler doğrulandı.' })
    } catch (error) {
      checks.push(failure(spec.title, error))
    }
  }
  if (directory) {
    try {
      const ready = await checkDirectory(rest, directory, existing, access)
      checks.push(ready
        ? { name: 'Numaratör', ok: true, message: 'Yönetici bağlantıları ve liste görünürlüğü doğrulandı.' }
        : missing('Numaratör', 'Yönetici bağlantılarını ve teknik listelerin görünürlüğünü KUR ile tamamlayın.'))
    } catch (error) {
      checks.push(failure('Numaratör', error))
    }
  }
  return checks
}

async function createList(rest: SharePointRest, spec: ListSpec, installer: number) {
  const result = await rest.post('web/lists', {
    __metadata: { type: 'SP.List' }, Title: spec.title, Description: marker + '; installer=' + installer,
    BaseTemplate: 100, EnableAttachments: !!spec.attachments, OnQuickLaunch: false,
    ...(spec.title === titles.Feedback ? { EnableVersioning: false } : {}),
    ...itemSecurity(spec.title, spec.ownItems),
  })
  const info = await listInfo(rest, spec.title)
  if (guid(result.Id) !== guid(info.meta.Id) || info.installer !== installer || info.meta.ItemCount !== 0)
    throw new SpError('Yeni listenin kimliği doğrulanamadı. İzinleri denetleyin.')
  return info
}

type Plan = { info: Info; spec: ListSpec } & Awaited<ReturnType<typeof inspect>>

async function populatedPlans(rest: SharePointRest, specs: ListSpec[], access: Access, existing: ListMap, installer: number) {
  const plans: Plan[] = []
  for (const spec of specs) {
    const info = existing.get(spec.title)
    if (!info || info.meta.ItemCount === 0) continue
    const { fields, grants, upgradeProfile } = await inspect(rest, info, spec, access, existing)
    if (grants.size || fields.some(field => field.required))
      throw new SpError(`${spec.title} verisi korunuyor. Eksik izin veya zorunlu sütun var.`)
    if (!fields.length && !upgradeProfile) continue
    if (info.installer !== installer || !Number.isSafeInteger(info.meta.ItemCount) || info.meta.ItemCount < 1)
      throw new SpError(`${spec.title} için ilk kurulum hesabı veya kayıt sayısı doğrulanamadı.`)
    plans.push({ info, spec, fields, grants, upgradeProfile })
  }
  return plans
}

async function prepareEmpty(rest: SharePointRest, info: Info, spec: ListSpec, access: Access) {
  if (info.meta.HasUniqueRoleAssignments === false) {
    await rest.post(info.path + '/breakroleinheritance(copyRoleAssignments=false,clearSubscopes=false)')
    await grant(rest, info.path, access.levels.ownerGroup, access.levels.admin)
    const refreshed = await listInfo(rest, spec.title)
    if (refreshed.path !== info.path || refreshed.installer !== info.installer || refreshed.meta.ItemCount !== 0)
      throw new SpError('Kurulum sırasında liste değişti. İzinleri ve kayıtları denetleyin.')
    info = refreshed
  }
  return info
}

async function step<T>(name: string, action: () => Promise<T>) {
  try {
    return await action()
  } catch (error) {
    if (!(error instanceof SpError)) throw error
    throw new SpError(`${name} • ${error.message}`, error.status, error.uncertain)
  }
}

async function upgradeProfileReads(rest: SharePointRest, plan: Plan, access: Access) {
  const { info, spec } = plan
  const verify = async (read: number) => {
    const current = await listInfo(rest, spec.title)
    const { meta } = current
    if (current.path !== info.path || !info.installer || current.installer !== info.installer ||
        meta.ItemCount !== info.meta.ItemCount || meta.HasUniqueRoleAssignments !== true ||
        meta.ReadSecurity !== read || meta.WriteSecurity !== 2)
      throw new SpError('Liste kimliği, kayıt sayısı veya erişim ayarı doğrulanamadı.')
    const missing = await missingRoles(rest, current.path, spec, access, current.installer)
    if (missing.size !== plan.grants.size || [...missing.keys()].some(id => !plan.grants.has(id)))
      throw new SpError('Kurulum sırasında grup izinleri değişti.')
    return meta
  }
  const before = await verify(2)
  const status = await rest.shareProfileReads(info.path, before.__metadata?.etag)
  await step(`MERGE HTTP ${status} sonrası denetim`, () => verify(1))
}

async function applyPlans(rest: SharePointRest, plans: Plan[], lists: ListMap, access: Access) {
  for (const plan of plans) {
    if (plan.upgradeProfile)
      await step(titles.Profiles + ' okuma ayarı', () => upgradeProfileReads(rest, plan, access))
  }
  // Resolve every list GUID and create regular target columns before referring to them.
  const pending = plans.flatMap(({ info, fields }) => fields.map(field => ({ info, field })))
  pending.sort((a, b) => Number(a.field.type === 'Lookup') - Number(b.field.type === 'Lookup'))
  for (const { info, field } of pending) {
    await step(`${info.meta.Title}.${field.name} POST createfieldasxml`, () => rest.post(info.path + '/fields/createfieldasxml', {
      parameters: {
        __metadata: { type: 'SP.XmlSchemaFieldCreationInformation' },
        SchemaXml: fieldXml(field, lists), Options: 8, // AddFieldInternalNameHint
      },
    }))
  }
  for (const { spec, info, fields } of plans) {
    if (!fields.length) continue
    const missing = await step(`${spec.title} sütun denetimi`, () => missingFields(rest, info, spec, lists))
    if (missing.length)
      throw new SpError(`${spec.title} yazma sonrası doğrulanamayan sütunlar • ${missing.map(f => f.name).join(', ')}. Grup izinleri verilmedi.`)
  }
  for (const { info, grants, spec } of plans) {
    // Do not grant submissions while a former installer could retain access.
    if (spec.submit && info.meta.ItemCount === 0) {
      const owner = access.levels.ownerGroup
      if (grants.has(owner)) {
        await grant(rest, info.path, owner, access.levels.admin)
        grants.delete(owner)
      }
      await removeInstallerGrant(rest, info, spec, access)
    }
    for (const [principal, role] of grants)
      await step(`${info.meta.Title} izin ataması`, () => grant(rest, info.path, principal, role))
  }
}

async function removeInstallerGrant(rest: SharePointRest, info: Info, spec: ListSpec, access: Access) {
  const { path, installer } = info
  if (!installer || info.meta.ItemCount !== 0) throw new SpError('Kurulum hesabı veya boş liste doğrulanamadı.')
  const missing = await missingRoles(rest, path, spec, access, installer)
  if (missing.has(access.levels.ownerGroup))
    throw new SpError('Site sahipleri izni doğrulanamadı. Kurulum hesabının erişimi korundu.')
  const roles = await rest.all(path + '/roleassignments?$select=PrincipalId')
  if (!roles.some(row => row.PrincipalId === installer)) return
  await rest.post(path + '/roleassignments/removeroleassignment(principalid=' + installer +
    ',roledefid=' + access.levels.admin + ')')
  await missingRoles(rest, path, spec, access)
}

/** Explicit administrator action. No deletes, permissions replacement or automatic retries. */
export async function provision(client: SharePointClient, lists: ListSpec[], confirmation: string, directory?: DirectorySpec): Promise<Check[]> {
  if (confirmation !== 'KUR') throw new SpError('Kurulum için KUR yazın.')
  const names = validate(lists)
  const account = await client.currentUser()
  if (!account.isOwner) throw new SpError('Kurulum için site izinlerini yönetme yetkisi gerekli.', 403)
  const { rest } = client
  const access: Access = { levels: await roles(rest), groups: new Map() }
  // Resolve every name before the first mutation. A collision is never an invitation to adopt a list.
  for (const name of names) {
    const id = await findGroupInfo(rest, name)
    if (id) access.groups.set(name, id)
  }
  const existing = new Map<string, Info>()
  for (const { title } of lists) {
    const info = await findListInfo(rest, title)
    if (info) existing.set(title, info)
  }
  if (directory) await findDirectory(rest)
  client.clearSchema()
  try {
    // Preflight populated lists before making any changes, including creating groups.
    const plans = await populatedPlans(rest, lists, access, existing, account.Id)
    await createMissingAccess(rest, access, names, lists.some(spec => !!spec.submit?.length))
    for (const spec of lists) {
      const current = existing.get(spec.title) ?? await createList(rest, spec, account.Id)
      if (current.meta.ItemCount !== 0) continue
      if (current.installer !== account.Id) {
        if (spec.title === titles.Profiles && current.meta.ReadSecurity === 2)
          throw new SpError(titles.Profiles + ' için ilk kurulum hesabını kullanın.')
        continue
      }
      const info = await prepareEmpty(rest, current, spec, access)
      existing.set(spec.title, info)
      plans.push({ info, spec, ...await inspect(rest, info, spec, access, existing, true) })
    }
    await applyPlans(rest, plans, existing, access)
    if (directory) await setupDirectory(rest, directory, existing, access, account.Id)
  } catch (error) {
    return [failure('Kurulum durdu. Yeniden denemeden önce denetleyin.', error), ...await audit(client, lists, directory)]
  }
  return audit(client, lists, directory)
}
