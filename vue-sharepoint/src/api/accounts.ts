import { accounts, assignAccount, readDomain, saveDomain, removeRole, roleCatalog, saveRole, updateAccount } from '../domain/access.ts'
import type { Account, RoleValues } from '../domain/access.ts'
import { asApiError } from '../domain/errors.ts'
import type { Session } from '../domain/schema.ts'
import { session } from '../runtime.ts'

export type { Account, AccessRole, RoleCatalog, RoleValues } from '../domain/access.ts'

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
  assign: (login: string, role: string, version: string, domain: string) =>
    request(current => assignAccount(current, login, role, version, domain)),
  update: (account: Pick<Account, 'id' | 'role' | 'is_active' | 'version'>, version: string) =>
    request(current => updateAccount(current, account, version)),
}
