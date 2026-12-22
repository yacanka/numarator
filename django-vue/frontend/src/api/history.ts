import { apiClient } from './client'
import type { HistoricalInput, HistoricalResult } from '@/types/history'

const base = '/documents/historical/'

export const historyApi = {
  async preview(input: HistoricalInput) {
    return (await apiClient.post<HistoricalResult>(base + 'preview/', input)).data
  },
  async save(input: HistoricalInput, requestId: string) {
    return (await apiClient.post<HistoricalResult>(base, { ...input, request_id: requestId })).data
  },
}
