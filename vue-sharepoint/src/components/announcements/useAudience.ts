import { onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { accountsApi, type Account } from '@/api/accounts'
import type { AnnouncementInput } from '@/types/announcements'
import { creatorName } from '@/files/creator'

type Choice<T> = { value: T; label: string }

function accountChoice(account: Account): Choice<number> {
  const login = creatorName(account.username) || 'Kullanıcı'
  const name = creatorName(account.display_name)
  const suffix = account.duplicate ? ' (#' + account.id + ')' : ''
  return { value: account.id, label: (name && name !== login ? name + ' · ' + login : login) + suffix }
}

export function useAudience(editor: Ref<boolean>, draft: Ref<AnnouncementInput>) {
  const roles = ref<Choice<string>[]>([])
  const users = ref<Choice<number>[]>([])
  const loading = ref(false)
  const error = ref('')
  let request = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let query = ''
  let page = 0
  let total = 0

  function reset() {
    request++
    clearTimeout(timer)
    users.value = []
    roles.value = []
    error.value = ''
    loading.value = false
    query = ''
    page = total = 0
  }

  async function loadRoles() {
    const id = ++request
    loading.value = true
    error.value = ''
    try {
      const { data } = await accountsApi.roles()
      if (id !== request) return
      roles.value = data.data.roles.map(role => ({ value: role.code, label: role.name }))
      if (!roles.value.some(role => role.value === 'admin')) roles.value.push({ value: 'admin', label: 'Yönetici' })
    } catch {
      if (id === request) error.value = 'Roller yüklenemedi.'
    } finally {
      if (id === request) loading.value = false
    }
  }

  async function loadUsers(next = 1) {
    const id = ++request
    loading.value = true
    error.value = ''
    try {
      const { data } = await accountsApi.users(next, query)
      if (id !== request) return
      const cached = next === 1 ? users.value.filter(o => draft.value.users.includes(o.value)) : users.value
      const choices = new Map(cached.map(o => [o.value, o]))
      for (const account of data.data) {
        if (account.is_active && !account.pending || draft.value.users.includes(account.id)) choices.set(account.id, accountChoice(account))
      }
      users.value = [...choices.values()]
      page = next
      total = data.pagination.total_pages
      // Resolve already selected labels when editing a target outside the first page.
      if (!query && page < total && draft.value.users.some(user => !choices.has(user))) {
        await loadUsers(page + 1)
      }
    } catch {
      if (id === request) error.value = 'Kullanıcı listesi yüklenemedi.'
    } finally {
      if (id === request) loading.value = false
    }
  }

  function searchUsers(value: string) {
    request++
    clearTimeout(timer)
    query = value.trim()
    loading.value = true
    timer = setTimeout(() => loadUsers(), 250)
  }

  function scrollUsers(event: Event) {
    const el = event.target as HTMLElement
    if (!loading.value && page < total && el.scrollTop + el.clientHeight >= el.scrollHeight - 32) void loadUsers(page + 1)
  }

  function reload() {
    reset()
    if (!editor.value) return
    if (draft.value.audience === 'roles') void loadRoles()
    if (draft.value.audience === 'users') void loadUsers()
  }

  watch([editor, () => draft.value.audience], reload)
  onBeforeUnmount(reset)
  return { roles, users, loading, error, searchUsers, scrollUsers, reload }
}
