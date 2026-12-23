import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SharePointClient } from './client.ts'
import { everyone } from './principals.ts'
import { marker } from './catalog.ts'
import { SpError, odataString } from './store.ts'

const web = 'https://team.invalid/sites/num'
const list = 'NUM_Documents'
const guid = '12345678-1234-1234-1234-123456789abc'
const info = {
  Title: list, Id: guid, Description: marker, BaseTemplate: 100,
  ListItemEntityTypeFullName: 'SP.Data.NUM_x005f_DocumentsListItem',
  HasUniqueRoleAssignments: true, EnableAttachments: true,
}
const fields = { results: [
  { InternalName: 'Title', Required: true },
  { InternalName: '_Ad', EntityPropertyName: 'OData__Ad' },
  { InternalName: 'NumData', TypeAsString: 'Note' },
  { InternalName: 'Created', ReadOnlyField: true },
  { InternalName: '_Format', EntityPropertyName: 'OData__Format', TypeAsString: 'Lookup', AllowMultipleValues: false },
  { InternalName: 'GeneratedBy', TypeAsString: 'User', AllowMultipleValues: false, SelectionMode: 0 },
  { InternalName: 'RequiredOwner', TypeAsString: 'User', Required: true },
  { InternalName: 'Author', TypeAsString: 'User' },
  { InternalName: 'ReadOnlyLink', TypeAsString: 'Lookup', ReadOnlyField: true },
  { InternalName: 'Members', TypeAsString: 'UserMulti', AllowMultipleValues: true },
  { InternalName: 'Links', TypeAsString: 'Lookup', AllowMultipleValues: true },
] }
const row = { Id: 5, Title: 'Yeni', __metadata: { etag: '"4"' }, OData__Ad: 'İş' }
const response = (d: unknown, headers?: HeadersInit) => Response.json({ d }, { headers })

function fixture(...replies: (Response | Error)[]) {
  const calls: Request[] = []
  const client = new SharePointClient(web, async (url, options) => {
    const request = new Request(url, options)
    calls.push(request)
    if (request.url.endsWith('/contextinfo'))
      return response({ GetContextWebInformation: { FormDigestValue: 'test', FormDigestTimeoutSeconds: 1800 } })
    if (request.url.includes('/getbytitle(')) return response(info)
    if (request.url.includes('/fields?')) return response(fields)
    const next = replies.shift()
    if (next instanceof Error) throw next
    if (!next) throw new Error('Beklenmeyen istek')
    return next
  })
  return { client, calls }
}

test('People Picker searches the site directory without ensuring users and preserves distinct Windows domains', async () => {
  const person = { EntityType: 'User', IsResolved: true, Key: 'i:0#.w|TEAM\\sample',
    DisplayText: 'Örnek Hesap', EntityData: { Email: 'sample@example.invalid' } }
  const { client, calls } = fixture(response({ ClientPeoplePickerSearchUser: JSON.stringify([
    person, { ...person, Key: 'team\\SAMPLE' }, { ...person, Key: 'OTHER\\sample', EntityData: {} },
    { ...person, EntityType: 'SecGroup', Key: 'TEAM\\group' }, { ...person, IsResolved: false, Key: 'TEAM\\unknown' },
    { ...person, Key: 'i:0#.w|sample' }, { ...person, Key: 'TEAM\\bad\nlogin' }, null,
  ]) }))
  assert.deepEqual(await client.searchPeople('  Örn  '), [
    { login: 'TEAM\\sample', name: 'Örnek Hesap', email: 'sample@example.invalid' },
    { login: 'OTHER\\sample', name: 'Örnek Hesap', email: '' },
  ])
  assert.equal(calls.length, 2)
  const request = calls[1]
  assert.equal(request.url, web + '/_api/SP.UI.ApplicationPages.ClientPeoplePickerWebServiceInterface.ClientPeoplePickerSearchUser')
  assert.equal(request.method, 'POST')
  assert.equal(request.headers.get('X-RequestDigest'), 'test')
  const { queryParams } = await request.json()
  assert.equal(queryParams.__metadata.type, 'SP.UI.ApplicationPages.ClientPeoplePickerQueryParameters')
  assert.equal(queryParams.QueryString, 'Örn')
  assert.equal(queryParams.PrincipalType, 1)
  assert.equal(queryParams.PrincipalSource, 15)
  assert.equal(queryParams.MaximumEntitySuggestions, 10)
})

test('People Picker distinguishes an empty directory result from invalid responses and read failures', async () => {
  const { client, calls } = fixture(response({ ClientPeoplePickerSearchUser: '[]' }),
    response({ ClientPeoplePickerSearchUser: '{broken' }), response({}), new Response(null, { status: 503 }))
  assert.deepEqual(await client.searchPeople('  ab '), [])
  assert.equal(calls.length, 0)
  assert.deepEqual(await client.searchPeople('abc'), [])
  await assert.rejects(client.searchPeople('abc'), SpError)
  await assert.rejects(client.searchPeople('abc'), SpError)
  await assert.rejects(client.searchPeople('abc'), { status: 503, uncertain: false })
})

test('a group claim cannot become a personal account or resolve to a different principal', async () => {
  const identity = response({ Id: 1, LoginName: 'TEAM\\owner', PrincipalType: 1 })
  const memberships = response({ results: [] })
  const owner = response({ EffectiveBasePermissions: { Low: '33554432' } })
  const { client, calls } = fixture(
    response({ Id: 3, LoginName: everyone.login, PrincipalType: 1 }),
    identity, memberships, owner, response({ Id: 3, LoginName: 'c:0!.s|windows', PrincipalType: 4 }),
  )
  await assert.rejects(client.ensureUser(everyone.login), SpError)
  assert.equal(calls.length, 0)
  await assert.rejects(client.ensureUser('ordinary'), /Kullanıcı hesabı/)
  await assert.rejects(client.resolveGroupPrincipal(everyone), { status: 409 })
  assert.ok(!calls.some(call => call.url.includes('sitegroups')))
})

test('Everyone membership requires the managed Readers group, exact ID, claim and security group type', async () => {
  const group = { Id: 7, Title: 'NUM_Readers', Description: marker, AllowMembersEditMembership: false, AutoAcceptRequestToJoinLeave: false }
  const person = { Id: 3, LoginName: everyone.login, PrincipalType: 4 }
  const { client, calls } = fixture(response(group), response({ results: [{ ...person, PrincipalType: 1 }] }),
    response(group), response({ results: [{ ...person, Id: 4 }] }), response({ ...group, Description: '' }))
  for (let i = 0; i < 3; i++) await assert.rejects(client.hasReaderPrincipal({ ...everyone, id: 3 }), SpError)
  assert.ok(calls.every(call => call.method === 'GET'))
})

test('production rejects HTTP sites and cannot issue with an unverified clock', async () => {
  assert.throws(() => new SharePointClient('http://team.invalid'), SpError)
  const { client } = fixture(response({ results: [row] }))
  await client.rows(list)
  assert.throws(() => client.now(), /sunucu saati/)
})

test('same-origin requests use the browser session and reject cross-origin or ambiguous web URLs', async () => {
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL(web) })
  try {
    for (const url of ['https://another.invalid', '//other.invalid', 'https://name@team.invalid', '/site?a=1', '/site#x'])
      assert.throws(() => new SharePointClient(url), SpError)
    const { client, calls } = fixture(response({ results: [row] }))
    await client.rows(list)
    for (const call of calls) {
      assert.ok(call.url.startsWith(web + '/_api/'))
      assert.equal(call.credentials, 'same-origin')
      assert.equal(call.mode, 'same-origin')
      assert.equal(call.redirect, 'error')
      assert.equal(call.cache, 'no-store')
      assert.equal(call.headers.get('Accept'), 'application/json;odata=verbose')
    }
    assert.match(calls.at(-1)!.url, new RegExp(guid))
  } finally {
    Reflect.deleteProperty(globalThis, 'location')
  }
})

test('only a skiptoken survives next links, preserves aliases and strings, and caps the complete result', async () => {
  const { client, calls } = fixture(
    response({ results: [row], __next: 'https://other.invalid/?%24skiptoken=Paged%3DTRUE%26p_ID%3D5&$top=70' }),
    response({ results: [{ ...row, Id: 7 }, { ...row, Id: 8 }], __next: '?$skiptoken=Unused' }),
  )
  const result = await client.rows(list, {
    select: ['_Ad'], orderBy: '_Ad desc', filter: '_Ad eq ' + odataString("O'Neil & _Ad"), top: 2,
  })
  assert.deepEqual(result.map(item => [item.Id, item._Ad]), [[5, 'İş'], [7, 'İş']])
  const url = new URL(calls.at(-1)!.url)
  assert.equal(url.origin, new URL(web).origin)
  assert.equal(url.searchParams.get('$top'), '1')
  assert.equal(url.searchParams.get('$skiptoken'), 'Paged=TRUE&p_ID=5')
  assert.equal(url.searchParams.get('$select'), 'Id,Title,OData__Ad')
  assert.equal(url.searchParams.get('$orderby'), 'OData__Ad desc,Id asc')
  assert.equal(url.searchParams.get('$filter'), "OData__Ad eq 'O''Neil & _Ad'")
})

test('bad or repeated page tokens never silently truncate results', async () => {
  for (const link of ['?a=1', '?$skiptoken=x&$skiptoken=y', '?$skiptoken=repeated']) {
    const next = { results: [row], __next: link }
    const { client } = fixture(response(next), response(next))
    await assert.rejects(client.rows(list), /belirteci/)
  }
})

test('MERGE uses the original ETag, including header-only tokens, refreshes the row and never retries 412', async () => {
  const { client, calls } = fixture(
    response({ ID: 5, Title: 'Önceki' }, { ETag: 'W/"3"' }),
    new Response(null, { status: 204 }), response(row), new Response(null, { status: 412 }),
  )
  const previous = await client.get(list, 5)
  const updated = await client.update(list, previous, { _Ad: 'İş' })
  assert.equal(updated.etag, '"4"')
  await assert.rejects(client.update(list, previous, { Title: 'Diğer' }), { status: 412, uncertain: false })
  const writes = calls.filter(request => request.headers.has('X-RequestDigest'))
  assert.equal(writes.length, 2)
  assert.equal(calls.filter(request => request.url.endsWith('/contextinfo')).length, 1)
  assert.equal(writes[0].headers.get('IF-MATCH'), 'W/"3"')
  assert.equal(writes[0].headers.get('X-HTTP-Method'), 'MERGE')
  assert.equal(writes[0].headers.get('X-RequestDigest'), 'test')
  assert.deepEqual(await writes[0].json(), { __metadata: { type: info.ListItemEntityTypeFullName }, OData__Ad: 'İş' })
})

test('invalid IDs, wildcard tags, unsafe fields, query expressions and cancelled requests cause no writes', async () => {
  const { client, calls } = fixture(response(row))
  for (const etag of ['', '*', '"1", "2"', '"x"\r\n']) {
    await assert.rejects(client.update(list, { Id: 5, Title: 'İş', etag }, { Title: 'Son' }), /ETag/)
  }
  await assert.rejects(client.rows(list, { signal: AbortSignal.abort() }), { name: 'AbortError' })
  await assert.rejects(client.rows('AnotherList'), SpError)
  await assert.rejects(client.get(list, -1), SpError)
  assert.equal(calls.length, 0)
  await assert.rejects(client.get(list, 6), /kimliği/)
  for (const fields of [{}, { Created: 'x' }, { Title: '' }, { NumData: NaN }, { _Ad: {} }, { Id: 7 }])
    await assert.rejects(client.create(list, fields), SpError)
  for (const query of [{ top: 0 }, { select: ['Title,Id'] }, { orderBy: 'Id&$expand=Author' }])
    await assert.rejects(client.rows(list, query), SpError)
  assert.ok(calls.every(request => request.method === 'GET'))
})

test('Lookup and User writes require scalar Id properties, preserve aliases, and allow clearing optional links', async () => {
  const linked = { ...row, OData__FormatId: 7, GeneratedById: 12 }
  const { client, calls } = fixture(response(linked), response({ results: [linked] }),
    new Response(null, { status: 204 }), response({ ...row, OData__FormatId: null, GeneratedById: null }))
  const record = await client.create(list, { Title: 'Yeni', _FormatId: 7, GeneratedById: 12 })
  assert.equal(record._FormatId, 7)
  assert.equal(record.GeneratedById, 12)
  const created = await calls.at(-1)!.json()
  assert.deepEqual(created, { __metadata: { type: info.ListItemEntityTypeFullName }, Title: 'Yeni', OData__FormatId: 7, GeneratedById: 12 })
  await client.rows(list, { filter: '_FormatId eq 7', select: ['_FormatId'], orderBy: '_FormatId desc' })
  const query = new URL(calls.at(-1)!.url).searchParams
  assert.equal(query.get('$filter'), 'OData__FormatId eq 7')
  assert.equal(query.get('$select'), 'Id,Title,OData__FormatId')
  assert.equal(query.get('$orderby'), 'OData__FormatId desc,Id asc')
  const cleared = await client.update(list, record, { _FormatId: null, GeneratedById: null })
  assert.equal(cleared._FormatId, null)
  assert.deepEqual(await calls.at(-2)!.json(), {
    __metadata: { type: info.ListItemEntityTypeFullName }, OData__FormatId: null, GeneratedById: null,
  })
})

test('bare references, invalid IDs, protected and multi-value references are rejected before POST', async () => {
  const { client, calls } = fixture()
  for (const key of ['GeneratedBy', '_Format', 'AuthorId', 'ReadOnlyLinkId', 'MembersId', 'Members',
    'LinksId', 'NumDataId', 'OData__FormatId', 'GeneratedByIdId']) {
    await assert.rejects(client.create(list, { [key]: 10 }), SpError)
  }
  for (const id of [0, -1, 2147483648, 1.5, '1', true, { Id: 1 }, [1], NaN]) {
    await assert.rejects(client.create(list, { GeneratedById: id }), SpError)
    await assert.rejects(client.create(list, { _FormatId: id }), SpError)
  }
  await assert.rejects(client.create(list, { RequiredOwnerId: null }), /Zorunlu/)
  assert.ok(calls.every(call => call.method === 'GET'))
})

test('an ambiguous write is never replayed, and error details are redacted', async () => {
  for (const reply of [new Error('sensitive'), new Response('sensitive', { status: 500 }), response({}), new Response('<html>')]) {
    const { client, calls } = fixture(reply)
    await assert.rejects(client.create(list, { Title: 'Kayıt' }), (error: SpError) => {
      assert.ok(error.uncertain)
      assert.doesNotMatch(error.message, /sensitive|team\.invalid/)
      return true
    })
    assert.equal(calls.filter(request => request.headers.has('X-RequestDigest')).length, 1)
  }
  const { client } = fixture(new Response('sensitive', { status: 403 }))
  await assert.rejects(client.create(list, { Title: 'İş' }), { status: 403, uncertain: false })
})

test('a documented duplicate field violation is a definite conflict even when wrapped in HTTP 500', async () => {
  const { client } = fixture(Response.json({
    error: { code: '-2130575169, Microsoft.SharePoint.SPDuplicateValuesFoundException' },
  }, { status: 500 }))
  await assert.rejects(client.create(list, { Title: 'İş' }), { status: 409, uncertain: false })
})

test('attachments escape apostrophes, reject duplicates and traversal, and verify the upload', async () => {
  const file = "Yaşar'ın belgesi.txt"
  const names = { results: [{ FileName: file }] }
  const { client, calls } = fixture(
    response({ results: [] }), response({ FileName: file }), response(names),
    new Response('örnek'), response(names), new Response('<html>', { headers: { 'Content-Type': 'text/html' } }),
  )
  const progress: number[] = []
  await client.attach(list, 5, file, new Blob(['örnek']), undefined, pct => progress.push(pct))
  assert.deepEqual(progress, [0, 95, 100])
  const upload = calls.find(call => call.url.includes('/add('))!
  assert.match(upload.url, /%27%27/)
  assert.equal(upload.headers.get('Content-Type'), 'application/octet-stream')
  assert.equal(await upload.text(), 'örnek')
  assert.equal(await (await client.download(list, 5, file)).text(), 'örnek')
  await assert.rejects(client.attach(list, 5, file, new Blob()), { status: 409 })
  await assert.rejects(client.download(list, 5, '../x'), /dosya adı/)
  await assert.rejects(client.download(list, 5, file), /oturum/)
})
