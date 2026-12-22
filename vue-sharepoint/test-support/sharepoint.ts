import assert from 'node:assert/strict'
import { compileFilter } from '../src/demo/memory.ts'
import { lists, schema } from '../src/domain/schema.ts'
import { SharePointClient } from '../src/sharepoint/client.ts'
import { marker } from '../src/sharepoint/catalog.ts'

const web = 'https://num.invalid/sites/department'
const date = 'Thu, 02 Jan 2025 00:00:10 GMT'
type Item = Record<string, any> & { Id: number; version: number }

// Simulate the HTTP boundary only. The actual client, storage contract, publication
// gate, format engine and document queries all run unchanged.
export function server(login = 'owner', currentAuthor = () => 1) {
  const tables = schema.map(spec => {
    const entity = 'SP.Data.' + spec.title.replaceAll('_', '_x005f_') + 'ListItem'
    const meta = {
      Id: crypto.randomUUID(), Title: spec.title, Description: marker + '; installer=1', BaseTemplate: 100,
      EnableAttachments: !!spec.attachments, HasUniqueRoleAssignments: true, EnableVersioning: false,
      ReadSecurity: spec.ownItems ? 2 : 1, WriteSecurity: spec.ownItems || spec.title === lists.Profiles ? 2 : 1,
      ListItemEntityTypeFullName: entity,
    }
    const columns = [{ name: 'Title', type: 'Text', required: true }, ...spec.fields]
    const fields = columns.map(field => ({
      Title: field.name === 'Title' ? 'Başlık' : field.name,
      InternalName: field.name, EntityPropertyName: field.name,
      Required: !!field.required, TypeAsString: field.type, ReadOnlyField: false,
    }))
    return { meta, fields, entity, unique: spec.fields.filter(f=>f.unique), items: [] as Item[] }
  })
  const seen = { digests: 0, inserts: 0, merges: 0, stale: 0, windows: 0, batches: [] as number[], requests: 0, batchFailure: 0 }
  function read(items: Item[], filter: string | null) {
    if (!filter) return items
    const range = /^Id ge (\d+) and Id le (\d+)\b/.exec(filter)
    if (range) {
      seen.windows++
      return items.filter(compileFilter(filter))
    }
    const condition = /^(\w+) eq (?:'([^']+)'|(\d+))$/.exec(filter)
    assert.ok(condition, 'Unsupported filter')
    return items.filter(row => row[condition[1]] === (condition[2] ?? Number(condition[3])))
  }
  const fetcher: typeof fetch = async (input, init) => {
    seen.requests++
    const request = new Request(input, init)
    const { searchParams, pathname } = new URL(request.url)
    const path = pathname.split('/_api/')[1]
    const reply = (d: unknown, status = 200) => Response.json({ d }, { status, headers: { date } })
    const rows = (results: unknown[]) => reply({ results })
    if (path === 'contextinfo' && request.method === 'POST') {
      seen.digests++
      return reply({ GetContextWebInformation: { FormDigestValue: 'test', FormDigestTimeoutSeconds: 1800 } })
    }
    if (path === '$batch') {
      assert.equal(request.method,'POST')
      assert.equal(request.headers.get('X-RequestDigest'),'test')
      const type = request.headers.get('Content-Type')!
      const boundary = /^multipart\/mixed;\s*boundary=(batch_[\w-]+)$/i.exec(type)?.[1]
      assert.ok(boundary)
      const parts = (await request.text()).split('--'+boundary)
      assert.equal(parts.pop(),'--\r\n')
      assert.equal(parts.shift(),'')
      assert.ok(parts.length > 1 && parts.length <= 20)
      seen.batches.push(parts.length)
      if (seen.batchFailure) return new Response(null,{status:seen.batchFailure})
      const responseBoundary = 'batchresponse_' + crypto.randomUUID()
      const messages = []
      for (const part of parts) {
        const url = /\r\n\r\nGET ([^\s]+) HTTP\/1.1\r\nAccept: application\/json;odata=verbose\r\n\r\n/.exec(part)?.[1]
        assert.ok(url?.startsWith(web+'/_api/web/lists('))
        assert.ok(!/POST|MERGE|DELETE/i.test(part))
        const result = await fetcher(url!,{method:'GET'})
        seen.requests-- // Inner queries do not cross the HTTP boundary.
        messages.push('--'+responseBoundary+'\r\nContent-Type: application/http\r\nContent-Transfer-Encoding: binary\r\n\r\nHTTP/1.1 '+
          result.status+' OK\r\nContent-Type: application/json;odata=verbose\r\n\r\n'+await result.text()+'\r\n')
      }
      return new Response(messages.join('')+'--'+responseBoundary+'--\r\n',{
        headers:{date,'Content-Type':'multipart/mixed; boundary="'+responseBoundary+'"'},
      })
    }
    if (path === 'web') return reply({ EffectiveBasePermissions: { Low: '4294967295', High: '2147483647' } })
    if (path === 'web/currentuser') return reply({ Id: 1, LoginName: login, Title: 'Site sahibi', PrincipalType: 1 })
    if (path === 'web/currentuser/groups') return rows([])
    if (path === 'web/lists' && request.method === 'GET') {
      const filter = searchParams.get('$filter')
      return rows(tables.filter(t => filter === `Title eq '${t.meta.Title}'`).map(t => t.meta))
    }
    if (path.startsWith('web/lists/getbytitle(')) {
      const table = tables.find(t => path === `web/lists/getbytitle('${t.meta.Title}')`)
      return table ? reply(table.meta) : new Response(null, { status: 404 })
    }
    const table = tables.find(t => path.startsWith(`web/lists(guid'${t.meta.Id}')/`))
    assert.ok(table)
    if (path.endsWith('/fields')) return rows(table.fields)
    const match = /\/items(?:\((\d+)\))?$/.exec(path)
    assert.ok(match)
    const item = table.items.find(row => row.Id === Number(match[1]))
    function verbose({ version, ...properties }: Item) {
      const select = searchParams.get('$select')?.split(',')
      const data = select ? Object.fromEntries(select.map(key => [key, properties[key]])) : properties
      return { ...data, __metadata: { type: table!.entity, etag: `"${version}"` } }
    }
    if (request.method === 'GET') {
      if (match[1]) return item ? reply(verbose(item)) : new Response(null, { status: 404 })
      const result = [...read(table.items, searchParams.get('$filter'))]
      if (searchParams.get('$orderby') === 'Id desc') result.reverse()
      return rows(result.slice(0, Number(searchParams.get('$top'))).map(verbose))
    }
    assert.equal(request.method, 'POST')
    assert.equal(request.headers.get('X-RequestDigest'), 'test')
    assert.equal(request.headers.get('Content-Type'), 'application/json;odata=verbose')
    const { __metadata, ...changes } = await request.json()
    assert.equal(__metadata.type, table.entity)
    assert.ok(Object.keys(changes).every(key => table.fields.some(field =>
      field.InternalName + (['Lookup','User'].includes(field.TypeAsString)?'Id':'') === key)))
    if (!match[1]) {
      if (table.items.some(row => table.unique.some(f=>changes[f.name] && row[f.name]===changes[f.name])))
        return new Response(null, { status: 409 })
      const saved = { ...changes, Id: table.items.length + 1, AuthorId: currentAuthor(), version: 1,
        Created: new Date(date).toISOString(), EditorId: currentAuthor() }
      table.items.push(saved)
      seen.inserts++
      return reply(verbose(saved), 201)
    }
    assert.ok(item)
    assert.equal(request.headers.get('X-HTTP-Method'), 'MERGE')
    if (request.headers.get('IF-MATCH') !== `"${item.version}"`) {
      seen.stale++
      return new Response(null, { status: 412 })
    }
    Object.assign(item, changes, { EditorId: currentAuthor() })
    item.version++
    seen.merges++
    return new Response(null, { status: 204, headers: { date } })
  }
  return { db: new SharePointClient(web, fetcher), fetcher, seen, web }
}
