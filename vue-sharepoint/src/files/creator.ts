/** Short account label for the UI, exports and user_code. Never use it as an identity. */
export function creatorName(login: string | null): string | null {
  if (!login) return null
  const account = /^i:0[^|]*\|/i.test(login) ? login.slice(login.lastIndexOf('|') + 1) : login
  return account.slice(account.lastIndexOf('\\') + 1).split('@')[0] || null
}
