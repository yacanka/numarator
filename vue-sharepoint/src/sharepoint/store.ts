/** Internal SharePoint field names. Each row carries its own concurrency token. */
export type Row = { Id: number; etag: string; Title: string; [key: string]: any }

/** top limits the complete result, not the size of individual REST pages.
 *  Assemble filter expressions in application code and quote values with odataString.
 */
export type Query = {
  filter?: string
  orderBy?: string
  top?: number
  select?: string[]
  signal?: AbortSignal
}

export const readBatchSize = 20

export interface Store {
  /** Independent indexed reads. Missing keys are absent, failed reads reject the whole group. */
  lookupMany?(list: string, field: 'NumKey' | 'NumNumber' | 'Id', keys: string[]): Promise<Map<string, Row>>
  get(list: string, id: number): Promise<Row>
  rows(list: string, query?: Query): Promise<Row[]>
  create(list: string, fields: Record<string, unknown>): Promise<Row>
  /** Writes only if row.etag still matches. The refreshed row may include later edits. */
  update(list: string, row: Row, changes: Record<string, unknown>): Promise<Row>
  attach(list: string, id: number, name: string, data: Blob, signal?: AbortSignal,
    progress?: (pct: number) => void): Promise<void>
  download(list: string, id: number, name: string): Promise<Blob>
  now(): Date
}

export class SpError extends Error {
  readonly status: number
  /** A write might have reached the server. Reconcile it before retrying. */
  readonly uncertain: boolean

  constructor(message: string, status = 0, uncertain = false) {
    super(message)
    this.name = 'SpError'
    this.status = status
    this.uncertain = uncertain
  }
}

export function odataString(value: string): string {
  return "'" + value.replace(/'/g, "''") + "'"
}
