import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SharePointClient } from './client.ts'
import { checkName, marker } from './catalog.ts'
import { audit, provision, type ListSpec } from './provision.ts'
import { schema as appSchema, directory } from '../domain/schema.ts'

const schema: ListSpec[] = [{
  title: 'NUM_Formats', fields: [
    { name: 'NumKey', type: 'Text', required: true, unique: true },
    { name: 'NumData', type: 'Note' },
  ], read: ['NUM_Readers'], write: ['NUM_Users'],
}]
const web = 'https://team.invalid'
const id = '01234567-89ab-cdef-0123-456789abcdef'
const categoryId = 'ab234567-89ab-cdef-0123-456789abcdef'
const categories = 'NUM_Categories'
type Entity = Record<string, any>
const emptyTable = () => ({ list: undefined as Entity | undefined, fields: [] as Entity[], assignments: new Map<number,number>() })

function site(missingListStatus = 404, discoveryFailure = 0) {
  const state = {
    owner: true, denyRole: false, failField: false, writes: [] as string[], gets: [] as string[],
    list: undefined as Entity | undefined, members: [] as number[], groups: [] as Entity[],
    target: emptyTable(), extra: new Map<string, ReturnType<typeof emptyTable>>(),
    failProfileKey: false, links: [] as Entity[], failLink: false, ignoreOwnerGrant: false, ignoreFeedbackOwner: false,
    xml: [] as string[], ignoreMerge: false, ignoreField: false, malformedField: false,
    fields: [] as Entity[], assignments: new Map<number,number>(), levels: [
      { Id: 20, RoleTypeKind: 2, BasePermissions: { Low: '138612833', High: '176' } },
      { Id: 50, RoleTypeKind: 5 },
    ] as Entity[],
  }
  const client = new SharePointClient(web, async (url, options) => {
    const path = new URL(String(url)).pathname.split('/_api/')[1]
    const write = options?.method === 'POST'
    const body = options?.body ? JSON.parse(options.body as string) : {}
    const send = (d: unknown) => d ? Response.json({ d }) : new Response('', { status: 404 })
    const collection = (results: unknown[]) => send({ results })
    if (path === 'contextinfo') return send({ GetContextWebInformation: { FormDigestValue: 'test', FormDigestTimeoutSeconds: 1800 } })
    if (write) state.writes.push(path)
    else state.gets.push(path)
    if (path === 'web') return send({ EffectiveBasePermissions: { Low: state.owner ? '33554432' : '1' } })
    if (path === 'web/currentuser') return send({ Id: 1, LoginName: 'installer' })
    if (path === 'web/currentuser/groups') return collection(state.groups)
    if (path === 'web/ensureuser') return send({ Id: 2, LoginName: body.logonName })
    if (path === 'web/associatedownergroup') return send({ Id: 3 })
    if (path === 'web/roledefinitions') {
      if (write && state.denyRole) return new Response(null, { status: 403 })
      if (write) state.levels.push({ ...body, Id: body.Name === 'NUM_Submit' ? 61 : 60 })
      return collection(state.levels)
    }
    if (!write && (path === 'web/sitegroups' || path === 'web/lists')) {
      if (discoveryFailure) return new Response(null, { status: discoveryFailure })
      const filter = new URL(String(url)).searchParams.get('$filter')
      const title = filter?.match(/^Title eq '(NUM_\w+|Numaratör)'$/)?.[1]
      if (!title) return new Response(null, { status: 400 })
      const rows = path === 'web/sitegroups' ? state.groups : [state.list, state.target.list, state.extra.get(title)?.list]
      return collection(rows.filter(row => row?.Title === title))
    }
    if (path.startsWith('web/sitegroups/getbyname')) {
      const group = state.groups.find(g => path.includes(g.Title))
      return group ? send(group) : new Response('Group cannot be found', { status: 500 })
    }
    if (path === 'web/sitegroups' && write) {
      state.groups.push({ ...body, Id: state.groups.length + 4 })
      return send(body)
    }
    if (path.endsWith('/users')) {
      if (write) state.members.push(2)
      return collection(state.members.map(Id => ({ Id })))
    }
    if (path.endsWith('/users/removeById(2)') && write) {
      state.members = []
      return send({})
    }
    const target = path.includes(categoryId) || path.includes(categories) || body?.Title === categories
    const extra = state.extra.get(body.Title) ?? [...state.extra.values()].find(t =>
      t.list && (path.includes(t.list.Id) || path.includes(`('${t.list.Title}')`)))
    const table = extra ?? (target ? state.target : state)
    if (path === 'web/lists' && write) {
      table.list = { Hidden:false, DefaultViewUrl:'/Lists/'+body.Title+'/AllItems.aspx', ...body, Id: extra ? crypto.randomUUID() : target ? categoryId : id, ItemCount: 0, HasUniqueRoleAssignments: false,
        ListItemEntityTypeFullName: 'SP.Data.' + body.Title + 'ListItem' }
      return send(table.list)
    }
    if (write && typeof body.Hidden === 'boolean') {
      assert.equal(path, "web/lists(guid'" + table.list!.Id + "')")
      assert.equal(new Headers(options?.headers).get('X-HTTP-Method'), 'MERGE')
      assert.deepEqual(body, { __metadata:{type:'SP.List'}, Hidden:body.Hidden, OnQuickLaunch:false })
      table.list!.Hidden = body.Hidden
      return new Response(null, { status: 204 })
    }
    if (path.endsWith('/items') && table.list?.Title === 'Numaratör') {
      if (!write) return collection(state.links)
      assert.deepEqual([...table.assignments.values()].sort(), [20,50])
      if (state.failLink && state.links.length === 3) return new Response(null, { status: 503 })
      assert.equal(body.URL.__metadata.type,'SP.FieldUrlValue')
      assert.ok(!state.links.some(link=>link.NumKey===body.NumKey))
      state.links.push(body)
      table.list.ItemCount = state.links.length
      return send({Id:state.links.length})
    }
    if (path.endsWith('/roleassignments/removeroleassignment(principalid=1,roledefid=50)') && write) {
      assert.ok(['Numaratör','NUM_Feedback','NUM_FeedbackReads'].includes(table.list!.Title))
      table.assignments.delete(1)
      return send({})
    }
    if (path === profilePath && write) {
      const headers = new Headers(options?.headers)
      assert.equal(headers.get('X-HTTP-Method'), 'MERGE')
      assert.equal(headers.get('IF-MATCH'), state.list?.__metadata?.etag ?? '*')
      assert.deepEqual(body, { __metadata: { type: 'SP.List' }, ReadSecurity: 1 })
      if (!state.ignoreMerge) state.list!.ReadSecurity = 1
      return new Response(null, { status: 200 })
    }
    if (path.startsWith('web/lists/getbytitle')) return table.list ? send(table.list)
      : new Response('List does not exist', { status: missingListStatus })
    if (path.endsWith('/breakroleinheritance(copyRoleAssignments=false,clearSubscopes=false)') && write) {
      table.assignments.set(1, 50)
      table.list!.HasUniqueRoleAssignments = true
      return send({})
    }
    if (path.endsWith('/roleassignments')) {
      return collection([...table.assignments].map(([PrincipalId, Id]) =>
        ({ PrincipalId, RoleDefinitionBindings: { results: [{ Id }] } })))
    }
    const grant = path.match(/addroleassignment\(principalid=(\d+),roledefid=(\d+)\)/)
    if (grant && write) {
      if (state.ignoreOwnerGrant && table.list?.Title === 'Numaratör' && grant[1] === '3') return send({})
      if (state.ignoreFeedbackOwner && table.list?.Title === 'NUM_Feedback' && grant[1] === '3') return send({})
      table.assignments.set(Number(grant[1]), Number(grant[2]))
      return send({})
    }
    if (path.endsWith('/fields')) return collection(table.fields)
    if (path.endsWith('/fields/createfieldasxml') && write) {
      if (state.failField) return new Response(null, { status: 503 })
      if (state.ignoreField) return send({})
      if (state.malformedField) return new Response('<html>private</html>')
      const xml: string = body.parameters.SchemaXml
      if (table.list?.Title === 'NUM_SavedLists' && table.list.ReadSecurity === 2 && xml.includes('EnforceUniqueValues="TRUE"'))
        return new Response(null, { status: 500 })
      if (state.failProfileKey && table.list?.Title === 'NUM_Profiles' && xml.includes('Name="NumKey"'))
        return new Response(null, { status: 500 })
      state.xml.push(xml)
      table.fields.push({
        InternalName: xml.match(/ Name="(\w+)"/)?.[1], TypeAsString: xml.match(/Type="(\w+)"/)?.[1],
        Required: xml.includes('Required="TRUE"'), Indexed: xml.includes('Indexed="TRUE"'),
        EnforceUniqueValues: xml.includes('EnforceUniqueValues="TRUE"'), RichText: xml.includes('RichText="TRUE"'),
        LookupList: xml.match(/ List="([^"]+)"/)?.[1], LookupField: xml.match(/ ShowField="([^"]+)"/)?.[1],
        AllowMultipleValues: xml.includes('Mult="TRUE"'),
        RelationshipDeleteBehavior: xml.includes('RelationshipDeleteBehavior="Restrict"') ? 2 : 0,
        SelectionMode: xml.includes('UserSelectionMode="PeopleOnly"') ? 0 : 1,
      })
      return send({})
    }
    return new Response(null, { status: 400 })
  })
  return { state, client }
}

test('fresh sites with missing group 500 and list 400 or 404 can install safely', async () => {
  for (const status of [400,404]) {
    const { client, state } = site(status)
    const checks = await audit(client, schema)
    assert.deepEqual(state.writes, [])
    assert.ok(!state.gets.some(path => /\/(getbyname|getbytitle)\(/.test(path)))
    assert.ok((await provision(client, schema, 'KUR')).every(check => check.ok))
    assert.equal(state.writes[0], 'web/roledefinitions')
    assert.equal(checks.filter(check => check.missing).length, 4)
    assert.ok(checks.every(check => check.ok || check.missing))
  }
})

test('collection errors never authorize creating missing objects', async () => {
  for (const status of [400,403,404,500]) {
    const { client, state } = site(404,status)
    const checks = await audit(client, schema)
    assert.deepEqual(checks.filter(check => check.missing).map(check => check.name), ['NUM_AddEdit'])
    assert.equal(checks.filter(check => !check.ok && check.message.includes('HTTP ' + status)).length, 3)
    await assert.rejects(provision(client, schema, 'KUR'), { status })
    await assert.rejects(provision(client, [{ ...schema[0], read: [], write: [] }], 'KUR'), { status })
    assert.deepEqual(state.writes, [])
  }
})

test('ambiguous group titles stop installation before the first write', async () => {
  const { client, state } = site()
  const group = { Title: schema[0].read[0], Description: marker, AllowMembersEditMembership: false, AutoAcceptRequestToJoinLeave: false }
  state.groups = [{ ...group, Id: 4 }, { ...group, Id: 5 }]
  const check = (await audit(client, schema)).find(check => check.name === group.Title)
  assert.ok(check && !check.ok && !check.missing)
  await assert.rejects(provision(client, schema, 'KUR'), /birden fazla/i)
  assert.deepEqual(state.writes, [])
})

test('audit is read-only and installation requires valid scope, owner, confirmation and collision-free names', async () => {
  const { client, state } = site()
  assert.ok((await audit(client, schema)).some(check => !check.ok))
  await assert.rejects(provision(client, schema, 'kur'), /KUR/)
  await assert.rejects(provision(client, [{ ...schema[0], title: 'Existing' }], 'KUR'), /NUM_/)
  state.owner = false
  await assert.rejects(provision(client, schema, 'KUR'), { status: 403 })
  state.owner = true
  state.list = { Title: schema[0].title, Description: 'Existing' }
  await assert.rejects(provision(client, schema, 'KUR'), /işareti/)
  assert.deepEqual(state.writes, [])
})

test('provision verifies unique indexes, plain text, owner, reader and add/edit grants without delete', async () => {
  const { client, state } = site()
  const checks = await provision(client, schema, 'KUR')
  assert.ok(checks.every(check => check.ok), JSON.stringify(checks))
  assert.equal(state.fields[0].Indexed, true)
  assert.equal(state.fields[0].EnforceUniqueValues, true)
  assert.equal(state.fields[1].RichText, false)
  assert.equal(Number(state.levels[2].BasePermissions.Low) & 15, 7)
  assert.deepEqual([...state.assignments], [[1, 50], [3, 50], [4, 20], [5, 60]])
  const count = state.writes.length
  assert.ok((await provision(client, schema, 'KUR')).every(check => check.ok))
  assert.equal(state.writes.length, count)
  state.assignments.set(99, 50)
  assert.ok((await audit(client, schema)).some(check => !check.ok && /Beklenmeyen/.test(check.message)))
  assert.equal(state.writes.length, count)
})

test('denied custom permissions do not fall back to a broader role', async () => {
  const { client, state } = site()
  state.denyRole = true
  const checks = await provision(client, schema, 'KUR')
  assert.match(checks[0].message, /403/)
  assert.deepEqual(state.writes, ['web/roledefinitions'])
})

const profilePath = `web/lists(guid'${id}')`
const profiles = [{ ...schema[0], title: 'NUM_Profiles' }]

test('resume all 13 legacy lists from a failure at Profiles.NumKey without recreating installed objects', async () => {
  const { client, state } = site()
  const legacy = appSchema.slice(0,13)
  assert.equal(legacy.length, 13)
  for (const spec of legacy) {
    if (![categories, 'NUM_Profiles'].includes(spec.title)) state.extra.set(spec.title, emptyTable())
  }
  state.failProfileKey = true
  const interrupted = await provision(client, legacy, 'KUR')
  assert.match(interrupted[0].message, /NUM_Profiles.NumKey.*HTTP 500/)
  assert.equal(interrupted.filter(c => !c.ok).length, 14)
  assert.equal(state.groups.length, 6)
  assert.equal(state.fields.length, 0)
  state.list!.ReadSecurity = 2
  state.failProfileKey = false
  state.writes = []
  state.xml = []
  const resumed = await provision(client, legacy, 'KUR')
  assert.equal(resumed.length, 21)
  assert.ok(resumed.every(c => c.ok), JSON.stringify(resumed.filter(c => !c.ok)))
  assert.equal(state.writes[0], profilePath)
  assert.ok(state.writes.slice(1).every(path => /createfieldasxml|addroleassignment/.test(path)))
  assert.deepEqual(state.xml.map(xml => xml.match(/ Name="(\w+)"/)?.[1]),
    ['NumKey','NumData','CategoryLookup','FormatLookup','FormatLookup','DocumentLookup','RoleLookup'])
  state.writes = []
  assert.ok((await provision(client, legacy, 'KUR')).every(c => c.ok))
  assert.deepEqual(state.writes, [])
})

for (const title of ['NUM_Profiles','NUM_SavedLists','NUM_Favorites','NUM_AnnouncementReads','NUM_SegmentFavorites','NUM_Feedback','NUM_FeedbackReads']) {
  test(title+' applies the expected read scope and limits edits to the author', async () => {
    const { client, state } = site()
    const ownItems = title !== 'NUM_Profiles'
    const privateList = appSchema.filter(spec => spec.title === title)
    assert.ok((await provision(client, privateList, 'KUR')).every(check => check.ok))
    assert.equal(state.list!.ReadSecurity, ownItems ? 2 : 1)
    assert.equal(state.list!.WriteSecurity, 2)
    if (ownItems) state.list!.ReadSecurity = 1
    else state.list!.WriteSecurity = 1
    assert.ok((await audit(client, privateList)).some(check => !check.ok))
    await assert.rejects(client.rows(title), /gizlilik/)
    state.writes = []
    assert.ok((await provision(client, privateList, 'KUR')).some(check => !check.ok))
    assert.deepEqual(state.writes, [])
  })
}

test('resume legacy profiles after field failure, verify before continuing, then no-op', async () => {
  const { client, state } = site()
  state.failField = true
  const failed = await provision(client, profiles, 'KUR')
  assert.match(failed[0].message, /NUM_Profiles.NumKey.*HTTP 503/)
  state.failField = false
  state.list!.ReadSecurity = 2
  state.writes = []
  assert.ok((await audit(client, profiles)).some(c => c.missing && c.message.includes('KUR')))
  assert.deepEqual(state.writes, [])
  state.ignoreMerge = true
  const stopped = await provision(client, profiles, 'KUR')
  assert.match(stopped[0].message, /NUM_Profiles.*doğrulanamadı/)
  assert.deepEqual(state.writes, [profilePath])
  state.ignoreMerge = false
  state.writes = []
  assert.ok((await provision(client, profiles, 'KUR')).every(c => c.ok))
  assert.equal(state.writes[0], profilePath)
  assert.ok(state.writes.slice(1).every(path => /createfieldasxml|addroleassignment/.test(path)))
  assert.equal(state.fields[0].EnforceUniqueValues, true)
  assert.equal(state.list!.WriteSecurity, 2)
  state.writes = []
  assert.ok((await provision(client, profiles, 'KUR')).every(c => c.ok))
  assert.deepEqual(state.writes, [])
})

test('populated profiles keep records, fields and ACLs, require the installer and verified grants', async () => {
  const { client, state } = site()
  await provision(client, profiles, 'KUR')
  Object.assign(state.list!, { ReadSecurity: 2, ItemCount: 4, __metadata: { etag: '"3"' } })
  state.writes = []
  state.list!.Description = marker + '; installer=7'
  assert.ok((await provision(client, profiles, 'KUR')).some(c => !c.ok))
  state.list!.Description = marker + '; installer=1'
  state.assignments.set(99, 50)
  assert.ok((await provision(client, profiles, 'KUR')).some(c => !c.ok))
  state.assignments.delete(99)
  assert.deepEqual(state.writes, [])
  assert.ok((await provision(client, profiles, 'KUR')).every(c => c.ok))
  assert.deepEqual(state.writes, [profilePath])
  assert.equal(state.list!.ItemCount, 4)
})

test('HTTP 200 with unverified or malformed field result stops before granting access', async () => {
  for (const malformed of [true, false]) {
    const { client, state } = site()
    state.malformedField = malformed
    state.ignoreField = !malformed
    const checks = await provision(client, profiles, 'KUR')
    assert.match(checks[0].message, /NUM_Profiles.*NumKey/)
    if (malformed) assert.match(checks[0].message, /HTTP 200.*belirsiz/)
    assert.doesNotMatch(checks[0].message, /private/)
    assert.equal(state.assignments.size, 2)
  }
})

test('an interrupted empty installation can resume, inherited permissions on populated lists remain untouched', async () => {
  const { client, state } = site()
  state.failField = true
  assert.ok((await provision(client, schema, 'KUR')).some(check => !check.ok))
  assert.equal(state.assignments.size, 2)
  state.failField = false
  assert.ok((await provision(client, schema, 'KUR')).every(check => check.ok))
  assert.equal(state.writes.filter(path => path === 'web/lists').length, 1)
  state.list!.ItemCount = 1
  state.list!.HasUniqueRoleAssignments = false
  const count = state.writes.length
  assert.ok((await provision(client, schema, 'KUR')).some(check => !check.ok))
  assert.equal(state.writes.length, count)
})

test('group changes are idempotent, owner-only and confined to managed groups', async () => {
  const { client, state } = site()
  const group = 'NUM_Readers'
  state.groups = [{ Id: 4, Title: group, Description: marker, AllowMembersEditMembership: false, AutoAcceptRequestToJoinLeave: false }]
  await client.changeGroup(group, 'sample', true)
  await client.changeGroup(group, 'sample', true)
  assert.deepEqual(state.members, [2])
  await client.changeGroup(group, 'sample', false)
  assert.deepEqual(state.members, [])
  state.groups[0].Description = ''
  await assert.rejects(client.changeGroup(group, 'sample', true), /işareti/)
  assert.deepEqual((await client.currentUser()).Groups, [])
  state.owner = false
  await assert.rejects(client.changeGroup(group, 'sample', true), { status: 403 })
})

const base: ListSpec[] = [schema[0], { ...schema[0], title: categories }]
const relations: ListSpec[] = [
  { ...base[0], fields: [...base[0].fields,
    { name: 'CategoryLookup', type: 'Lookup', target: categories },
    { name: 'GeneratedBy', type: 'User' },
  ] },
  base[1],
]

test('a lookup resolves a later target GUID and defaults to indexed single Title with restricted deletion', async () => {
  const { client, state } = site()
  const checks = await provision(client, relations, 'KUR')
  assert.ok(checks.every(entry => entry.ok), JSON.stringify(checks))
  const xml = state.xml.find(value => value.includes('Type="Lookup"'))!
  assert.ok(xml.includes('List="{' + categoryId + '}"'))
  for (const attr of ['ShowField="Title"', 'Mult="FALSE"', 'Indexed="TRUE"', 'RelationshipDeleteBehavior="Restrict"'])
    assert.ok(xml.includes(attr))
  assert.ok(!xml.includes('Cascade'))
  const user = state.xml.find(value => value.includes('Type="User"'))!
  assert.ok(user.includes('UserSelectionMode="PeopleOnly"') && user.includes('Mult="FALSE"'))
  const count = state.writes.length
  const link = state.fields.find(field => field.InternalName === 'CategoryLookup')!
  link.LookupList = categoryId.toUpperCase()
  assert.ok((await audit(client, relations)).every(entry => entry.ok))
  for (const change of [{ LookupList: id }, { LookupField: 'Wrong' }, { Indexed: false },
    { AllowMultipleValues: true }, { RelationshipDeleteBehavior: 1 }, { RelationshipDeleteBehavior: 0 }]) {
    const original = { ...link }
    Object.assign(link, change)
    assert.ok((await audit(client, relations)).some(entry => entry.name === schema[0].title && !entry.ok))
    Object.assign(link, original)
  }
  state.fields.find(field => field.InternalName === 'GeneratedBy')!.SelectionMode = 1
  assert.ok((await audit(client, relations)).some(entry => !entry.ok))
  assert.equal(state.writes.length, count)
})

test('a populated marked list can add optional fields only, without touching existing fields, items or grants', async () => {
  const { client, state } = site()
  await provision(client, base, 'KUR')
  state.list!.ItemCount = 15
  const existing = structuredClone(state.fields)
  const start = state.writes.length
  const upgrade: ListSpec[] = [
    { ...base[0], fields: [...base[0].fields, { name: 'NumSchema', type: 'Text' },
      { name: 'CategoryLookup', type: 'Lookup', target: categories, display: 'NumKey' }] },
    base[1],
  ]
  const checks = await provision(client, upgrade, 'KUR')
  assert.ok(checks.every(check => check.ok), JSON.stringify(checks))
  assert.equal(state.fields.at(-1)!.LookupField, 'NumKey')
  assert.deepEqual(state.fields.slice(0, existing.length), existing)
  assert.ok((await provision(client, upgrade, 'KUR')).every(check => check.ok))
  assert.deepEqual(state.writes.slice(start), Array(2).fill("web/lists(guid'" + id + "')/fields/createfieldasxml"))
})

test('missing grants, required fields, changed installer and inherited permissions prevent populated upgrades', async () => {
  for (const mode of ['grant', 'required', 'installer', 'inheritance', 'extra', 'hidden']) {
    const { client, state } = site()
    await provision(client, base, 'KUR')
    state.list!.ItemCount = 15
    const start = state.writes.length
    if (mode === 'grant') state.assignments.delete(4)
    if (mode === 'extra') state.assignments.set(17, 50)
    if (mode === 'inheritance') state.list!.HasUniqueRoleAssignments = false
    if (mode === 'installer') state.list!.Description = marker + '; installer=99'
    if (mode === 'hidden') state.fields.push({ InternalName: 'CategoryLookup', Hidden: true })
    const upgrade = structuredClone(relations)
    if (mode === 'required') upgrade[0].fields.push({ name: 'NewRequired', type: 'Text', required: true })
    const checks = await provision(client, upgrade, 'KUR')
    assert.ok(checks.some(check => !check.ok), mode)
    assert.equal(state.writes.length, start, mode)
  }
})

test('invalid physical targets and unsafe or missing display fields fail before any writes', async () => {
  const { client, state } = site()
  for (const change of [{ target: undefined }, { target: 'Other' }, { target: 'NUM_Missing' },
    { display: 'Missing' }, { display: 'NumData' }, { display: 'Title" Mult="TRUE' }]) {
    const spec = structuredClone(relations)
    Object.assign(spec[0].fields[2], change)
    await assert.rejects(provision(client, spec, 'KUR'))
  }
  assert.deepEqual(state.writes, [])
})

function fullSite() {
  const {client,state} = site()
  for (const spec of appSchema) {
    if (![categories,'NUM_Profiles'].includes(spec.title)) state.extra.set(spec.title, emptyTable())
  }
  const links = emptyTable()
  state.extra.set('Numaratör', links)
  return {client,state,links}
}

test('fresh production installation uses one namespace for all lists, links, groups and permissions', async () => {
  const expected = [
    'NUM_Categories','NUM_Formats','NUM_FormatVersions','NUM_Sequences','NUM_Documents','NUM_Operations',
    'NUM_Attachments','NUM_Roles','NUM_Users','NUM_Integrations','NUM_AuditLogs','NUM_Settings',
    'NUM_Profiles','NUM_DocumentStatuses','NUM_SavedLists','NUM_Favorites',
    'NUM_Announcements','NUM_AnnouncementReads','NUM_SegmentFavorites','NUM_Feedback','NUM_FeedbackReads',
  ]
  assert.deepEqual(appSchema.map(spec => spec.title), expected)
  assert.equal(marker, 'Numarator / NUM_ / v1')
  assert.throws(() => checkName('NUM_Test_Documents'))
  assert.throws(() => checkName('NUM_TEST_Operators'))
  const { client, state } = fullSite()
  const checks = await provision(client, appSchema, 'KUR', directory)
  assert.ok(checks.every(check => check.ok), JSON.stringify(checks.filter(check => !check.ok)))
  assert.deepEqual(state.links.map(row => row.NumKey), expected)
  assert.deepEqual(state.groups.map(group => group.Title).sort(), [
    'NUM_Admins','NUM_Designers','NUM_Downloaders','NUM_Operators','NUM_Readers','NUM_Uploaders',
  ])
  assert.deepEqual(state.levels.slice(2).map(role => role.Name), ['NUM_AddEdit','NUM_Submit'])
  assert.equal(state.levels[3].BasePermissions.Low, String(138612833 | 2))
  for (const title of ['NUM_Feedback', 'NUM_FeedbackReads']) {
    const table = state.extra.get(title)!
    assert.equal(table.list!.Hidden, true)
    assert.deepEqual(table.assignments, new Map([[3, 50], [state.groups.find(group => group.Title === 'NUM_Readers')!.Id, 61]]))
  }
  state.writes = []
  assert.ok((await provision(client, appSchema, 'KUR', directory)).every(check => check.ok))
  assert.deepEqual(state.writes, [])
})

test('feedback rejects versioning, unexpected grants and edit permissions on the submit role', async () => {
  const { client, state } = fullSite()
  const specs = appSchema.filter(spec => spec.title === 'NUM_Feedback')
  const table = state.extra.get('NUM_Feedback')!
  state.ignoreFeedbackOwner = true
  assert.ok((await provision(client, specs, 'KUR')).some(check => !check.ok))
  assert.deepEqual(table.assignments, new Map([[1, 50]]))
  state.ignoreFeedbackOwner = false
  assert.ok((await provision(client, specs, 'KUR')).every(check => check.ok))
  assert.equal(table.list!.EnableVersioning, false)
  table.list!.EnableVersioning = true
  await assert.rejects(client.rows('NUM_Feedback'), /sürüm geçmişi/)
  assert.ok((await audit(client, specs)).some(check => !check.ok))
  table.list!.EnableVersioning = false
  table.assignments.set(1, 50)
  assert.ok((await audit(client, specs)).some(check => !check.ok))
  table.assignments.delete(1)
  state.levels[3].BasePermissions.Low = state.levels[2].BasePermissions.Low
  await assert.rejects(provision(client, specs, 'KUR'), /NUM_Submit/)
})

for (const [version,count] of [[6,15],[7,16],[8,18],[9,19]]) test('v'+version+' upgrade adds only new lists and directory links',async()=>{
  const {client,state} = fullSite()
  const previous = appSchema.slice(0,count)
  const oldDirectory = {...directory,labels:new Map([...directory.labels].slice(0,count))}
  assert.ok((await provision(client,previous,'KUR',oldDirectory)).every(c=>c.ok))
  const documents = state.extra.get('NUM_Documents')!
  documents.list!.ItemCount = 123
  const original = structuredClone(documents)
  const links = structuredClone(state.links)
  assert.equal(links.length,count)
  state.writes = []
  const result = await provision(client,appSchema,'KUR',directory)
  assert.ok(result.every(c=>c.ok),JSON.stringify(result.filter(c=>!c.ok)))
  assert.deepEqual(documents,original)
  assert.deepEqual(state.links.slice(0,count),links)
  assert.equal(state.links.length,21)
  assert.equal(state.links[15].NumKey,'NUM_Favorites')
  assert.deepEqual(state.links.slice(16).map(link=>link.NumKey),['NUM_Announcements','NUM_AnnouncementReads','NUM_SegmentFavorites','NUM_Feedback','NUM_FeedbackReads'])
  assert.equal(state.writes.filter(path=>path==='web/lists').length,21-count)
  const favorites = state.extra.get('NUM_Favorites')!.list!
  assert.ok(favorites.Hidden && favorites.ReadSecurity===2 && favorites.WriteSecurity===2)
  const segments = state.extra.get('NUM_SegmentFavorites')!.list!
  assert.ok(segments.Hidden && segments.ReadSecurity===2 && segments.WriteSecurity===2)
  const reads = state.extra.get('NUM_AnnouncementReads')!.list!
  assert.ok(reads.Hidden && reads.ReadSecurity===2 && reads.WriteSecurity===2)
  state.writes = []
  assert.ok((await provision(client,appSchema,'KUR',directory)).every(c=>c.ok))
  assert.deepEqual(state.writes,[])
})

test('KUR resumes from SavedLists.NumKey HTTP 500 with the original lists, grants and private access', async () => {
  const {client,state} = fullSite()
  const previous = structuredClone(appSchema.slice(0,15))
  const saved = state.extra.get('NUM_SavedLists')!
  const legacy = previous.filter(s=>!['NUM_SavedLists','NUM_DocumentStatuses'].includes(s.title))
  assert.ok((await provision(client,legacy,'KUR')).every(c=>c.ok))
  state.extra.get('NUM_Documents')!.list!.ItemCount = 23
  previous.find(s=>s.title==='NUM_SavedLists')!.fields[0].unique = true
  const failed = await provision(client,previous,'KUR',directory)
  assert.match(failed[0].message,/NUM_SavedLists.NumKey.*HTTP 500/)
  assert.deepEqual(failed.filter(c=>c.missing).map(c=>c.name),['NUM_DocumentStatuses','NUM_SavedLists','Numaratör'])
  assert.equal(saved.fields.length,0)
  const tables = [state,state.target,...legacy.flatMap(s=>state.extra.get(s.title)??[])]
  const snapshot = () => tables.map(t=>[t.list!.Id,t.list!.ItemCount,[...t.assignments],t.fields])
  const before = structuredClone(snapshot())
  const savedId = saved.list!.Id
  const statuses = state.extra.get('NUM_DocumentStatuses')!
  const statusId = statuses.list!.Id
  state.writes = []
  const resumed = await provision(client,appSchema,'KUR',directory)
  assert.ok(resumed.every(c=>c.ok),JSON.stringify(resumed.filter(c=>!c.ok)))
  assert.deepEqual(snapshot(),before)
  assert.equal(saved.list!.Id,savedId)
  assert.equal(statuses.list!.Id,statusId)
  assert.equal(state.writes.filter(p=>p==='web/lists').length,7) // Favorites, announcements, feedback, their receipts and the directory.
  assert.equal(saved.list!.ReadSecurity,2)
  assert.equal(saved.list!.WriteSecurity,2)
  assert.deepEqual(saved.fields.map(f=>f.InternalName),['NumKey','NumData'])
  assert.ok(saved.fields[0].Required && saved.fields[0].Indexed && !saved.fields[0].EnforceUniqueValues)
  assert.ok(statuses.fields[0].EnforceUniqueValues)
  assert.equal(state.links.length,21)
  state.writes = []
  assert.ok((await provision(client,appSchema,'KUR',directory)).every(c=>c.ok))
  assert.deepEqual(state.writes,[])
})

test('KUR accepts an existing unique private key but still requires its index and other unique keys',async()=>{
  const {client,state} = fullSite()
  assert.ok((await provision(client,appSchema,'KUR')).every(c=>c.ok))
  const saved = state.extra.get('NUM_SavedLists')!
  saved.list!.ItemCount = 3
  saved.fields[0].EnforceUniqueValues = true
  state.writes = []
  assert.ok((await provision(client,appSchema,'KUR')).every(c=>c.ok))
  assert.deepEqual(state.writes,[])
  saved.fields[0].Indexed = false
  state.extra.get('NUM_Documents')!.fields[0].EnforceUniqueValues = false
  const invalid = await audit(client,appSchema)
  assert.deepEqual(invalid.filter(c=>!c.ok && !c.missing).map(c=>c.name),['NUM_Documents','NUM_SavedLists'])
})

test('KUR verifies the administrator directory before hiding lists and resumes without duplicate links', async () => {
  const {client,state,links} = fullSite()
  assert.ok((await audit(client,appSchema,directory)).some(c=>c.name==='Numaratör' && c.missing))
  assert.deepEqual(state.writes,[])
  state.failLink = true
  const failed = await provision(client,appSchema,'KUR',directory)
  assert.match(failed[0].message,/503/)
  const data = [state, state.target, ...[...state.extra.values()].filter(t=>t!==links)]
  assert.equal(data.length,21)
  assert.ok(data.every(t=>t.list?.Hidden === false))
  assert.equal(state.links.length,3)
  assert.equal(links.list?.Hidden,true)
  state.failLink = false
  state.list!.ItemCount = 48
  const before = data.map(t=>[t.list!.Id,t.list!.ItemCount,[...t.assignments]])
  const checks = await provision(client,appSchema,'KUR',directory)
  assert.ok(checks.every(c=>c.ok),JSON.stringify(checks.filter(c=>!c.ok)))
  assert.equal(links.list?.Hidden,false)
  assert.equal(links.list?.BaseTemplate,103)
  assert.equal(links.assignments.get(3),50)
  assert.equal(links.assignments.get(state.groups.find(g=>g.Title===directory.adminGroup)!.Id),20)
  assert.equal(links.assignments.size,2)
  assert.ok(data.every(t=>t.list!.Hidden))
  assert.deepEqual(data.map(t=>[t.list!.Id,t.list!.ItemCount,[...t.assignments]]),before)
  assert.equal(state.links.length,21)
  assert.equal(state.links.find(r=>r.NumKey==='NUM_Documents')!.URL.Description,'Belgeler')
  state.writes = []
  assert.ok((await provision(client,appSchema,'KUR',directory)).every(c=>c.ok))
  assert.deepEqual(state.writes,[])
  state.links[0].URL.Url = 'https://outside.invalid/'
  assert.ok((await audit(client,appSchema,directory)).some(c=>!c.ok && !c.missing))
  assert.deepEqual(state.writes,[])
})

test('the test installation directory is never reused or modified', async () => {
  const { client, state, links } = fullSite()
  links.list = {
    Id: id, Title: 'Numaratör', BaseTemplate: 103, ItemCount: 16, Hidden: false,
    ListItemEntityTypeFullName: 'SP.Data.LinksListItem',
    Description: 'Numarator / NUM_Test_ / v1; directory; installer=1',
  }
  const checks = await audit(client, appSchema, directory)
  assert.ok(checks.some(check => check.name === 'Numaratör' && !check.ok && !check.missing))
  await assert.rejects(provision(client, appSchema, 'KUR', directory), /Numaratör/)
  assert.deepEqual(state.writes, [])
})

test('foreign directory name and untrusted target URLs fail closed',async()=>{
  const {client,state,links} = fullSite()
  links.list = {Title:'Numaratör',BaseTemplate:103,Description:'other'}
  await assert.rejects(provision(client,appSchema,'KUR',directory),/Numaratör/)
  assert.deepEqual(state.writes,[])
  const rest = new SharePointClient(web+'/sites/demo').rest
  assert.equal(rest.listViewUrl('/sites/demo/Lists/Test/A.aspx'),web+'/sites/demo/Lists/Test/A.aspx')
  for (const path of ['//other.invalid/test.aspx','/sites/other/A.aspx','/sites/demo/../A.aspx','javascript:alert(1)'])
    assert.throws(()=>rest.listViewUrl(path))
})

test('the installer retains access if the server failed to grant the owners group', async () => {
  const { client, state, links } = fullSite()
  state.ignoreOwnerGrant = true
  const checks = await provision(client, appSchema, 'KUR', directory)
  assert.ok(checks.some(check => !check.ok))
  assert.equal(links.list?.Hidden, true)
  assert.equal(links.assignments.get(1), 50)
  assert.equal(state.links.length, 0)
  assert.equal(state.list?.Hidden, false)
  state.ignoreOwnerGrant = false
  assert.ok((await provision(client, appSchema, 'KUR', directory)).every(check => check.ok))
  assert.equal(links.assignments.has(1), false)
})
