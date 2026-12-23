import { checkName, groupInfo, loadTable, marker, type Table } from './catalog.ts'
import { checkId, checkTag, peopleSearchPath, SharePointRest, uncertain, type Entity } from './rest.ts'
import { odataString, readBatchSize, SpError, type Query, type Row, type Store } from './store.ts'
import { groups } from './names.ts'
import { everyone, isEveryonePrincipal, type GroupPrincipal } from './principals.ts'

export type SiteUser = { Id: number; LoginName: string; Title: string; Email?: string }
export type CurrentUser = SiteUser & { Groups: string[]; isOwner: boolean }
export type DirectoryPerson = { login: string; name: string; email: string }

const suggestionLimit = 10

function directoryPeople(raw: unknown): DirectoryPerson[] {
  const invalid = new SpError('Kişi arama yanıtı geçersiz.')
  if (typeof raw !== 'string') throw invalid
  let results: unknown
  try {
    results = JSON.parse(raw)
  } catch {
    throw invalid
  }
  if (!Array.isArray(results)) throw invalid
  const people = new Map<string, DirectoryPerson>()
  for (const person of results) {
    if (person?.EntityType !== 'User' || person.IsResolved !== true || typeof person.Key !== 'string') continue
    // A short name could be reassigned to the site's default domain when saved.
    const login = person.Key.replace(/^i:0#\.w\|/i, '')
    if (login.length > 255 || /[\x00-\x1f]/.test(login) || !/^[^\\/@|\s]+\\[^\\/@|\s]+$/.test(login)) continue
    const key = login.toLowerCase()
    if (people.has(key)) continue
    const name = typeof person.DisplayText === 'string' ? person.DisplayText.trim() : ''
    const email = typeof person.EntityData?.Email === 'string' ? person.EntityData.Email.trim() : ''
    people.set(key, { login, name: name || login, email })
    if (people.size === suggestionLimit) break
  }
  return [...people.values()]
}

function user(raw: Entity): SiteUser {
  if (typeof raw.LoginName !== 'string' || !raw.LoginName || /^c:/i.test(raw.LoginName.trim())
    || (raw.PrincipalType !== undefined && raw.PrincipalType !== 1))
    throw new SpError('Kullanıcı hesabı doğrulanamadı.')
  return { Id: checkId(raw.Id), LoginName: raw.LoginName, Title: raw.Title || raw.LoginName, Email: raw.Email }
}

function fileLiteral(name: string) {
  if (!name?.trim() || name !== name.trim() || /[\\/:*?"<>|#%\x00-\x1f]|\.$/.test(name))
    throw new SpError('Geçersiz dosya adı.')
  return "'" + encodeURIComponent(name.replace(/'/g, "''")).replace(/'/g, '%27') + "'"
}

/** One instance per authenticated SharePoint web and browser session. */
export class SharePointClient implements Store {
  readonly rest: SharePointRest
  private tables = new Map<string, Promise<Table>>()

  constructor(webUrl: string, fetcher?: typeof fetch) {
    this.rest = new SharePointRest(webUrl, fetcher)
  }

  now() {
    return this.rest.now()
  }

  clearSchema() {
    this.tables.clear()
  }

  private table(title: string, signal?: AbortSignal): Promise<Table> {
    signal?.throwIfAborted()
    const cached = this.tables.get(title)
    if (cached) return cached
    const pending = loadTable(this.rest, title, signal)
    // An abortable request must not cancel an unrelated caller's metadata lookup.
    if (!signal) this.tables.set(title, pending)
    pending.then(
      () => { if (signal && !this.tables.has(title)) this.tables.set(title, pending) },
      () => { if (this.tables.get(title) === pending) this.tables.delete(title) },
    )
    return pending
  }

  async currentUser(): Promise<CurrentUser> {
    const [identity, groups, web] = await Promise.all([
      this.rest.get('web/currentuser?$select=Id,Title,Email,LoginName,PrincipalType'),
      this.rest.all('web/currentuser/groups?$select=Title,Description'),
      this.rest.get('web?$select=EffectiveBasePermissions'),
    ])
    // SP.PermissionKind.ManagePermissions = 26 (one-based bit position).
    const isOwner = !!(Number(web.EffectiveBasePermissions?.Low) & (1 << 25))
    const Groups = groups.filter(group => group.Description === marker).map(group => group.Title)
    return { ...user(identity), isOwner, Groups }
  }

  /** Search without adding anyone to the site's user information list. */
  async searchPeople(query: string, signal?: AbortSignal): Promise<DirectoryPerson[]> {
    const term = query.trim()
    if (term.length < 3) return []
    if (term.length > 255 || /[\x00-\x1f]/.test(term)) throw new SpError('Geçersiz kişi araması.')
    const result = await this.rest.post(peopleSearchPath, {
      queryParams: {
        __metadata: { type: 'SP.UI.ApplicationPages.ClientPeoplePickerQueryParameters' },
        QueryString: term, MaximumEntitySuggestions: suggestionLimit,
        PrincipalSource: 15, PrincipalType: 1, // Users only, across the site's configured sources.
        AllowEmailAddresses: false, AllowMultipleEntities: false, AllUrlZones: false,
      },
    }, undefined, signal)
    return directoryPeople(result.ClientPeoplePickerSearchUser)
  }

  /** SharePoint may add the resolved account to the site's user information list. */
  async ensureUser(login: string): Promise<SiteUser> {
    if (!login?.trim() || /^c:/i.test(login.trim()) || /[\x00-\x1f]/.test(login)) throw new SpError('Geçersiz kullanıcı hesabı.')
    return user(await this.rest.post('web/ensureuser', { logonName: login.trim() }))
  }

  async resolveGroupPrincipal(principal: typeof everyone): Promise<GroupPrincipal> {
    if (principal.kind !== everyone.kind || principal.login !== everyone.login || !(await this.currentUser()).isOwner)
      throw new SpError('Bu grup için site sahibi yetkisi gerekli.', 403)
    const raw = await this.rest.post('web/ensureuser', { logonName: everyone.login })
    if (raw.LoginName !== everyone.login || raw.PrincipalType !== 4)
      throw new SpError('SharePoint Everyone kimliğini doğrulamadı.', 409)
    return { ...everyone, id: checkId(raw.Id) }
  }

  private async readerMembership(principal: GroupPrincipal) {
    if (!isEveryonePrincipal(principal)) throw new SpError('Grup kimliği doğrulanamadı.', 403)
    const path = 'web/sitegroups(' + await groupInfo(this.rest, groups.reader) + ')/users'
    const rows = await this.rest.all(path + '?$select=Id,LoginName,PrincipalType&$filter=Id%20eq%20' + principal.id, 2)
    if (rows.length && (rows.length !== 1 || rows[0].Id !== principal.id ||
        rows[0].LoginName !== principal.login || rows[0].PrincipalType !== 4))
      throw new SpError('SharePoint grup üyeliği doğrulanamadı.', 403)
    return { path, member: rows.length === 1 }
  }

  async hasReaderPrincipal(principal: GroupPrincipal) {
    return (await this.readerMembership(principal)).member
  }

  // Broad claims must never pass through the general-purpose group writer.
  async setReaderPrincipal(principal: GroupPrincipal, active: boolean) {
    if (typeof active !== 'boolean' || !(await this.currentUser()).isOwner)
      throw new SpError('Grup yönetimi için site izni gerekli.', 403)
    const { path, member } = await this.readerMembership(principal)
    if (member === active) return
    if (active) await this.rest.post(path, { __metadata: { type: 'SP.User' }, LoginName: principal.login })
    else await this.rest.post(path + '/removeById(' + principal.id + ')')
  }

  async changeGroup(group: string, login: string, add: boolean): Promise<void> {
    checkName(group)
    if (!(await this.currentUser()).isOwner) throw new SpError('Grup yönetimi için site izni gerekli.', 403)
    const path = `web/sitegroups(${await groupInfo(this.rest, group)})/users`
    const target = await this.ensureUser(login)
    const member = async () => (await this.rest.all(path + `?$select=Id&$filter=Id%20eq%20${target.Id}`))
      .some(entry => entry.Id === target.Id)
    if (await member() === add) return
    if (add) await this.rest.post(path, { __metadata: { type: 'SP.User' }, LoginName: target.LoginName })
    else await this.rest.post(path + `/removeById(${target.Id})`)
    try {
      if (await member() === add) return
    } catch {
      throw uncertain('Değişiklikten sonra grup üyeliği okunamadı.')
    }
    throw uncertain('Grup üyeliği doğrulanamadı.')
  }

  async rows(list: string, query: Query = {}): Promise<Row[]> {
    if (query.top !== undefined && (!Number.isSafeInteger(query.top) || query.top < 1))
      throw new SpError('Kayıt sınırı pozitif tam sayı olmalı.')
    const table = await this.table(list, query.signal)
    const records = await this.rest.all(table.queryPath(query), query.top, query.signal)
    return records.map(table.row)
  }

  // Keep the same concurrency limit as individual publication operations on older servers.
  private async singleReads(paths: string[]) {
    const rows: (Entity | undefined)[] = []
    for (let i = 0; i < paths.length; i += 6) {
      const group = await Promise.all(paths.slice(i, i + 6).map(path => this.rest.get(path)))
      for (const result of group) {
        if (!Array.isArray(result.results) || result.results.length > 1 || result.__next)
          throw new SpError('Liste sorgusu doğrulanamadı.')
        rows.push(result.results[0])
      }
    }
    return rows
  }

  async lookupMany(list: string, field: 'NumKey' | 'NumNumber' | 'Id', keys: string[]) {
    const table = await this.table(list)
    const found = new Map<string, Row>()
    const unique = [...new Set(keys)]
    for (let start = 0; start < unique.length; start += readBatchSize) {
      const group = unique.slice(start, start + readBatchSize)
      const paths = group.map(key => {
        const value = field === 'Id' ? String(checkId(Number(key))) : odataString(key)
        return table.queryPath({ filter: field + ' eq ' + value }) + '&$top=1'
      })
      const rows = await this.rest.batchGet(paths) ?? await this.singleReads(paths)
      for (const [index, raw] of rows.entries()) {
        if (raw === undefined) continue
        const row = table.row(raw)
        const value = field === 'Id' ? String(row.Id) : row[field]
        if (value !== group[index]) throw new SpError('Okunan kayıt anahtarı eşleşmiyor.')
        found.set(value, row)
      }
    }
    return found
  }

  async get(list: string, id: number): Promise<Row> {
    checkId(id)
    const table = await this.table(list)
    const row = table.row(await this.rest.get(`${table.items}(${id})`))
    if (row.Id !== id) throw new SpError('Yanıttaki kayıt kimliği doğrulanamadı.')
    return row
  }

  async create(list: string, fields: Record<string, unknown>): Promise<Row> {
    const table = await this.table(list)
    const created = await this.rest.post(table.items, table.body(fields))
    try {
      if (created.__metadata?.etag && created.Title !== undefined) return table.row(created)
      return await this.get(list, checkId(created.Id ?? created.ID))
    } catch {
      throw uncertain('Eklenen kayıt doğrulanamadı.')
    }
  }

  async update(list: string, row: Row, changes: Record<string, unknown>): Promise<Row> {
    const id = checkId(row.Id)
    const tag = checkTag(row.etag)
    const table = await this.table(list)
    await this.rest.post(`${table.items}(${id})`, table.body(changes), tag)
    try {
      return await this.get(list, id)
    } catch {
      throw uncertain('Güncelleme sonrasında kayıt okunamadı.')
    }
  }

  private async attachments(list: string, id: number, signal?: AbortSignal) {
    checkId(id)
    const table = await this.table(list, signal)
    if (!table.attachments) throw new SpError('Bu listede dosya ekleri kapalı.')
    return `${table.items}(${id})/AttachmentFiles`
  }

  async attachmentNames(list: string, id: number, signal?: AbortSignal): Promise<string[]> {
    const path = await this.attachments(list, id, signal)
    const files = await this.rest.all(path + '?$select=FileName', undefined, signal)
    return files.map(file => {
      if (typeof file.FileName !== 'string') throw new SpError('Dosya adı okunamadı.')
      return file.FileName
    })
  }

  /** Fetch exposes upload milestones only. 100 means a second read verified the uploaded name. */
  async attach(list: string, id: number, name: string, data: Blob, signal?: AbortSignal,
    progress?: (pct: number) => void): Promise<void> {
    const literal = fileLiteral(name)
    const path = await this.attachments(list, id, signal)
    const names = await this.attachmentNames(list, id, signal)
    if (names.some(item => item.toLowerCase() === name.toLowerCase()))
      throw new SpError('Aynı adlı dosya zaten var.', 409)
    progress?.(0)
    await this.rest.post(path + `/add(FileName=${literal})`, data, undefined, signal)
    progress?.(95)
    try {
      if (!(await this.attachmentNames(list, id, signal)).includes(name)) throw new Error()
    } catch {
      throw uncertain('Yükleme doğrulanamadı.')
    }
    progress?.(100)
  }

  async download(list: string, id: number, name: string): Promise<Blob> {
    const literal = fileLiteral(name)
    return this.rest.download(await this.attachments(list, id) + `(${literal})/$value`)
  }
}
