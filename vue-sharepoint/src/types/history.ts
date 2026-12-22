export interface HistoricalRow { number: string; date: string }
export interface HistoricalInput { format_id: string; rows: HistoricalRow[] }
export interface HistoricalResult {
  errors: { row: number; message: string }[]
  created: number
}
