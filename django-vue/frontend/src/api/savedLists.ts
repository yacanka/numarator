import { apiClient } from './client'
import type { ApiResponse, SavedList } from '@/types'

export const savedListsApi = {
  list: () => apiClient.get<ApiResponse<SavedList[]>>('/saved-lists/'),
  create: (input: Pick<SavedList, 'name' | 'options'>) =>
    apiClient.post<ApiResponse<SavedList>>('/saved-lists/', input),
  update: (id: string, input: Omit<SavedList, 'id'>) =>
    apiClient.put<ApiResponse<SavedList>>(`/saved-lists/${encodeURIComponent(id)}/`, input),
  remove: (id: string, revision: SavedList['revision']) =>
    apiClient.delete(`/saved-lists/${encodeURIComponent(id)}/`, { data: { revision } }),
}
