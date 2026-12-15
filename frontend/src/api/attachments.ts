import { apiClient } from './client'
import type { ApiResponse, PaginatedResponse } from '@/types'

export interface Attachment {
  id: string
  original_name: string
  size: number
  uploaded_by_username: string | null
  uploaded_at: string
}

export const attachmentsApi = {
  list: (id: string, page: number, signal: AbortSignal) =>
    apiClient.get<PaginatedResponse<Attachment>>(`/documents/${id}/attachments/`, { params: { page }, signal }),

  upload(id: string, file: File, signal: AbortSignal, progress: (percentage: number) => void) {
    const data = new FormData()
    data.append('file', file)
    return apiClient.post<ApiResponse<Attachment>>(`/documents/${id}/attachments/`, data, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 180000,
      signal,
      onUploadProgress: event => {
        if (event.total) progress(Math.round(event.loaded / event.total * 100))
      },
    })
  },

  download: (id: string, file: Attachment, signal: AbortSignal) =>
    apiClient.get<Blob>(`/documents/${id}/attachments/${file.id}/download/`, {
      signal, responseType: 'blob', timeout: 180000,
    }),
}
