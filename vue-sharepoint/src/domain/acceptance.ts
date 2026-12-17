import { byKey, create, encode, gateKey, lists, schemaVersion } from './schema.ts'
import { SpError, odataString, type Store } from '../sharepoint/store.ts'
import type { Check } from '../sharepoint/provision.ts'

type ProbeStore = Store & {
  currentUser(): Promise<{ isOwner: boolean }>
  attachmentNames(list: string, id: number): Promise<string[]>
}

export type AcceptanceReport = {
  started: string
  key: string
  settingsId?: number
  attachmentId?: number
  checks: Check[]
  ok: boolean
}

/** Check for both seed records without implicitly initializing a SharePoint list. */
export async function hasBootstrap(db: Store): Promise<boolean> {
  return (await byKey(db, 'Sequences', gateKey))?.NumSchema===schemaVersion && !!await byKey(db, 'Roles', 'catalog')
}

async function expectConflict(action: () => Promise<unknown>, status: number) {
  try {
    await action()
  } catch (error) {
    if (error instanceof SpError && !error.uncertain && error.status === status) return
    throw error
  }
  throw new SpError('Sunucu, reddedilmesi gereken bir yazmayı kabul etti.')
}

/** Creates durable probe items only. The report contains no identity, URLs, headers or document content. */
export async function acceptance(db: ProbeStore, confirmation: string): Promise<AcceptanceReport> {
  if (confirmation !== 'TEST') throw new SpError('Kabul sınaması için TEST yazın.')
  if (!(await db.currentUser()).isOwner) throw new SpError('Kabul sınaması için site yöneticisi gerekli.', 403)
  if (!await hasBootstrap(db)) throw new SpError('Önce başlangıç kayıtlarını oluşturun.')
  const key = 'probe:' + crypto.randomUUID()
  const report: AcceptanceReport = { key, started: db.now().toISOString(), checks: [], ok: false }
  let stage = 'Kayıt ekleme ve güncelleme'
  const pass = (message: string) => report.checks.push({ name: stage, ok: true, message })
  try {
    const initial = await create(db, 'Settings', key, { probe: true, revision: 1 })
    report.settingsId = initial.Id
    const NumData = encode({ probe: true, revision: 2 })
    const updated = await db.update(lists.Settings, initial, { NumData })
    if (updated.NumData !== NumData || updated.etag === initial.etag)
      throw new SpError('Güncellenen veri veya ETag doğrulanamadı.')
    pass('Yeni sürüm okundu.')

    stage = 'Eski ETag ile güncelleme'
    await expectConflict(() => db.update(lists.Settings, initial, { NumData: initial.NumData }), 412)
    pass('HTTP 412 ile reddedildi.')

    stage = 'Benzersiz anahtar'
    await expectConflict(() => create(db, 'Settings', key, { probe: true, revision: 1 }), 409)
    const rows = await db.rows(lists.Settings, { filter: 'NumKey eq ' + odataString(key), top: 2 })
    if (rows.length !== 1 || rows[0].Id !== initial.Id || rows[0].NumData !== NumData)
      throw new SpError('Başlangıç kaydı değişti veya birden fazla kayıt bulundu.')
    pass('Tekrarlanan anahtar reddedildi. İlk kayıt korundu.')

    stage = 'Dosya ekleme, listeleme ve indirme'
    const item = await create(db, 'Attachments', key, { probe: true }, { NumDocument: 'probe' })
    report.attachmentId = item.Id
    const name = "Numaratör'ün sınaması.txt"
    const data = 'Numaratör • ' + key
    await db.attach(lists.Attachments, item.Id, name, new Blob([data], { type: 'text/plain' }))
    const files = await db.attachmentNames(lists.Attachments, item.Id)
    if (!files.includes(name) || await (await db.download(lists.Attachments, item.Id, name)).text() !== data)
      throw new SpError('İndirilen dosya veya adı doğrulanamadı.')
    pass('Dosya adı ve içeriği eşleşti.')
    report.ok = true
  } catch (error) {
    report.checks.push({
      name: stage, ok: false,
      message: error instanceof SpError ? error.message : 'Sınama tamamlanamadı. Deneme kayıtlarını kontrol edin.',
    })
  }
  return report
}
