import type { GeneratedDocument } from '@/types'

// Filtering or pagination can hide every other revision of the same number.
export function hasRevisions(doc: GeneratedDocument) {
  return doc.is_latest === false || (doc.revision_number ?? 1) > 1
}

export function documentLabel(doc: GeneratedDocument) {
  return hasRevisions(doc) ? `${doc.document_number} Rev. ${doc.revision_number ?? 1}` : doc.document_number
}
