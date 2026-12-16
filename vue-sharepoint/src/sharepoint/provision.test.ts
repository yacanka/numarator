import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SharePointClient } from './client.ts'
import { marker } from './catalog.ts'
import { audit, provision, type ListSpec } from './provision.ts'

const schema: ListSpec[] = [{
  title: 'NUM_Test_Formats', fields: [
    { name: 'NumKey', type: 'Text', required: true, unique: true },
    { name: 'NumData', type: 'Note' },
  ], read: ['NUM_Test_Readers'], write: ['NUM_Test_Users'],
}]
const web = 'https://team.invalid'
const id = '01234567-89ab-cdef-0123-456789abcdef'
type Entity = Record<string, any>

function site() {
  const state = {
    owner: true, denyRole: false, failField: false, writes: [] as string[], gets: [] as string[],
    list: undefined as Entity | undefined, members: [] as number[], groups: [] as Entity[],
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
      if (write) state.levels.push({ ...body, Id: 60 })
      return collection(state.levels)
    }
    if (path.startsWith('web/sitegroups/getbyname')) return send(state.groups.find(g => path.includes(g.Title)))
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
    if (path === 'web/lists' && write) {
      state.list = { ...body, Id: id, ItemCount: 0, HasUniqueRoleAssignments: false,
        ListItemEntityTypeFullName: 'SP.Data.NUM_Test_FormatsListItem' }
      return send(state.list)
    }
    if (path.startsWith('web/lists/getbytitle')) return send(state.list)
    if (path.endsWith('/breakroleinheritance(copyRoleAssignments=false,clearSubscopes=false)') && write) {
      state.assignments.set(1, 50)
      state.list!.HasUniqueRoleAssignments = true
      return send({})
    }
    if (path.endsWith('/roleassignments')) {
      return collection([...state.assignments].map(([PrincipalId, Id]) =>
        ({ PrincipalId, RoleDefinitionBindings: { results: [{ Id }] } })))
    }
    const grant = path.match(/addroleassignment\(principalid=(\d+),roledefid=(\d+)\)/)
    if (grant && write) {
      state.assignments.set(Number(grant[1]), Number(grant[2]))
      return send({})
    }
    if (path.endsWith('/fields')) return collection(state.fields)
    if (path.endsWith('/fields/createfieldasxml') && write) {
      if (state.failField) return new Response(null, { status: 503 })
      const xml: string = body.parameters.SchemaXml
      state.fields.push({
        InternalName: xml.match(/ Name="(\w+)"/)?.[1], TypeAsString: xml.match(/Type="(\w+)"/)?.[1],
        Required: xml.includes('Required="TRUE"'), Indexed: xml.includes('Indexed="TRUE"'),
        EnforceUniqueValues: xml.includes('EnforceUniqueValues="TRUE"'), RichText: xml.includes('RichText="TRUE"'),
      })
      return send({})
    }
    return new Response(null, { status: 400 })
  })
  return { state, client }
}

test('audit is read-only and installation requires valid scope, owner, confirmation and collision-free names', async () => {
  const { client, state } = site()
  assert.ok((await audit(client, schema)).some(check => !check.ok))
  await assert.rejects(provision(client, schema, 'kur'), /KUR/)
  await assert.rejects(provision(client, [{ ...schema[0], title: 'Existing' }], 'KUR'), /NUM_Test_/)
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

test('private lists restrict reads and edits to the author and reject changed security', async () => {
  const { client, state } = site()
  const profiles = [{ ...schema[0], title: 'NUM_Test_Profiles', ownItems: true }]
  assert.ok((await provision(client, profiles, 'KUR')).every(check => check.ok))
  assert.equal(state.list!.ReadSecurity, 2)
  assert.equal(state.list!.WriteSecurity, 2)
  state.list!.ReadSecurity = 1
  assert.ok((await audit(client, profiles)).some(check => !check.ok))
  await assert.rejects(client.rows('NUM_Test_Profiles'), /gizlilik/)
})

test('an interrupted empty installation can resume, populated lists are audit-only', async () => {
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
  const group = 'NUM_Test_Readers'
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
