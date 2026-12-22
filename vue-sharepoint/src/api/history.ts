import { asApiError } from '../domain/errors.ts'
import { preview, save } from '../domain/history.ts'
import type { Session } from '../domain/schema.ts'
import { usePublicationWaitStore } from '../stores/publicationWait.ts'
import { session } from '../runtime.ts'
import type { HistoricalInput, HistoricalResult } from '../types/history.ts'

async function request(operation: (s: Session) => Promise<HistoricalResult>) {
  try {
    return await operation({ ...await session(), onPublicationWait: () => usePublicationWaitStore().begin() })
  } catch (error) {
    throw asApiError(error)
  }
}

export const historyApi = {
  preview: (input: HistoricalInput) => request(s => preview(s, input)),
  save: (input: HistoricalInput, requestId: string) => request(s => save(s, input, requestId)),
}
