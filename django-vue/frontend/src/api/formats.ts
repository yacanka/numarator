// src/api/formats.ts
import { apiClient } from './client'
import type {
  DocumentFormat,
  FormatCategory,
  SegmentTypeInfo,
  ApiResponse,
  PaginatedResponse,
  DashboardStats,
} from '@/types'

export interface FormatFilters {
  production?: 1
  status?: string
  category?: FormatCategory['id']
  search?: string
  page?: number
  page_size?: number
}

export interface GenerateParams {
  expected_revision?: string
  context_data?: Record<string, any>
  metadata?: Record<string, any>
  count?: number
}

export const formatsApi = {
  reorder: (expected_ids: string[], ids: string[]) =>
    apiClient.post<void>('/formats/reorder/', { expected_ids, ids }),

  setFavorite: (id: string, favorite: boolean) =>
    apiClient.post<ApiResponse<{ is_favorite: boolean }>>(`/formats/${id}/favorite/`, { favorite }),

  // Categories
  getCategories: () =>
    apiClient.get<ApiResponse<FormatCategory[]>>('/categories/'),

  createCategory: (data: Partial<FormatCategory>) =>
    apiClient.post<ApiResponse<FormatCategory>>('/categories/', data),

  updateCategory: (id: FormatCategory['id'], data: Partial<FormatCategory>) =>
    apiClient.put<ApiResponse<FormatCategory>>(`/categories/${id}/`, data),

  deleteCategory: (id: FormatCategory['id'], revision?: FormatCategory['revision'], transfer?: {
    replacement?: FormatCategory['id'] | null
    expected_format_count?: number
    expected_document_count?: number
  }) => apiClient.delete(`/categories/${id}/`, { data: { revision, ...transfer } }),

  // Formats
  getFormats: (filters?: FormatFilters) =>
    apiClient.get<PaginatedResponse<DocumentFormat>>('/formats/', {
      params: filters,
    }),

  getFormat: (id: string) =>
    apiClient.get<ApiResponse<DocumentFormat> | DocumentFormat>(
      `/formats/${id}/`
    ),

  createFormat: (data: Partial<DocumentFormat>) =>
    apiClient.post<ApiResponse<DocumentFormat>>('/formats/', data),

  updateFormat: (id: string, data: Partial<DocumentFormat>) =>
    apiClient.put<ApiResponse<DocumentFormat>>(`/formats/${id}/`, data),

  patchFormat: (id: string, data: Partial<DocumentFormat>) =>
    apiClient.patch<ApiResponse<DocumentFormat>>(`/formats/${id}/`, data),

  deleteFormat: (id: string) =>
    apiClient.delete(`/formats/${id}/`),

  // Actions
  generateNumber: (id: string, params: GenerateParams) =>
    apiClient.post<ApiResponse<any>>(`/formats/${id}/generate/`, params),

  previewFormat: (id: string, contextData?: Record<string, string>) =>
    apiClient.get<ApiResponse<{ preview: string }>>(`/formats/${id}/preview/`, {
      params: contextData,
    }),

  activateFormat: (id: string) =>
    apiClient.post(`/formats/${id}/activate/`),

  deactivateFormat: (id: string) =>
    apiClient.post(`/formats/${id}/deactivate/`),

  duplicateFormat: (id: string) =>
    apiClient.post<ApiResponse<DocumentFormat>>(`/formats/${id}/duplicate/`),

  getVersions: (id: string) =>
    apiClient.get<ApiResponse<any[]>>(`/formats/${id}/versions/`),

  getSegmentTypes: () =>
    apiClient.get<ApiResponse<SegmentTypeInfo[]>>('/formats/segment-types/'),

  getStats: () =>
    apiClient.get<ApiResponse<DashboardStats>>('/formats/stats/'),
}

export type FormatOption = Pick<DocumentFormat, 'id' | 'code' | 'name' | 'status'>
type CollectionFilters = Omit<FormatFilters, 'page' | 'page_size'>

/** Explicit full export for callers that require the whole catalog. */
export function fetchAllFormats(filters: CollectionFilters & { compact: 1 }): Promise<FormatOption[]>
export function fetchAllFormats(filters?: CollectionFilters): Promise<DocumentFormat[]>
export async function fetchAllFormats(filters: CollectionFilters & { compact?: 1 } = {}): Promise<FormatOption[]> {
  const formats: FormatOption[] = []
  let page = 1
  let totalPages = 1
  do {
    const response = await formatsApi.getFormats({ ...filters, page, page_size: 100 })
    formats.push(...response.data.data)
    totalPages = response.data.pagination.total_pages
    page += 1
  } while (page <= totalPages)
  return formats
}
