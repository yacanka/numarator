import { analysis } from '../domain/analytics.ts'
import { asApiError } from '../domain/errors.ts'
import { session } from '../runtime.ts'
import type { AnalysisFilters, AnalysisReport } from '../types/analytics.ts'

export async function getAnalysis(filters: AnalysisFilters, signal?: AbortSignal): Promise<AnalysisReport> {
  try {
    return await analysis(await session(), filters, signal)
  } catch (error) {
    throw asApiError(error)
  }
}
