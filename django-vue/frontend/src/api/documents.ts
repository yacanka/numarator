// src/api/documents.ts
import { apiClient } from './client'
import type {
  GeneratedDocument,
  ApiResponse,
  PaginatedResponse,
  DocumentStats,
  DocumentStatus,
} from '@/types'

export interface DocumentNote {
  note: string
  note_revision: number
  note_updated_by_username: string | null
  note_updated_at: string | null
}

export interface DocumentDetail extends GeneratedDocument, DocumentNote {
  category_name: string | null
  format_description: string
  format_total: number
}

export interface DocumentFilters {
  generated_by?: number
  format_id?: string
  segment_filters?: string
  category?: number
  status?: string
  search?: string
  date_from?: string
  date_to?: string
  page?: number
  page_size?: number
}

export const documentsApi = {
  getCreators: (signal?: AbortSignal) =>
    apiClient.get<ApiResponse<{ id: number; username: string }[]>>('/documents/creators/', { signal }),

  getRecent: (scope: 'mine' | 'all', signal?: AbortSignal) =>
    apiClient.get<ApiResponse<GeneratedDocument[]>>('/documents/recent/', { params: { scope }, signal }),

  getStatuses: () => apiClient.get<ApiResponse<DocumentStatus[]>>('/document-statuses/'),

  createStatus: (input: Pick<DocumentStatus, 'name' | 'color' | 'order'>) =>
    apiClient.post<ApiResponse<DocumentStatus>>('/document-statuses/', input),

  editStatus: (code: string, input: Pick<DocumentStatus, 'name' | 'color' | 'order' | 'revision'>) =>
    apiClient.put<ApiResponse<DocumentStatus>>(`/document-statuses/${encodeURIComponent(code)}/`, input),

  deleteStatus: (code: string, deletion: {
    revision: DocumentStatus['revision']
    expected_document_count: number
    replacement?: string
    reason?: string
  }) => apiClient.delete(`/document-statuses/${encodeURIComponent(code)}/`, { data: deletion }),

  getDocuments: (filters?: DocumentFilters) =>
    apiClient.get<PaginatedResponse<GeneratedDocument>>('/documents/', {
      params: filters,
    }),

  getDocument: (id: string, signal?: AbortSignal) =>
    apiClient.get<ApiResponse<DocumentDetail>>(`/documents/${id}/`, { signal }),

  updateName: (id: string, name: string, expectedRevision: number) =>
    apiClient.patch<ApiResponse<{ document_name: string; name_revision: number }>>(`/documents/${id}/name/`, {
      document_name: name, expected_revision: expectedRevision,
    }),

  revise: (id: string) =>
    apiClient.post<ApiResponse<GeneratedDocument>>(`/documents/${id}/revise/`, {}),

  getRevisions: (id: string, signal?: AbortSignal) =>
    apiClient.get<ApiResponse<GeneratedDocument[]>>(`/documents/${id}/revisions/`, { signal }),

  updateNote: (id: string, note: string, expectedRevision: number) =>
    apiClient.patch<ApiResponse<DocumentNote>>(`/documents/${id}/note/`, {
      note,
      expected_revision: expectedRevision,
    }),

  exportDocuments: (filters: Omit<DocumentFilters, 'page' | 'page_size'>, signal: AbortSignal) =>
    apiClient.get<Blob>('/documents/export/', {
      params: filters,
      responseType: 'blob',
      timeout: 120000,
      signal,
    }),

  cancelDocument: (id: string, reason?: string) =>
    apiClient.post(`/documents/${id}/cancel/`, { reason }),

  markUsed: (id: string) =>
    apiClient.post(`/documents/${id}/mark-used/`),

  updateStatus: (id: string, status: GeneratedDocument['status'], reason = '', expectedStatus?: GeneratedDocument['status']) =>
    apiClient.patch<ApiResponse<GeneratedDocument>>(`/documents/${id}/status/`, {
      status,
      reason,
      expected_status: expectedStatus,
    }),

  bulkStatus: (rows: GeneratedDocument[], status: GeneratedDocument['status'], reason = '') =>
    apiClient.patch<ApiResponse<GeneratedDocument[]>>('/documents/bulk-status/', {
      documents: rows.map(row => ({ id: row.id, expected_status: row.status })),
      status,
      reason,
    }),

  validateNumber: (number: string) =>
    apiClient.get<ApiResponse<any>>('/documents/validate/', { params: { number } }),

  getStats: () =>
    apiClient.get<ApiResponse<DocumentStats>>('/documents/stats/'),
}
