import { creatorName } from './creator.ts'
import type { DocumentStatus, GeneratedDocument } from '../types/index.ts'

export { validateAttachment } from './attachments.ts'

/** Keep long sequence numbers as decimal strings through the entire export. */
export type ExportRow = Pick<GeneratedDocument,
  'document_number' | 'document_name' | 'revision_number' | 'format_code' | 'format_name' | 'status' | 'generated_at' |
  'used_at' | 'cancelled_at' | 'external_reference' | 'is_historical' | 'imported_at' | 'imported_by_username'
> & {
  category_name: string | null
  generated_by_username: string | null
  sequence_value: number | string | null
}

export type ReportStatus = Pick<DocumentStatus, 'code' | 'name' | 'color'>
export type WorkbookMessage =
  | { type: 'start'; filters: Record<string, unknown>; now: Date; statuses?: ReportStatus[] }
  | { type: 'append'; rows: ExportRow[] }
  | { type: 'finish' }

// Copy only these scalar fields. Vue proxies cannot be cloned across workers and
// a full document may include large context and metadata objects.
function project(row: ExportRow): ExportRow {
  return {
    document_number: row.document_number,
    document_name: row.document_name,
    revision_number: row.revision_number,
    category_name: row.category_name,
    format_code: row.format_code,
    format_name: row.format_name,
    status: row.status,
    sequence_value: row.sequence_value,
    generated_by_username: creatorName(row.generated_by_username),
    generated_at: row.generated_at,
    is_historical: row.is_historical,
    imported_by_username: creatorName(row.imported_by_username ?? null),
    imported_at: row.imported_at,
    used_at: row.used_at,
    cancelled_at: row.cancelled_at,
    external_reference: row.external_reference,
  }
}

/**
 * Consume every matching row in the caller's sort order. Filters label the
 * report only. Pass the same signal to SharePoint while fetching each page.
 */
export async function exportWorkbook(
  rows: Iterable<ExportRow> | AsyncIterable<ExportRow>,
  filters: Record<string, unknown>,
  signal: AbortSignal,
  now: Date,
  statuses?: ReportStatus[],
): Promise<Blob> {
  signal.throwIfAborted()
  const worker = new Worker(new URL('./export.worker.ts', import.meta.url), { type: 'module' })
  let rejectBatch: ((error: unknown) => void) | undefined
  let rejectJob: (error: unknown) => void
  const failure = new Promise<never>((_, reject) => {
    rejectJob = error => {
      // Release a suspended iterator as well as the caller waiting for a page.
      rejectBatch?.(error)
      reject(error)
    }
    worker.onerror = worker.onmessageerror = () => rejectJob(new Error('Excel raporu oluşturulamadı.'))
  })
  const abort = () => rejectJob(signal.reason)
  signal.addEventListener('abort', abort)

  // Acknowledge each batch before reading more. An eager producer would
  // otherwise queue the complete result set in the worker's message queue.
  function send(message: WorkbookMessage) {
    return new Promise<Blob | null>((resolve, reject) => {
      rejectBatch = reject
      worker.onmessage = event => {
        rejectBatch = undefined
        resolve(event.data)
      }
      worker.postMessage(message)
    })
  }

  async function write() {
    await send({ type: 'start', filters: { ...filters }, now, statuses })
    let batch: ExportRow[] = []
    for await (const row of rows) {
      signal.throwIfAborted()
      batch.push(project(row))
      if (batch.length === 256) {
        await send({ type: 'append', rows: batch })
        batch = []
      }
    }
    signal.throwIfAborted()
    if (batch.length) await send({ type: 'append', rows: batch })
    const file = await send({ type: 'finish' })
    if (!file) throw new Error('Excel raporu oluşturulamadı.')
    return file
  }

  try {
    return await Promise.race([write(), failure])
  } finally {
    signal.removeEventListener('abort', abort)
    worker.terminate()
  }
}
