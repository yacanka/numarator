import { onBeforeUnmount, ref, shallowRef } from 'vue'
import { formatsApi, type FormatFilters, type FormatOption } from '@/api/formats'
import type { DocumentFormat } from '@/types'

export const batchSize = 100

/** Keep small catalogs locally searchable. Larger catalogs use server filters. */
export function useFormatPages<Compact extends boolean>(compact: Compact, onError: () => void) {
  type T = Compact extends true ? FormatOption : DocumentFormat
  const items = shallowRef<T[]>([])
  const remote = ref(false)
  const total = ref(0)
  const loading = ref(false)
  const batch = ref(1)
  let latest = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let currentFilters: FormatFilters = {}

  async function load(filters: FormatFilters = {}, page = 1, append = false) {
    clearTimeout(timer)
    currentFilters = filters
    const request = ++latest
    loading.value = true
    const params = { ...filters, page_size: batchSize, ...(compact ? { compact: 1 } : {}) }
    try {
      const first = (await formatsApi.getFormats({ ...params, page })).data
      if (request !== latest) return
      const { count, total_pages } = first.pagination
      const local = page === 1 && total_pages <= 2 && !filters.search && !filters.category &&
        (!filters.status || compact)
      const rows = [...first.data]
      if (local && total_pages === 2) {
        rows.push(...(await formatsApi.getFormats({ ...params, page: 2 })).data.data)
      }
      if (request !== latest) return
      remote.value = !local
      batch.value = page
      total.value = count
      const combined = append ? [...items.value, ...rows] : rows
      items.value = [...new Map(combined.map(row => [row.id, row])).values()] as T[]
    } catch {
      if (request !== latest) return
      if (!append) {
        items.value = []
        total.value = 0
      }
      onError()
    } finally {
      if (request === latest) loading.value = false
    }
  }

  function search(filters: FormatFilters) {
    clearTimeout(timer)
    currentFilters = filters
    latest++
    loading.value = true
    timer = setTimeout(() => load(filters), 250)
  }

  function openFormatMenu(show: boolean) {
    // NSelect clears the visible query on close without emitting another search.
    if (show && remote.value && currentFilters.search) {
      return load({ ...currentFilters, search: undefined })
    }
  }

  async function loadMoreFormats() {
    if (!remote.value || loading.value || batch.value * batchSize >= total.value) return
    await load(currentFilters, batch.value + 1, true)
  }

  function scrollFormats(event: Event) {
    const target = event.target as HTMLElement
    if (target.scrollTop + target.clientHeight >= target.scrollHeight - 32) return loadMoreFormats()
  }

  onBeforeUnmount(() => {
    clearTimeout(timer)
    latest++
  })

  return { items, remote, total, loading, batch, load, search, openFormatMenu, scrollFormats }
}
