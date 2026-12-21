import { byKey, create, decode, encode, fail, lists, type Session } from './schema.ts'

export type Notice = { title: string; description: string }
export type MaintenanceSettings = Notice & { enabled: boolean; version: string }
const key = 'maintenance'

function validated({ enabled, title, description }: Omit<MaintenanceSettings, 'version'>) {
  if (typeof enabled !== 'boolean' || typeof title !== 'string' || typeof description !== 'string'
    || title.length > 120 || description.length > 2000 || (enabled && (!title.trim() || !description.trim()))) {
    fail('Bakım durumu, başlık ve açıklamayı kontrol edin.')
  }
  return { enabled, title: title.trim(), description: description.trim() }
}

async function settings({ db }: Session): Promise<MaintenanceSettings> {
  const row = await byKey(db, 'Settings', key)
  if (!row) return { enabled: false, title: '', description: '', version: '' }
  return { ...validated(decode(row.NumData)), version: row.etag }
}

export async function activeMaintenance(session: Session): Promise<Notice | null> {
  if (session.user.is_staff) return null
  const { enabled, title, description } = await settings(session)
  return enabled ? { title, description } : null
}

export async function readMaintenance(session: Session) {
  if (!session.user.is_staff) fail('Yönetici yetkisi gerekli.', 403)
  return settings(session)
}

export async function saveMaintenance(session: Session, input: MaintenanceSettings) {
  if (!session.user.is_staff) fail('Yönetici yetkisi gerekli.', 403)
  const data = validated(input)
  const row = await byKey(session.db, 'Settings', key)
  if ((row?.etag ?? '') !== input.version) fail('Bakım ayarı değişti. Ayarları yeniden yükleyin.', 409)
  const saved = row
    ? await session.db.update(lists.Settings, row, { NumData: encode(data) })
    : await create(session.db, 'Settings', key, data)
  const current = validated(decode(saved.NumData))
  if (current.enabled !== data.enabled || current.title !== data.title || current.description !== data.description)
    fail('Bakım ayarı doğrulanamadı. Ayarları yeniden yükleyin.', 409)
  return { ...current, version: saved.etag }
}
