import { SpError } from '../sharepoint/store.ts'

export function asApiError(error:unknown) {
  const cause = error instanceof Error ? error : new Error('İşlem tamamlanamadı.')
  const code = cause instanceof SpError ? cause.status : 400
  return Object.assign(cause,{response:{status:code===412 ? 409 : code,data:{error:{message:cause.message}}}})
}
