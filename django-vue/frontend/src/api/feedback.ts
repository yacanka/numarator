import { apiClient } from './client'
import type { FeedbackItem, FeedbackKind, FeedbackPage, PendingReply, ReplyCode } from '@/types/feedback'

const base = '/feedback/'

async function update(item: FeedbackItem, action: string, code?: ReplyCode) {
  await apiClient.post(base + encodeURIComponent(item.id) + '/' + action + '/', { revision: item.revision, code })
}

export const feedbackApi = {
  async list(page: number) {
    return (await apiClient.get<FeedbackPage>(base, { params: { page } })).data
  },
  async create(kind: FeedbackKind, message: string) {
    await apiClient.post(base, { kind, message })
  },
  markRead: (item: FeedbackItem) => update(item, 'read'),
  reply: (item: FeedbackItem, code: ReplyCode) => update(item, 'reply', code),
  remove: (item: FeedbackItem) => update(item, 'remove'),
  async unreadCount() {
    return (await apiClient.get<{ count: number }>(base + 'unread-count/')).data.count
  },
  async pending() {
    return (await apiClient.get<PendingReply[]>(base + 'pending/')).data
  },
  async acknowledge({ id, feedback_id }: PendingReply) {
    await apiClient.post(base + 'acknowledge/', { id, feedback_id })
  },
}
