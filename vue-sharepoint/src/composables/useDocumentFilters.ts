import { type ComputedRef, computed, onBeforeUnmount, reactive, ref, toRefs, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useMessage } from 'naive-ui'
import { documentsApi } from '@/api/documents'
import { useAuthStore } from '@/stores/auth'
import { applicationRoot } from '@/host'

function defaults() {
  return {
    searchQuery: '',
    statusFilter: 'all',
    creatorFilter: 0,
    formatFilter: null as string | null,
    categoryFilter: null as string | null,
    dateFrom: null as string | null,
    dateTo: null as string | null,
  }
}

type Filters = ReturnType<typeof defaults>

function validKey(value: unknown) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value) ? value : null
}

function positiveId(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

function validDate(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const date = new Date(value)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null
}

function restore(key: string, can: (permission: string) => boolean) {
  const result = defaults()
  if (!key) return result
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '{}')
    result.statusFilter = validKey(saved?.statusFilter) ?? 'all'
    result.creatorFilter = positiveId(saved?.creatorFilter) ?? 0
    if (can('formats.view')) result.formatFilter = validKey(saved?.formatFilter)
    if (can('categories.view')) result.categoryFilter = validKey(saved?.categoryFilter)
    result.dateFrom = validDate(saved?.dateFrom)
    result.dateTo = validDate(saved?.dateTo)
  } catch {
    // Disabled storage or a malformed entry must not block the document list.
  }
  try {
    result.searchQuery = sessionStorage.getItem(key) ?? ''
  } catch {
    // The search is private to this tab even if session storage is unavailable.
  }
  return result
}

function active(selection: Partial<Filters>) {
  const empty = defaults()
  return (Object.keys(selection) as (keyof Filters)[]).some(field => selection[field] !== empty[field])
}

function save(key: string, { searchQuery, ...selection }: Filters) {
  if (!key) return
  try {
    if (active(selection)) localStorage.setItem(key, JSON.stringify(selection))
    else localStorage.removeItem(key)
  } catch {
    // Keep the current filters usable when site storage is disabled or full.
  }
  try {
    if (searchQuery) sessionStorage.setItem(key, searchQuery)
    else sessionStorage.removeItem(key)
  } catch {
    // Never write document numbers to persistent storage.
  }
}

export function useDocumentFilters() {
  const auth = useAuthStore()
  const route = useRoute()
  const router = useRouter()
  const site = applicationRoot()?.dataset.webUrl ?? 'demo'
  const key = computed(() => auth.user ? 'numarator_documents:' + site + ':' + auth.user.id : '')
  const linkedFormat = computed(() => auth.can('formats.view') ? validKey(route.query.format_id) : null)

  // Links from generation or detail pages show just the requested format.
  function initial() {
    return linkedFormat.value
      ? { ...defaults(), formatFilter: linkedFormat.value }
      : restore(key.value, auth.can)
  }
  const filters = reactive(initial())
  const hasFilters = computed(() => active(filters) || !!linkedFormat.value)
  watch([key, linkedFormat], () => Object.assign(filters, initial()))
  watch(filters, () => {
    if (!linkedFormat.value) save(key.value, filters)
  })

  function clearFilters() {
    save(key.value, defaults())
    Object.assign(filters, defaults())
    if (linkedFormat.value) {
      const query = { ...route.query }
      delete query.format_id
      void router.replace({ query })
    }
  }

  const creatorSelector = useCreatorSelector(filters, key)
  return { ...toRefs(filters), hasFilters, clearFilters, ...creatorSelector }
}

// Only look up visible document authors when the selector needs them.
function useCreatorSelector(filters: Filters, key: ComputedRef<string>) {
  const auth = useAuthStore()
  const message = useMessage()
  const creators = ref<{ id: number; username: string }[]>([])
  const creatorsLoading = ref(false)
  let request: AbortController | undefined
  function resetCreators() {
    request?.abort()
    creators.value = []
    creatorsLoading.value = false
  }
  watch(key, resetCreators)
  onBeforeUnmount(resetCreators)

  async function loadCreators(show = true) {
    if (!show || !key.value || creatorsLoading.value || creators.value.length) return
    creatorsLoading.value = true
    request = new AbortController()
    const { signal } = request
    try {
      const { data } = await documentsApi.getCreators(signal)
      if (signal.aborted) return
      creators.value = data.data
      const id = filters.creatorFilter
      if (id && id !== auth.user?.id && !creators.value.some(item => item.id === id)) filters.creatorFilter = 0
    } catch {
      if (!signal.aborted) message.error('Oluşturan listesi alınamadı. Tekrar deneyin.')
    } finally {
      if (!signal.aborted) creatorsLoading.value = false
    }
  }
  watch(() => filters.creatorFilter, id => {
    if (id && id !== auth.user?.id) void loadCreators()
  }, { immediate: true })

  const creatorOptions = computed(() => {
    const options = [{ value: 0, label: 'Tüm kullanıcılar' }]
    const self = auth.user?.id
    if (self) options.push({ value: self, label: 'Ben' })
    const names = new Set<string>()
    const repeated = new Set<string>()
    for (const { username } of creators.value) {
      if (names.has(username)) repeated.add(username)
      names.add(username)
    }
    for (const { id, username } of creators.value) {
      if (id === self) continue
      const label = repeated.has(username) ? username + ' (#' + id + ')' : username
      options.push({ value: id, label })
    }
    return options
  })

  return { creatorOptions, creatorsLoading, loadCreators }
}
