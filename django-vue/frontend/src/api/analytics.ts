import { apiClient } from './client'
import type { AnalysisFilters, AnalysisReport } from '@/types/analytics'

export async function getAnalysis(filters: AnalysisFilters, signal?: AbortSignal) {
  return (await apiClient.get<AnalysisReport>('/analytics/', { params: filters, signal })).data
}
