export interface AnnouncementInput {
  title: string
  description: string
  kind: 'info' | 'success' | 'warning' | 'error'
  audience: 'all' | 'roles' | 'users'
  roles: string[]
  users: number[]
  frequency: 'once' | 'daily' | 'always'
  starts_at: string | null
  ends_at: string | null
  active: boolean
}
export interface Announcement extends AnnouncementInput {
  id: string
  revision: string
}
export type AnnouncementSlide = Pick<Announcement, 'id' | 'revision' | 'title' | 'description' | 'kind'>
export type Receipt = Pick<Announcement, 'id' | 'revision'>
