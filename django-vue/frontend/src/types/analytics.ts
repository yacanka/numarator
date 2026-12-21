export interface AnalysisFilters {
  date_from?: string
  date_to?: string
  category?: string | number
  format_id?: string
  generated_by?: number
  source?: 'manual' | 'integration'
}

export interface AnalysisReport {
  total: number
  manual: number
  integration: number
  first_day: string | null
  days: { date: string; count: number }[]
  hours: { weekday: number; hour: number; count: number }[]
  statuses: { code: string; name: string; color: string; count: number }[]
  formats: { id: string; name: string; code: string; count: number }[]
  users: { id: number; username: string; count: number; last_at: string }[]
}
