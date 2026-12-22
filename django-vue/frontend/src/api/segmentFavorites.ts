import { apiClient } from './client'
import type { ApiResponse } from '@/types'

export const segmentFavoritesApi = {
  list: () => apiClient.get<ApiResponse<string[]>>('/segment-favorites/'),
  set: (type: string, favorite: boolean) =>
    apiClient.post<ApiResponse<string[]>>('/segment-favorites/', { type, favorite }),
}
