import { SpError } from './store.ts'

// Only parsed verbose OData responses are exposed to the SharePoint adapters.
export type Entity = Record<string, any>
const verbose = 'application/json;odata=verbose'
const hints: Record<number, string> = {
  400: 'Alanları, benzersiz değerleri ve sorguyu kontrol edin.',
  401: 'Kullanıcı oturumu doğrulanamadı.',
  403: 'Erişim reddedildi. İzinleri ve oturumu kontrol edin.',
  404: 'Site, liste veya kayıt bulunamadı.',
  409: 'Başka bir değişiklikle veya benzersiz bir değerle çakışma var.',
  412: 'Kayıt değişti. Son sürümü inceleyin.',
  413: 'Gönderilen veri çok büyük.',
  429: 'İstek sınırına ulaşıldı. Daha sonra yeniden deneyin.',
  500: 'Sunucu işlemi tamamlayamadı. Liste eşiğini ve sütunları kontrol edin.',
  503: 'Sunucu geçici olarak kullanılamıyor.',
}

export function uncertain(message: string, status = 0) {
  return new SpError(message + ' Yazma sonucu belirsiz. Tekrarlamadan önce kayıtları kontrol edin.', status, true)
}

export function checkId(id: unknown): number {
  if (typeof id !== 'number' || !Number.isInteger(id) || id < 1 || id > 2147483647)
    throw new SpError('Geçerli bir kayıt kimliği gerekiyor.')
  return id
}

export function checkTag(tag: unknown): string {
  if (typeof tag !== 'string' || !/^(?:W\/)?"[!#-~]+"$/.test(tag))
    throw new SpError('Geçerli bir ETag gerekli. Kaydı yenileyin.')
  return tag
}

function apiRoot(webUrl: string): string {
  const origin = globalThis.location?.origin
  let url: URL
  try {
    url = new URL(webUrl, origin)
  } catch {
    throw new SpError('Sunucu adresi geçersiz.')
  }
  if (!webUrl.trim() || url.protocol !== 'https:' || (origin && url.origin !== origin)
      || url.username || url.password || url.search || url.hash || /[\\?#]/.test(webUrl))
    throw new SpError('Aynı kaynaktaki sunucu adresini kullanın.')
  return url.href.replace(/\/+$/, '') + '/_api/'
}

function isEntity(data: unknown): data is Entity {
  return !!data && typeof data === 'object' && !Array.isArray(data)
}

// A next link can point to another host or replace the original query. Never follow it.
function skipToken(link: unknown, root: string, seen: Set<string>): string {
  let tokens: string[]
  try {
    tokens = new URL(String(link), root).searchParams.getAll('$skiptoken')
  } catch {
    throw new SpError('Sayfalama bağlantısı geçersiz.')
  }
  const token = tokens[0]
  if (tokens.length !== 1 || !token || seen.has(token))
    throw new SpError('Sayfalama belirteci eksik veya tekrarlandı.')
  seen.add(token)
  return token
}

type Options = {
  method?: 'POST'
  body?: string | Blob
  headers?: Record<string, string>
  signal?: AbortSignal
}

export class SharePointRest {
  private readonly root: string
  private readonly fetcher: typeof fetch
  private offset?: number
  private digest?: { value: string; expires: number }
  private refreshing?: Promise<string>

  constructor(webUrl: string, fetcher: typeof fetch = globalThis.fetch.bind(globalThis)) {
    this.root = apiRoot(webUrl)
    this.fetcher = fetcher
  }

  now(): Date {
    if (this.offset === undefined) throw new SpError('Geçerli sunucu saati doğrulanamadı. HTTP Date başlığını denetleyin.')
    return new Date(Date.now() + this.offset)
  }

  private async request<T>(path: string, options: Options, decode: (response: Response) => Promise<T>): Promise<T> {
    const { signal, method = 'GET', body } = options
    const writing = method === 'POST' && path !== 'contextinfo'
    const url = new URL(this.root + path)
    if (!url.href.startsWith(this.root)) throw new SpError('Geçersiz sunucu yolu.')
    signal?.throwIfAborted()
    const controller = new AbortController()
    const cancel = () => controller.abort()
    signal?.addEventListener('abort', cancel)
    const timeout = setTimeout(cancel, body instanceof Blob || path.endsWith('/$value') ? 90000 : 35000)
    try {
      const response = await this.fetcher(url.href, {
        method, body, signal: controller.signal, credentials: 'same-origin', mode: 'same-origin',
        redirect: 'error', cache: 'no-store',
        headers: { Accept: verbose, 'X-FORMS_BASED_AUTH_ACCEPTED': 'f', ...options.headers },
      })
      const status = response.status
      const date = Date.parse(response.headers.get('Date') ?? '')
      if (Number.isFinite(date)) this.offset = date - Date.now()
      if (status !== 200 && !(writing && (status === 201 || status === 204))) {
        if (status === 403) this.digest = undefined
        // Server 2019 may return a duplicate index violation as HTTP 500.
        // Identify only the documented code. Never surface a server message.
        if (writing && (status === 400 || status === 500) && response.headers.get('Content-Type')?.includes('json')) {
          const body = await response.json()
          if (/^-2130575169(?:,|$)/.test(String(body?.error?.code)))
            throw new SpError('Benzersiz değer zaten kayıtlı.', 409)
        }
        const hint = `HTTP ${status} • ${hints[status] ?? 'İstek tamamlanamadı.'}`
        if (writing && (status >= 500 || status === 408 || status < 400)) throw uncertain(hint, status)
        throw new SpError(hint, status)
      }
      try {
        return await decode(response)
      } catch (error) {
        if (error instanceof SpError) throw error
        if (!writing) signal?.throwIfAborted()
        const message = `HTTP ${status} • ${method} yanıtı beklenen biçimde okunamadı. Oturumu kontrol edin.`
        throw writing ? uncertain(message, status) : new SpError(message, status)
      }
    } catch (error) {
      if (error instanceof SpError) throw error
      if (writing) throw uncertain('Sunucu yanıtı alınamadı.')
      signal?.throwIfAborted()
      throw new SpError('Sunucu yanıtı okunamadı. Bağlantıyı ve oturumu kontrol edin.')
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', cancel)
    }
  }

  private json(path: string, options: Options): Promise<Entity> {
    return this.request(path, options, async response => {
      if (response.status === 204) return {}
      const data = (await response.json())?.d
      if (!isEntity(data)) throw new TypeError()
      const etag = response.headers.get('ETag')
      if (etag && !data.__metadata?.etag) data.__metadata = { ...data.__metadata, etag }
      return data
    })
  }

  get(path: string, signal?: AbortSignal) {
    return this.json(path, { signal })
  }

  async all(path: string, top?: number, signal?: AbortSignal): Promise<Entity[]> {
    const result: Entity[] = []
    const seen = new Set<string>()
    const separator = path.includes('?') ? '&' : '?'
    let token = ''
    do {
      const limit = Math.min((top ?? Infinity) - result.length, 500)
      const page = await this.get(`${path}${separator}$top=${limit}${token}`, signal)
      if (!Array.isArray(page.results) || !page.results.every(isEntity))
        throw new SpError('Sunucudan kayıt dizisi bekleniyordu.')
      // Some collection endpoints ignore $top. Never discard rows between pages.
      for (const row of page.results) {
        result.push(row)
        if (result.length === top) break
      }
      if (!page.__next || result.length === top) break
      token = '&$skiptoken=' + encodeURIComponent(skipToken(page.__next, this.root, seen))
    } while (true)
    return result
  }

  // Cache for this web/session only. Never replay a failed write on digest expiry.
  private async formDigest(): Promise<string> {
    if (this.digest && this.digest.expires > Date.now()) return this.digest.value
    if (this.refreshing) return this.refreshing
    this.refreshing = this.json('contextinfo', { method: 'POST' }).then(data => {
      const info = data.GetContextWebInformation
      const value = info?.FormDigestValue
      if (typeof value !== 'string' || !value.trim() || /[\r\n]/.test(value))
        throw new SpError('Form doğrulama anahtarı alınamadı.')
      const lifetime = Number(info.FormDigestTimeoutSeconds)
      if (Number.isFinite(lifetime) && lifetime > 60)
        this.digest = { value, expires: Date.now() + (lifetime - 60) * 1000 }
      return value
    }).finally(() => { this.refreshing = undefined })
    return this.refreshing
  }

  async post(path: string, data?: Entity | Blob, etag?: string, signal?: AbortSignal) {
    const headers: Record<string, string> = {}
    if (etag !== undefined) {
      headers['IF-MATCH'] = checkTag(etag)
      headers['X-HTTP-Method'] = 'MERGE'
    }
    if (data) headers['Content-Type'] = data instanceof Blob ? 'application/octet-stream' : verbose
    signal?.throwIfAborted()
    headers['X-RequestDigest'] = await this.formDigest()
    const body = data instanceof Blob ? data : JSON.stringify(data)
    return this.json(path, { method: 'POST', headers, body, signal })
  }

  // List metadata may lack an ETag. This exception never applies to item updates.
  // A successful MERGE may have no response body. The installer must re-read the list.
  async shareProfileReads(path: string, etag?: string) {
    if (!/^web\/lists\(guid'[a-f0-9-]{36}'\)$/i.test(path)) throw new SpError('Liste yolu geçersiz.')
    const headers = {
      'X-HTTP-Method': 'MERGE', 'IF-MATCH': etag === undefined ? '*' : checkTag(etag),
      'Content-Type': verbose, 'X-RequestDigest': await this.formDigest(),
    }
    const body = JSON.stringify({ __metadata: { type: 'SP.List' }, ReadSecurity: 1 })
    return this.request(path, { method: 'POST', headers, body }, async response => {
      const text = await response.text()
      if (text.trim() && !isEntity(JSON.parse(text)?.d)) throw new TypeError()
      return response.status
    })
  }

  download(path: string) {
    return this.request(path, { headers: { Accept: '*/*' } }, async response => {
      if (response.headers.get('Content-Type')?.includes('text/html') && !response.headers.has('Content-Disposition'))
        throw new SpError('Dosya yerine oturum açma sayfası alındı.')
      return response.blob()
    })
  }
}
