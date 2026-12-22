import * as feedback from '../domain/feedback.ts'
import { asApiError } from '../domain/errors.ts'
import type { Session } from '../domain/schema.ts'
import { session } from '../runtime.ts'
import type { FeedbackItem, FeedbackKind, PendingReply, ReplyCode } from '../types/feedback.ts'

async function request<T>(operation: (s: Session) => Promise<T>) {
  try {
    return await operation(await session())
  } catch (error) {
    throw asApiError(error)
  }
}

export const feedbackApi = {
  list: (page: number) => request(s => feedback.list(s, page)),
  create: (kind: FeedbackKind, message: string) => request(s => feedback.create(s, kind, message)),
  markRead: (item: FeedbackItem) => request(s => feedback.markRead(s, item)),
  reply: (item: FeedbackItem, code: ReplyCode) => request(s => feedback.reply(s, item, code)),
  remove: (item: FeedbackItem) => request(s => feedback.remove(s, item)),
  unreadCount: () => request(feedback.unreadCount),
  pending: () => request(feedback.pending),
  acknowledge: (reply: PendingReply) => request(s => feedback.acknowledge(s, reply)),
}
