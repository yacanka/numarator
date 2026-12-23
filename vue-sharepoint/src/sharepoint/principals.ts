// New group kinds require their own resolution and membership checks.
export const everyone = { kind: 'everyone', login: 'c:0(.s|true' } as const
export type GroupIdentity = typeof everyone
export type GroupPrincipal = GroupIdentity & { id: number }
const aliases = ['everyone', 'herkes', everyone.login]

export function isEveryone(value: string) {
  return aliases.includes(value.trim().toLowerCase())
}

export function matchesEveryone(query: string) {
  const term = query.trim().toLowerCase()
  return aliases.some(alias => alias.includes(term))
}

export function suggestEveryone(query: string) {
  const term = query.trim().toLowerCase()
  return term !== everyone.login && (aliases.some(alias => alias.startsWith(term)) || term.startsWith('c:0('))
}

export function isEveryonePrincipal(value: GroupPrincipal) {
  return value?.kind === everyone.kind && value.login === everyone.login
    && Number.isInteger(value.id) && value.id > 0 && value.id <= 2147483647
}
