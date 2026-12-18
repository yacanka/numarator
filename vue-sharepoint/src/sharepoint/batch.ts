import { SpError } from './store.ts'
import type { Entity } from './rest.ts'

function invalid(): never {
  throw new SpError('Toplu okuma yanıtı eksik veya geçersiz.')
}

// SharePoint returns one application/http response per GET, even when the
// envelope itself is HTTP 200. Fail the entire read if any part is incomplete.
function readPart(part: string): Entity | undefined {
  const separator = part.indexOf('\n\n')
  if (separator < 0 || !/^content-type:\s*application\/http\s*$/im.test(part.slice(0, separator))) invalid()
  const http = part.slice(separator + 2)
  const status = /^HTTP\/1\.[01] (\d{3})(?: [^\n]*)?\n/i.exec(http)
  if (!status) invalid()
  if (status[1] !== '200') throw new SpError('Toplu okuma başarısız. HTTP ' + status[1], Number(status[1]))
  const end = http.indexOf('\n\n')
  if (end < 0 || !/^content-type:\s*application\/json\b/im.test(http.slice(0, end))) invalid()
  let data
  try {
    data = JSON.parse(http.slice(end + 2)).d
  } catch {
    invalid()
  }
  if (!Array.isArray(data?.results) || data.__next || data.results.length > 1) invalid()
  const row = data.results[0]
  if (row !== undefined && (!row || typeof row !== 'object' || Array.isArray(row))) invalid()
  return row
}

export function parseBatch(type: string, body: string, expected: number) {
  if (!/^multipart\/mixed\s*;/i.test(type)) invalid()
  const token = /;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(type)
  const boundary = token?.[1] ?? token?.[2]
  if (!boundary || !/^[\w.-]{1,70}$/.test(boundary)) invalid()
  const parts = ('\n' + body.replaceAll('\r\n','\n')).split('\n--' + boundary)
  if (parts.shift()?.trim() || parts.pop()?.trim() !== '--' || parts.length !== expected) invalid()
  return parts.map(readPart)
}
