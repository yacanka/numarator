import { groupInfo, marker } from './catalog.ts'
import { roleName, submitRole } from './names.ts'
import type { ListSpec } from './provision.ts'
import { checkId, type SharePointRest } from './rest.ts'
import { SpError } from './store.ts'

export async function roles(rest: SharePointRest) {
  const definitions = await rest.all('web/roledefinitions?$select=Id,Name,Description,RoleTypeKind,BasePermissions')
  const owners = await rest.get('web/associatedownergroup?$select=Id')
  const reader = definitions.find(d => d.RoleTypeKind === 2)
  const admin = definitions.find(d => d.RoleTypeKind === 5)
  const writer = definitions.find(d => d.Name === roleName)
  const submitter = definitions.find(d => d.Name === submitRole)
  const low = Number(reader?.BasePermissions?.Low)
  const high = Number(reader?.BasePermissions?.High)
  // Allow only the built-in Reader bit set or a subset. Never clone a modified
  // Reader that includes write, delete, administration or elevated rights.
  if (!Number.isInteger(low) || !Number.isInteger(high) || (low & 0x08431061) !== low
      || (high & 0xb0) !== high || !(low & 1))
    throw new SpError('Standart okuma izinleri doğrulanamadı. Site izin düzeylerini denetleyin.')
  // SP.PermissionKind AddListItems and EditListItems. DeleteListItems (8) is intentionally absent.
  const writeLow = low | 2 | 4
  if (writer && (writer.Description !== marker || Number(writer.BasePermissions?.Low) !== writeLow
      || Number(writer.BasePermissions?.High) !== high))
    throw new SpError(roleName + ' izinleri beklenenden farklı. Mevcut düzey değiştirilmedi.')
  if (submitter && (submitter.Description !== marker || Number(submitter.BasePermissions?.Low) !== (low | 2)
      || Number(submitter.BasePermissions?.High) !== high || submitter.Id === writer?.Id))
    throw new SpError(submitRole + ' izinleri beklenenden farklı. Mevcut düzey değiştirilmedi.')
  return {
    ownerGroup: checkId(owners.Id), admin: checkId(admin?.Id),
    read: checkId(reader?.Id), write: writer && checkId(writer.Id),
    permissions: { High: String(high), Low: String(writeLow) },
    submit: submitter && checkId(submitter.Id),
    submitPermissions: { High: String(high), Low: String(low | 2) },
  }
}

type Roles = Awaited<ReturnType<typeof roles>>
export type Access = { levels: Roles; groups: Map<string, number> }

export async function createMissingAccess(rest: SharePointRest, access: Access, names: string[], needsSubmit: boolean) {
  if (!access.levels.write) {
    await rest.post('web/roledefinitions', {
      __metadata: { type: 'SP.RoleDefinition' }, Name: roleName, Description: marker,
      BasePermissions: { __metadata: { type: 'SP.BasePermissions' }, ...access.levels.permissions },
    })
    access.levels = await roles(rest)
    if (!access.levels.write) throw new SpError('Yazma izin düzeyi oluşturulamadı. Site izinlerini denetleyin.')
  }
  if (needsSubmit && !access.levels.submit) {
    await rest.post('web/roledefinitions', {
      __metadata: { type: 'SP.RoleDefinition' }, Name: submitRole, Description: marker,
      BasePermissions: { __metadata: { type: 'SP.BasePermissions' }, ...access.levels.submitPermissions },
    })
    access.levels = await roles(rest)
    if (!access.levels.submit) throw new SpError('Gönderim izin düzeyi oluşturulamadı.')
  }
  for (const title of names) {
    if (access.groups.has(title)) continue
    await rest.post('web/sitegroups', {
      __metadata: { type: 'SP.Group' }, Title: title, Description: marker,
      AllowMembersEditMembership: false, AutoAcceptRequestToJoinLeave: false,
    })
    access.groups.set(title, await groupInfo(rest, title))
  }
}

export function expectedRoles(spec: ListSpec, { groups, levels }: Access) {
  const assignments = new Map<number, number>([[levels.ownerGroup, levels.admin]])
  for (const name of [...spec.read, ...spec.write, ...spec.submit ?? []]) {
    const id = groups.get(name)
    const role = spec.submit?.includes(name) ? levels.submit : spec.write.includes(name) ? levels.write : levels.read
    if (!id || id === levels.ownerGroup || !role) throw new SpError('Grup veya izin düzeyi eksik.')
    assignments.set(id, role)
  }
  return assignments
}

/** Reject unexpected grants. The account breaking inheritance retains full control by design. */
export async function missingRoles(rest: SharePointRest, path: string, spec: ListSpec, access: Access, installer?: number) {
  const missing = expectedRoles(spec, access)
  const actual = await rest.all(path + '/roleassignments?$select=PrincipalId,RoleDefinitionBindings/Id&$expand=RoleDefinitionBindings')
  for (const { PrincipalId, RoleDefinitionBindings } of actual) {
    const bindings = RoleDefinitionBindings?.results
    const expected = installer === PrincipalId ? access.levels.admin : missing.get(PrincipalId)
    if (!expected || !Array.isArray(bindings) || bindings.length !== 1 || bindings[0]?.Id !== expected
        || RoleDefinitionBindings.__next)
      throw new SpError('Beklenmeyen liste izni var. Site yöneticisi izinleri denetlemeli.')
    missing.delete(PrincipalId)
  }
  return missing
}

export async function grant(rest: SharePointRest, path: string, principal: number, role: number) {
  await rest.post(path + `/roleassignments/addroleassignment(principalid=${principal},roledefid=${role})`)
}
