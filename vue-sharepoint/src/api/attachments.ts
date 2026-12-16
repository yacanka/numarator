import { downloadAttachment, listAttachments, uploadAttachment, type Attachment } from '../domain/attachments.ts'
import { asApiError } from '../domain/errors.ts'
import { session } from '../runtime.ts'

export type { Attachment }

export const attachmentsApi = {
  async list(id: string, page: number, signal: AbortSignal) {
    try {
      return { data: await listAttachments(await session(), id, page, signal) }
    } catch (error) {
      throw asApiError(error)
    }
  },

  async upload(id: string, file: File, signal: AbortSignal, progress: (percentage: number) => void) {
    try {
      const data = await uploadAttachment(await session(), id, file, signal, progress)
      return { data: { success: true, data } }
    } catch (error) {
      throw asApiError(error)
    }
  },

  async download(id: string, file: Attachment, signal: AbortSignal) {
    try {
      return { data: await downloadAttachment(await session(), id, file.id, signal) }
    } catch (error) {
      throw asApiError(error)
    }
  },
}
