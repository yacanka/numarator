// Shared by provisioning, runtime list access and the integration client.
export const prefix = 'NUM_'
export const roleName = prefix + 'AddEdit'
export const submitRole = prefix + 'Submit'
export const groups = {
  reader: prefix + 'Readers', writer: prefix + 'Operators', designer: prefix + 'Designers',
  uploader: prefix + 'Uploaders', downloader: prefix + 'Downloaders', admin: prefix + 'Admins',
}
export const names = [
  'Categories','Formats','FormatVersions','Sequences','Documents','Operations',
  'Attachments','Roles','Users','Integrations','AuditLogs','Settings','Profiles',
  'DocumentStatuses','SavedLists','Favorites','Announcements','AnnouncementReads','SegmentFavorites',
  'Feedback','FeedbackReads',
] as const
export type Table = typeof names[number]
export const lists = Object.fromEntries(names.map(t => [t, prefix + t])) as Record<Table,string>
