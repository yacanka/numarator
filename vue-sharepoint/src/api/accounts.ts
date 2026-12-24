import { accounts, assignAccount, readDomain, removeAccount, saveDomain, removeRole, roleCatalog,
  saveGroupAccess, saveRole, searchPeople, updateAccount } from '../domain/access.ts'
import type { GroupChange } from '../domain/groupAccess.ts'
import type { Account, RoleValues } from '../domain/access.ts'
import { asApiError } from '../domain/errors.ts'
import type { Session } from '../domain/schema.ts'
import { session } from '../runtime.ts'

export type { Account, AccessRole, RoleCatalog, RoleValues } from '../domain/access.ts'
export type { DirectoryPerson } from '../sharepoint/client.ts'
export type { GroupAccess } from '../domain/groupAccess.ts'

async function request<T>(operation: (current: Session) => Promise<T>) {
  try {
    return { data: await operation(await session()) }
  } catch (error) {
    throw asApiError(error)
  }
}

export const accountsApi = {
  domain: () => request(readDomain),
  saveDomain: (domain: string, version: string) => request(current => saveDomain(current, domain, version)),
  roles: () => request(async current => ({ success: true, data: await roleCatalog(current) })),
  createRole: (values: RoleValues, version: string) => request(current => saveRole(current, values, version)),
  updateRole: (code: string, values: RoleValues, version: string) =>
    request(current => saveRole(current, values, version, code)),
  removeRole: (code: string, replacement: string | undefined, version: string) =>
    request(current => removeRole(current, code, replacement, version)),
  users: (page: number, search: string) => request(current => accounts(current, page, search)),
  remove: (account: Pick<Account, 'id' | 'version'>, version: string) =>
    request(current => removeAccount(current, account, version)),
  searchPeople: (query: string, signal: AbortSignal) => request(current => searchPeople(current, query, signal)),
  saveGroup: (change: GroupChange, version: string) => request(current => saveGroupAccess(current, change, version)),
  assign: (login: string, role: string, version: string, domain: string) =>
    request(current => assignAccount(current, login, role, version, domain)),
  update: (account: Pick<Account, 'id' | 'role' | 'is_active' | 'version'>, version: string) =>
    request(current => updateAccount(current, account, version)),
}
