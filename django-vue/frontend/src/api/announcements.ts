import { apiClient } from './client'
import type { Announcement, AnnouncementInput, AnnouncementSlide, Receipt } from '@/types/announcements'

const endpoint = '/announcements/'

export async function listAnnouncements() {
  return (await apiClient.get<Announcement[]>(endpoint)).data
}

export async function createAnnouncement(input: AnnouncementInput) {
  return (await apiClient.post<Announcement>(endpoint, input)).data
}

export async function updateAnnouncement(id: string, input: AnnouncementInput & { revision: string }) {
  return (await apiClient.put<Announcement>(endpoint + encodeURIComponent(id) + '/', input)).data
}

export async function pendingAnnouncements() {
  return (await apiClient.get<AnnouncementSlide[]>(endpoint + 'pending/')).data
}

export async function acknowledgeAnnouncements(receipts: Receipt[]) {
  await apiClient.post(endpoint + 'acknowledge/', { receipts })
}
