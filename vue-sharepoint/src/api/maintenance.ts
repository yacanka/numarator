import { activeMaintenance, readMaintenance, saveMaintenance, type MaintenanceSettings } from '../domain/maintenance.ts'
import { database, session } from '../runtime.ts'
import { useAuthStore } from '../stores/auth.ts'

export type { MaintenanceSettings } from '../domain/maintenance.ts'

export async function fetchNotice() {
  const { user } = useAuthStore()
  return user ? activeMaintenance({ user, db: database() }) : null
}

export async function loadSettings() {
  return readMaintenance(await session())
}

export async function saveSettings(input: MaintenanceSettings) {
  return saveMaintenance(await session(), input)
}
