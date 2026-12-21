import { apiClient } from './client'
import type { Notice } from '@/stores/maintenance'

export type MaintenanceSettings = Notice & { enabled: boolean; version: string }
const endpoint = '/settings/maintenance/'

export async function fetchNotice() {
  const { data } = await apiClient.get<({ enabled: true } & Notice) | { enabled: false }>('/maintenance/')
  return data.enabled ? data : null
}

export async function loadSettings() {
  return (await apiClient.get<MaintenanceSettings>(endpoint)).data
}

export async function saveSettings(input: MaintenanceSettings) {
  return (await apiClient.put<MaintenanceSettings>(endpoint, input)).data
}
