import { checkId, checkTag, type Entity, type SharePointRest } from './rest.ts'
import { SpError, type Query, type Row } from './store.ts'
import { lists, prefix } from './names.ts'

export const marker = 'Numarator / ' + prefix + ' / v1'

export function checkName(name: string) {
  // A single suffix also keeps the old test namespace outside production.
  if (typeof name !== 'string' || !name.startsWith(prefix) || !/^[a-zA-Z][a-zA-Z0-9]*$/.test(name.slice(prefix.length)))
    throw new SpError(prefix + ' alanı dışında işlem yapılamaz.')
  return name
}

export function guid(value: string): string {
  const id = String(value).replace(/^\{(.+)\}$/, '$1')
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id))
    throw new SpError('Liste kimliği doğrulanamadı.')
  return id
}

// Only a successful empty collection proves absence. Direct lookups can fail with 400 or 500.
async function findByTitle(rest: SharePointRest, collection: 'lists' | 'sitegroups', title: string, select: string,
  signal?: AbortSignal): Promise<Entity | undefined> {
  const rows = await rest.all(`web/${collection}?$select=${select}&$filter=Title%20eq%20'${checkName(title)}'`, 2, signal)
  if (rows.length > 1) throw new SpError(`${title} adıyla birden fazla sonuç bulundu.`)
  return rows[0]
}

export function itemSecurity(title: string, ownItems = false) {
  if (title === lists.Profiles) return { ReadSecurity: 1, WriteSecurity: 2 }
  if (ownItems || title === lists.SavedLists || title === lists.Favorites ||
      title === lists.AnnouncementReads || title === lists.SegmentFavorites ||
      title === lists.Feedback || title === lists.FeedbackReads) {
    return { ReadSecurity: 2, WriteSecurity: 2 }
  }
}
function listSelect(title: string) {
  return 'Id,Title,Description,BaseTemplate,ListItemEntityTypeFullName,EnableAttachments,HasUniqueRoleAssignments,ItemCount,Hidden,DefaultViewUrl'
    + (itemSecurity(title) ? ',ReadSecurity,WriteSecurity' : '')
    + (title === lists.Feedback ? ',EnableVersioning' : '')
}

function verifyList(title: string, meta: Entity) {
  const suffix = typeof meta.Description === 'string' && meta.Description.startsWith(marker)
    ? meta.Description.slice(marker.length) : ''
  const installer = /^; installer=[1-9]\d*$/.test(suffix) ? checkId(Number(suffix.split('=')[1])) : undefined
  if ((!installer && meta.Description !== marker) || meta.Title !== title || meta.BaseTemplate !== 100
      || !/^SP\.Data\.[A-Za-z0-9_]+$/.test(meta.ListItemEntityTypeFullName))
    throw new SpError('Liste adı, türü veya Numaratör kurulum işareti doğrulanamadı.')
  return { path: `web/lists(guid'${guid(meta.Id)}')`, installer, meta }
}

export async function listInfo(rest: SharePointRest, title: string, signal?: AbortSignal) {
  const meta = await rest.get(`web/lists/getbytitle('${checkName(title)}')?$select=${listSelect(title)}`, signal)
  return verifyList(title, meta)
}

export async function findListInfo(rest: SharePointRest, title: string, signal?: AbortSignal) {
  const meta = await findByTitle(rest, 'lists', title, listSelect(title), signal)
  return meta && verifyList(title, meta)
}

const groupSelect = 'Id,Title,Description,AllowMembersEditMembership,AutoAcceptRequestToJoinLeave'

function verifyGroup(title: string, group: Entity) {
  if (group.Title !== title || group.Description !== marker || group.AllowMembersEditMembership !== false
      || group.AutoAcceptRequestToJoinLeave !== false)
    throw new SpError('Grup adı, kurulum işareti veya üyelik güvenliği doğrulanamadı.')
  return checkId(group.Id)
}

export async function groupInfo(rest: SharePointRest, title: string) {
  const group = await rest.get(`web/sitegroups/getbyname('${checkName(title)}')?$select=${groupSelect}`)
  return verifyGroup(title, group)
}

export async function findGroupInfo(rest: SharePointRest, title: string) {
  const group = await findByTitle(rest, 'sitegroups', title, groupSelect)
  return group && verifyGroup(title, group)
}

export function listFields(rest: SharePointRest, path: string, signal?: AbortSignal) {
  return rest.all(path + '/fields?$filter=Hidden%20eq%20false', undefined, signal)
}

const protectedFields = new Set([
  'id', 'etag', 'created', 'modified', 'author', 'authorid', 'editor', 'editorid',
  'attachments', 'contenttype', 'contenttypeid', 'fileref', 'fileleafref', 'guid',
  '__metadata', '__proto__', 'constructor', 'prototype', 'owshiddenversion', '_uiversionstring',
])

function identifier(name: string) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) throw new SpError('Geçersiz sütun iç adı.')
  return name
}

export type Table = Awaited<ReturnType<typeof loadTable>>

/** Field titles may be localized. Use InternalName in the app and EntityPropertyName over REST. */
export async function loadTable(rest: SharePointRest, title: string, signal?: AbortSignal) {
  // The publication gate is read before routing to setup, even on an empty site.
  const info = title === lists.Sequences
    ? await findListInfo(rest, title, signal)
    : await listInfo(rest, title, signal)
  if (!info) throw new SpError('Sayaç listesi henüz kurulmadı. Sistem ekranını açın.', 404)
  const { meta, path } = info
  if (meta.HasUniqueRoleAssignments !== true)
    throw new SpError('Liste izinleri ayrılmamış. Önce kurulumu denetleyin.')
  const security = itemSecurity(title)
  if (security && (meta.ReadSecurity !== security.ReadSecurity || meta.WriteSecurity !== security.WriteSecurity))
    throw new SpError('Liste gizlilik ayarları doğrulanamadı.')
  if (title === lists.Feedback && meta.EnableVersioning !== false)
    throw new SpError('Geri bildirim listesinde sürüm geçmişi kapalı olmalı.')
  const fields = await listFields(rest, path, signal)
  const columns = new Map<string, Entity>()
  const aliases = new Map<string, string>()
  for (const field of fields) {
    const { InternalName: name, EntityPropertyName: property } = field
    if (name && property && name !== 'ID' && property !== name) aliases.set(name, property)
    // A lookup's bare property represents navigation. Only its scalar Id is writable.
    if (field.AllowMultipleValues || ['LookupMulti', 'UserMulti'].includes(field.TypeAsString)) continue
    const reference = field.TypeAsString === 'Lookup' || field.TypeAsString === 'User'
    const key = reference ? name + 'Id' : name
    if (columns.has(key)) throw new SpError('Birden çok sütun aynı kayıt alanına bağlanıyor.')
    if (reference && aliases.has(name)) aliases.set(key, property + 'Id')
    columns.set(key, field)
  }
  const property = (field: string) => field === 'ID' ? 'Id' : identifier(aliases.get(field) ?? field)

  function row(raw: Entity): Row {
    const Id = checkId(raw.Id ?? raw.ID)
    const etag = checkTag(raw.__metadata?.etag)
    const result: Row = { ...raw, Id, etag, Title: raw.Title ?? '' }
    for (const [internal, key] of aliases) {
      if (Object.prototype.hasOwnProperty.call(raw, key) && !protectedFields.has(internal.toLowerCase())) result[internal] = raw[key]
    }
    return result
  }

  function body(values: Record<string, unknown>): Entity {
    const result: Entity = { __metadata: { type: meta.ListItemEntityTypeFullName } }
    if (!Object.keys(values).length) throw new SpError('Kaydedilecek alan yok.')
    for (const [name, value] of Object.entries(values)) {
      const key = property(name)
      const field = columns.get(name)
      if (protectedFields.has(name.toLowerCase()) || protectedFields.has(key.toLowerCase())
          || Object.prototype.hasOwnProperty.call(result, key) || !field || field.ReadOnlyField || field.RichText || field.AppendOnly)
        throw new SpError('Bilinmeyen, yinelenen veya salt okunur sütuna yazılamaz.')
      if (field.Required && (value === null || value === '')) throw new SpError('Zorunlu sütun boş bırakılamaz.')
      if (value !== null && (field.TypeAsString === 'Lookup' || field.TypeAsString === 'User')) checkId(value)
      if (value !== null && typeof value !== 'string' && typeof value !== 'boolean' && !Number.isFinite(value))
        throw new SpError('Yalnızca metin, sayı, mantıksal değer veya boş değer kaydedilebilir.')
      result[key] = value
    }
    return result
  }

  function queryPath(query: Query) {
    const params = new URLSearchParams()
    if (query.select) params.set('$select', [...new Set(['Id', 'Title', ...query.select.map(property)])].join(','))
    const order = (query.orderBy || 'Id asc').split(',').map(part => {
      const match = /^(\w+)(?: +(asc|desc))?$/i.exec(part.trim())
      if (!match) throw new SpError('Sıralama ifadesi geçersiz.')
      return property(match[1]) + ' ' + (match[2] ?? 'asc')
    })
    if (!order.some(part => /^Id /i.test(part))) order.push('Id asc')
    params.set('$orderby', order.join(','))
    // Leave quoted text intact, including escaped apostrophes.
    if (query.filter) params.set('$filter', query.filter.replace(/'(?:''|[^'])*'|\b\w+\b/g, token =>
      aliases.has(token) || token === 'ID' ? property(token) : token))
    return path + '/items?' + params.toString().replace(/\+/g, '%20')
  }

  return { items: path + '/items', attachments: meta.EnableAttachments === true, row, body, queryPath }
}
