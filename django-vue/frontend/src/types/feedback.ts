export const feedbackKinds = {
  request: 'İstek', complaint: 'Şikâyet', bug: 'Hata', suggestion: 'Öneri',
}
export const replyMessages = {
  thanks: 'Geri bildiriminiz için teşekkürler.',
  seen: 'Yönetici mesajınızı gördü.',
  review: 'Geri bildiriminiz değerlendirmeye alındı.',
  resolved: 'Bildirdiğiniz sorun giderildi.',
  declined: 'Geri bildiriminiz değerlendirildi ancak uygun bulunmadı.',
}
export type FeedbackKind = keyof typeof feedbackKinds
export type ReplyCode = keyof typeof replyMessages
export interface FeedbackReply {
  id: string
  code: ReplyCode
  created_at: string
}
export interface FeedbackItem {
  id: string
  revision: string
  kind: FeedbackKind
  message: string
  created_at: string
  username: string
  read: boolean
  replies: FeedbackReply[]
}
export interface FeedbackPage { count: number; results: FeedbackItem[] }
export interface PendingReply extends FeedbackReply { feedback_id: string }
