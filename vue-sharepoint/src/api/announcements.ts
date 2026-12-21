import * as notices from '../domain/announcements.ts'
import { asApiError } from '../domain/errors.ts'
import type { Session } from '../domain/schema.ts'
import { session } from '../runtime.ts'
import type { Announcement, AnnouncementInput, AnnouncementSlide, Receipt } from '../types/announcements.ts'

async function request<T>(operation: (s: Session) => Promise<T>) {
  try {
    return await operation(await session())
  } catch (error) {
    throw asApiError(error)
  }
}

export function listAnnouncements(): Promise<Announcement[]> {
  return request(notices.listAnnouncements)
}

export function createAnnouncement(input: AnnouncementInput): Promise<Announcement> {
  return request(s => notices.createAnnouncement(s, input))
}

export function updateAnnouncement(id: string, input: AnnouncementInput & { revision: string }): Promise<Announcement> {
  return request(s => notices.updateAnnouncement(s, id, input))
}

export function pendingAnnouncements(): Promise<AnnouncementSlide[]> {
  return request(notices.pendingAnnouncements)
}

export function acknowledgeAnnouncements(receipts: Receipt[]): Promise<void> {
  return request(s => notices.acknowledgeAnnouncements(s, receipts))
}
