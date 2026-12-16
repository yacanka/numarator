import { fetchAllFormats } from './formats'

export function fetchActiveFormats() {
  return fetchAllFormats({status:'active',compact:1})
}
