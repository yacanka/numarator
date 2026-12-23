// The first row keeps the original unique key, so import and generation still
// reserve the entire number. Only later revisions have a suffix.
export function revisionKey(digest:string, revision:number) {
  return revision===1 ? digest : digest+':'+revision
}

export function validRevision(value:unknown):value is number {
  return typeof value==='number' && Number.isInteger(value) && value>=1 && value<=2**31-1
}

export function validName(value:unknown):value is string {
  return typeof value==='string' && !/[\0\r\n]/.test(value) && [...value.trim()].length<=200
}

export const initialFields = {document_name:'',name_revision:0,revision_number:1,is_latest:true}
