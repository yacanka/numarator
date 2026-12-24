import { type ComputedRef, computed, onBeforeUnmount, reactive, ref, toRefs, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useMessage } from 'naive-ui'
import { documentsApi } from '@/api/documents'
import { formatsApi } from '@/api/formats'
import type { DocumentFormat, ListChoice } from '@/types'
import { useAuthStore } from '@/stores/auth'
import { applicationRoot } from '@/host'

function defaults() {
  return {
    searchQuery: '',
    statusFilter: 'all',
    creatorFilter: 0,
    formatFilter: null as string | null,
    segmentFilters: null as Record<string, string> | null,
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
    const codes = saved?.segmentFilters
    if (result.formatFilter && codes && typeof codes === 'object' && !Array.isArray(codes)) {
      const pairs = Object.entries(codes).filter((pair): pair is [string, string] => typeof pair[1] === 'string')
      if (pairs.length) result.segmentFilters = Object.fromEntries(pairs)
    }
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

  const linkedFrom = computed(() => validDate(route.query.date_from))
  const linkedTo = computed(() => validDate(route.query.date_to))
  const linked = computed(() => !!(linkedFormat.value || linkedFrom.value || linkedTo.value))

  // Direct links must not inherit or overwrite saved selections.
  function initial() {
    return linked.value
      ? { ...defaults(), formatFilter: linkedFormat.value, dateFrom: linkedFrom.value, dateTo: linkedTo.value }
      : restore(key.value, auth.can)
  }
  const filters = reactive(initial())
  // Clear before Object.assign restores the next account's own selections.
  watch(() => filters.formatFilter, () => { filters.segmentFilters = null }, { flush: 'sync' })
  const hasFilters = computed(() => active(filters) || linked.value)
  watch([key, linkedFormat, linkedFrom, linkedTo], () => Object.assign(filters, initial()))
  watch(filters, () => {
    if (!linked.value) save(key.value, filters)
  })

  function clearFilters() {
    save(key.value, defaults())
    Object.assign(filters, defaults())
    if (linked.value) {
      const query = { ...route.query }
      delete query.format_id
      delete query.date_from
      delete query.date_to
      void router.replace({ query })
    }
  }

  const creatorSelector = useCreatorSelector(filters, key)
  const segments = useSegmentFilters(filters, key, linkedFormat)
  return { ...toRefs(filters), hasFilters, clearFilters, ...creatorSelector, ...segments }
}

function useSegmentFilters(filters: Filters, account: ComputedRef<string>, linkedFormat: ComputedRef<string | null>) {
  const message = useMessage()
  const selectedFormat = ref<DocumentFormat | null>(null)
  const formatPending = ref(false)
  const refresh = ref(0)
  const segmentFields = computed(() => (selectedFormat.value?.segments_config ?? [])
    .filter(segment => segment.type === 'select')
    .sort((a, b) => a.order - b.order)
    .map(({ config, label }) => ({
      key: String(config.key),
      label: label?.trim() || String(config.key),
      options: (config.options as ListChoice[]).map(item => ({
        label: `${item.label} (${item.code})`, value: item.code,
      })),
    })))

  function setSegment(key: string, code: string | null) {
    const codes = { ...filters.segmentFilters }
    if (code) codes[key] = code
    else delete codes[key]
    filters.segmentFilters = Object.keys(codes).length ? codes : null
  }

  // Compact catalog entries lack segment definitions, even for local searches.
  watch([() => filters.formatFilter, account, linkedFormat, refresh], async ([id], _, onCleanup) => {
    selectedFormat.value = null
    formatPending.value = !!id
    if (!id) return
    let stale = false
    onCleanup(() => { stale = true })
    try {
      const { data } = await formatsApi.getFormat(id)
      if (stale) return
      selectedFormat.value = 'data' in data ? data.data : data
      const valid = Object.entries(filters.segmentFilters ?? {}).filter(([key, code]) =>
        segmentFields.value.some(field => field.key === key && field.options.some(item => item.value === code)))
      filters.segmentFilters = valid.length ? Object.fromEntries(valid) : null
    } catch (error: any) {
      if (stale) return
      if ([403, 404].includes(error.response?.status)) filters.formatFilter = null
      else message.error('Seçilen format alınamadı. Yenile ile tekrar deneyin.')
    } finally {
      if (!stale) formatPending.value = false
    }
  }, { immediate: true })

  function reloadFormat() {
    refresh.value++
  }

  return { selectedFormat, segmentFields, setSegment, formatPending, reloadFormat }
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
