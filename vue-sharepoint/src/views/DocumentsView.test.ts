import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reactive } from 'vue'
import { createVueHarness, deferred, flushPromises } from '../../test-support/vue.ts'
import { document, getStatuses } from '../../test-support/fixtures.ts'

function storage() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    values,
  }
}

function setup(context: any, count = 1, permissions: string[] = ['numbers.status', 'numbers.cancel'],
  options: { id?: number; site?: string; format?: string; local?: ReturnType<typeof storage>; session?: ReturnType<typeof storage>
    getFormat?: (id: string) => Promise<unknown> } = {}) {
  const requests: any[] = []
  const creators = [{ id: 7, username: 'user' }, { id: 9, username: 'other' }, { id: 11, username: 'other' }]
  const route = reactive({ query: { format_id: options.format, date_from: undefined as string | undefined,
    date_to: undefined as string | undefined } })
  const records = Array.from({ length: count }, (_, index) => document(`document-${index + 1}`, `DOC-${index + 1}`))
  const exports: unknown[] = []
  const downloads: string[] = []
  const documentsApi = {
    getStatuses,
    async getCreators() { return { data: { data: creators } } },
    async exportDocuments(filters: unknown) {
      exports.push(JSON.parse(JSON.stringify(filters)))
      return { data: new Blob(['workbook']) }
    },
    async bulkStatus(rows: typeof records, status: string) {
      const updated = records.filter(item => rows.some(row => row.id === item.id))
      updated.forEach(item => { item.status = status })
      return { data: { data: updated } }
    },
    async getDocuments(filters: any) {
      requests.push(JSON.parse(JSON.stringify(filters)))
      const filtered = records.filter(item => !filters.status || item.status === filters.status)
      const offset = (filters.page - 1) * filters.page_size
      if (offset > 0 && offset >= filtered.length) throw { response: { status: 404 } }
      return { data: { success: true, data: filtered.slice(offset, offset + filters.page_size).map(item => ({ ...item })),
        pagination: { count: filtered.length, total_pages: Math.max(1, Math.ceil(filtered.length / filters.page_size)),
          current_page: filters.page, page_size: filters.page_size, next: null, previous: null } } }
    },
    async updateStatus(id: string, status: string) {
      const record = records.find(item => item.id === id)!
      record.status = status
      return { data: { success: true, data: { ...record } } }
    },
  }
  const harness = createVueHarness({
    '@/components/document/HistoricalImport.vue': {},
    '@/stores/auth': { useAuthStore: () => ({ user: { id: options.id ?? 7 }, can: (code: string) => permissions.includes(code) }) },
    'vue-router': {
      useRoute: () => route,
      useRouter: () => ({ replace: ({ query }: typeof route) => { route.query = query } }),
      RouterLink: 'a',
    },
    '@/host': { applicationRoot: () => ({ dataset: { webUrl: options.site ?? '/site' } }) },
    '@/api/formats': { formatsApi: {
      getFormats: async () => ({ data: options.getFormat
        ? { data: [{ id: 'compact', code: 'C', name: 'Rapor' }], pagination: { count: 300, total_pages: 3 } }
        : { data: [], pagination: { count: 0, total_pages: 1 } } }),
      getFormat: options.getFormat ?? (async (id: string) => {
        if (id === 'removed') throw { response: { status: 404 } }
        return { data: { data: { id, code: 'FMT', name: 'Rapor' } } }
      }),
    } },
    '@/api/documents': { documentsApi },
    '@/stores/formats': { useFormatsStore: () => ({
      formats: [], categories: [{ id: 'cat', name: 'Test' }], fetchCategories: async () => {}, fetchAllFormats: async () => {},
    }) },
  }, {
    navigator: { clipboard: { writeText: async (text: string) => copies.push(text) } },
    document: { createElement: () => ({ download: '', click() { downloads.push(this.download) } }) },
    AbortController,
    localStorage: options.local ?? storage(),
    sessionStorage: options.session ?? storage(),
  })
  const copies: string[] = []
  const view = harness.mount('@/views/DocumentsView.vue')
  context.after(view.unmount)
  return { ...view, documentsApi, records, copies, exports, downloads, requests, route, messages: harness.messages }
}

test('calendar links isolate dates from saved filters and apply them to filtered Excel', async t => {
  const local = storage()
  const view = setup(t, 4, ['documents.export'], { local })
  await flushPromises()
  view.state.statusFilter = 'used'
  await flushPromises()
  const saved = [...local.values.values()]
  const date = '2026-02-28'
  view.route.query.date_from = view.route.query.date_to = date
  await flushPromises()
  const filters = { date_from: date, date_to: date }
  assert.deepEqual(view.requests.at(-1), { ...filters, page: 1, page_size: 20 })
  assert.deepEqual([...local.values.values()], saved)
  assert.equal(view.find('NNumberAnimation')?.props.to, 4)
  view.state.openExport()
  await view.state.downloadReport()
  assert.deepEqual(view.exports, [filters])
  view.state.clearFilters()
  await flushPromises()
  assert.equal(view.route.query.date_from, undefined)
  assert.equal(view.route.query.date_to, undefined)
  assert.deepEqual(view.requests.at(-1), { page: 1, page_size: 20 })
  view.route.query.date_from = view.route.query.date_to = '2026-02-29'
  await flushPromises()
  assert.equal(view.state.hasFilters, false)
})

test('select filters use full format data, persist valid codes and reset on format changes', async t => {
  const local = storage()
  const permissions = ['formats.view', 'documents.export']
  const options = [{ code: 'X', label: 'Merkez' }]
  const segments_config = [
    { type: 'select', order: 2, config: { key: 'area', options } },
    { type: 'context', order: 1, config: { key: 'job' } },
    { type: 'select', order: 0, label: 'Birim', config: { key: 'unit', options } },
  ]
  const getFormat = async (id: string) => ({ data: { id, segments_config } })
  const { state, requests, exports } = setup(t, 21, permissions, { local, getFormat })
  await flushPromises()
  assert.equal(state.remote, true)
  state.formatFilter = 'compact'
  await flushPromises()
  assert.deepEqual(Array.from(state.segmentFields, (field: any) => field.label), ['Birim', 'area'])
  assert.equal(state.segmentFields[0].options[0].label, 'Merkez (X)')
  state.handlePageChange(2)
  await flushPromises()
  state.selectedIds = ['document-21']
  state.setSegment('unit', 'X')
  state.setSegment('area', 'X')
  await flushPromises()
  assert.equal(state.selectedIds.length, 0)
  const filtered = { format_id: 'compact', segment_filters: '{"unit":"X","area":"X"}' }
  assert.deepEqual(requests.at(-1), { ...filtered, page: 1, page_size: 20 })
  state.openExport()
  await state.downloadReport()
  assert.deepEqual(exports, [filtered])
  const linked = setup(t, 1, permissions, { local, getFormat, format: 'linked' })
  await flushPromises()
  assert.equal(linked.requests[0].segment_filters, undefined)
  segments_config.shift()
  linked.route.query.format_id = undefined
  await flushPromises()
  assert.equal(linked.requests.at(-1).segment_filters, '{"unit":"X"}')
  const restored = setup(t, 1, permissions, { local, getFormat })
  await flushPromises()
  assert.equal(restored.requests[0].segment_filters, '{"unit":"X"}')
  restored.state.formatFilter = 'next'
  await flushPromises()
  assert.equal(restored.requests.at(-1).segment_filters, undefined)
  restored.state.setSegment('unit', 'X')
  restored.state.clearFilters()
  await flushPromises()
  assert.equal(restored.state.segmentFields.length, 0)
  assert.equal(local.values.size, 0)
})

test('late format details never replace newer filters', async t => {
  const late = deferred<unknown>()
  const getFormat = async (id: string) => id === 'slow' ? late.promise : { data: { id, segments_config: [] } }
  const { state, requests } = setup(t, 1, ['formats.view'], { getFormat })
  state.formatFilter = 'slow'
  await flushPromises()
  state.formatFilter = 'new'
  await flushPromises()
  late.resolve({ data: { id: 'slow' } })
  await flushPromises()
  assert.equal(state.selectedFormat.id, 'new')
  assert.equal(requests.at(-1).format_id, 'new')
})

test('a failed format lookup keeps saved codes for retry and never sends unvalidated filters', async t => {
  const local = storage()
  const segments_config = [{ type: 'select', config: { key: 'branch', options: [{ code: 'A', label: 'Şube' }] } }]
  const getFormat = async (id: string) => ({ data: { id, segments_config } })
  const first = setup(t, 21, ['formats.view'], { local, getFormat })
  first.state.formatFilter = 'compact'
  await flushPromises()
  first.state.setSegment('branch', 'A')
  await flushPromises()
  let offline = true
  const { requests, state } = setup(t, 21, ['formats.view'], { local, getFormat: async id => {
    if (offline) throw new Error('offline')
    return getFormat(id)
  } })
  await flushPromises()
  assert.equal(requests.length, 0)
  assert.equal(state.loading, false)
  offline = false
  state.reloadFormat()
  await flushPromises()
  assert.equal(requests[0].segment_filters, '{"branch":"A"}')
  state.handlePageChange(2)
  await flushPromises()
  state.reloadFormat()
  await flushPromises()
  assert.equal(requests.at(-1).page, 2)
  state.setSegment('branch', null)
  await flushPromises()
  assert.deepEqual(requests.at(-1), { format_id: 'compact', page: 1, page_size: 20 })
})

test('catalog changes reach status choices, filters and the document list without changing document keys', async t => {
  const { state, records, documentsApi } = setup(t)
  await flushPromises()
  const code = 'custom_123456789abc'
  assert.equal(state.statusLabel('active'), 'Geçerli')
  assert.equal(state.rowStatusOptions(records[0]).find((item: any) => item.value === code).label, 'İncelemede')
  await state.handleStatusChange(records[0], code)
  assert.equal(records[0].status, code)
  const renamed = await getStatuses()
  renamed.data.data.at(-1)!.name = 'İnceleme sürüyor'
  documentsApi.getStatuses = async () => renamed
  await state.refreshStatuses()
  assert.equal(state.statusOptions.at(-1).label, 'İnceleme sürüyor')
  assert.equal(state.statusLabel(code), 'İnceleme sürüyor')
  assert.equal(state.statusLabel('legacy'), 'legacy')
  assert.equal(state.maySetStatus('legacy'), false)
})

test('viewer can copy in list order but cannot submit, and selection resets between pages', async context => {
  const { state, copies, records, exports } = setup(context, 21, [])
  await flushPromises()
  state.selectedIds = [records[1].id, records[0].id]
  await state.bulkAction('copy')
  assert.deepEqual(copies, ['DOC-1\nDOC-2'])
  await state.submitBulk()
  assert.equal(records[0].status, 'active')
  await state.downloadReport()
  assert.equal(exports.length, 0)
  assert.equal(state.renderDocumentNumber(records[0]).props.to, '/documents/document-1')
  state.handlePageChange(2)
  assert.equal(state.selectedIds.length, 0)
})

test('Excel uses all filtered rows or an independently selected scope, without pagination', async context => {
  const { state, exports, downloads } = setup(context, 21, ['documents.export', 'formats.view', 'categories.view'])
  await flushPromises()
  state.categoryFilter = 4
  state.formatFilter = 'format-1'
  state.statusFilter = 'active'
  await flushPromises()
  state.handlePageChange(2)
  await flushPromises()
  state.openExport()
  await state.downloadReport()
  state.exportScope = 'category'
  state.exportCategory = 2
  await state.downloadReport()
  state.exportScope = 'format'
  state.exportFormat = null
  await state.downloadReport()
  state.exportFormat = 'format-2'
  await state.downloadReport()
  state.exportScope = 'all'
  await state.downloadReport()
  assert.deepEqual(exports, [
    { category: 4, format_id: 'format-1', status: 'active' }, { category: 2 }, { format_id: 'format-2' }, {},
  ])
  assert.equal(downloads.length, 4)
  assert.match(downloads[0], /^belgeler-.*\.xlsx$/)
})

test('failed report keeps the selection open for retry and releases the loading state', async context => {
  const { state, documentsApi, downloads, messages } = setup(context, 1, ['documents.export'])
  await flushPromises()
  documentsApi.exportDocuments = async () => { throw new Error('offline') }
  state.openExport()
  await state.downloadReport()
  assert.equal(state.exportOpen, true)
  assert.equal(state.exporting, false)
  assert.equal(downloads.length, 0)
  assert.equal(messages.at(-1)?.[0], 'error')
})

test('cancellation and other status grants are independent for single and bulk updates', async context => {
  const cancel = setup(context, 1, ['numbers.cancel'])
  const edit = setup(context, 1, ['numbers.status'])
  await flushPromises()
  await cancel.state.handleStatusChange(cancel.records[0], 'used')
  await edit.state.handleStatusChange(edit.records[0], 'cancelled')
  assert.equal(cancel.records[0].status, 'active')
  assert.equal(edit.records[0].status, 'active')
  cancel.state.selectedIds = [cancel.records[0].id]
  await cancel.state.bulkAction('status')
  assert.equal(cancel.state.bulkStatus, 'cancelled')
  await cancel.state.submitBulk()
  assert.equal(cancel.records[0].status, 'cancelled')
})

test('bulk changes move the final filtered page back and refresh after conflicts', async context => {
  const { state, documentsApi, records } = setup(context, 22)
  await flushPromises()
  state.statusFilter = 'active'
  await flushPromises()
  state.handlePageChange(2)
  await flushPromises()
  state.selectedIds = records.slice(20).map(item => item.id)
  await state.submitBulk()
  assert.equal(state.pagination.page, 1)
  assert.equal(state.pagination.itemCount, 20)
  assert.equal(state.selectedIds.length, 0)
  state.selectedIds = [records[0].id]
  documentsApi.bulkStatus = async () => { records[0].status = 'expired'; throw { response: { status: 409 } } }
  await state.submitBulk()
  assert.equal(state.pagination.itemCount, 19)
  assert.equal(state.selectedIds.length, 0)
})

test('a conflict that removes the last filtered page reloads a valid page', async context => {
  const { state, documentsApi, records } = setup(context, 21)
  await flushPromises()
  state.statusFilter = 'active'
  await flushPromises()
  state.handlePageChange(2)
  await flushPromises()
  state.selectedIds = [records[20].id]
  documentsApi.bulkStatus = async () => {
    records[20].status = 'cancelled'
    throw { response: { status: 409 } }
  }
  await state.submitBulk()
  assert.equal(state.pagination.page, 1)
  assert.equal(state.pagination.itemCount, 20)
  assert.equal(state.documents.length, 20)
  assert.equal(state.selectedIds.length, 0)
})

test('a concurrent cancellation refreshes the row after a stale status update', async context => {
  const view = setup(context)
  await flushPromises()
  const row = view.state.documents[0]
  let submitted: unknown[] = []
  view.documentsApi.updateStatus = async (...args) => {
    submitted = args
    view.records[0].status = 'cancelled'
    throw { response: { status: 409 } }
  }
  await view.state.handleStatusChange(row, 'used')
  assert.deepEqual(submitted, [row.id, 'used', '', 'active'])
  assert.equal(view.state.documents[0].status, 'cancelled')
  assert.equal(view.state.updatingStatusIds.length, 0)
})

test('changing status removes a document from the active filter and refreshes its total', async context => {
  const view = setup(context)
  await flushPromises()
  view.state.statusFilter = 'active'
  await flushPromises()
  await view.state.handleStatusChange(view.state.documents[0], 'used')
  assert.equal(view.state.documents.length, 0)
  assert.equal(view.state.pagination.itemCount, 0)
})

test('changing the final matching document on the last page moves to the preceding page', async context => {
  const view = setup(context, 21)
  await flushPromises()
  view.state.statusFilter = 'active'
  await flushPromises()
  view.state.handlePageChange(2)
  await flushPromises()
  assert.equal(view.state.documents[0].id, 'document-21')
  await view.state.handleStatusChange(view.state.documents[0], 'used')
  assert.equal(view.state.pagination.page, 1)
  assert.equal(view.state.pagination.itemCount, 20)
  assert.equal(view.state.documents.length, 20)
  assert.ok(view.state.documents.every((item: any) => item.status === 'active'))
})

test('changing status with the all filter keeps the document and total visible', async context => {
  const view = setup(context)
  await flushPromises()
  await view.state.handleStatusChange(view.state.documents[0], 'used')
  assert.equal(view.state.documents.length, 1)
  assert.equal(view.state.documents[0].status, 'used')
  assert.equal(view.state.pagination.itemCount, 1)
})

test('creator filter includes me without admin access, resets selection and scopes filtered Excel', async t => {
  const { state, requests, exports } = setup(t, 21, ['documents.export'])
  await flushPromises()
  state.handlePageChange(2)
  await flushPromises()
  state.selectedIds = ['document-21']
  await state.loadCreators()
  assert.deepEqual(Array.from(state.creatorOptions, (o: any) => o.value), [0, 7, 9, 11])
  assert.equal(state.creatorOptions[1].label, 'Ben')
  assert.notEqual(state.creatorOptions[2].label, state.creatorOptions[3].label)
  state.creatorFilter = 7
  await flushPromises()
  assert.equal(state.selectedIds.length, 0)
  assert.deepEqual(requests.at(-1), { page: 1, page_size: 20, generated_by: 7 })
  state.creatorFilter = 9
  state.statusFilter = 'active'
  await flushPromises()
  assert.equal(requests.at(-1).generated_by, 9)
  state.openExport()
  await state.downloadReport()
  assert.deepEqual(exports, [{ generated_by: 9, status: 'active' }])
})

test('filters persist per account, search expires with tab and direct links do not overwrite them', async t => {
  const local = storage()
  const session = storage()
  const permissions = ['formats.view', 'categories.view']
  const first = setup(t, 1, permissions, { local, session })
  await flushPromises()
  first.state.creatorFilter = 9
  first.state.statusFilter = 'used'
  first.state.categoryFilter = 'cat'
  first.state.formatFilter = 'format-1'
  first.state.searchQuery = 'NUM-123'
  first.state.dateFrom = '2026-12-01'
  first.state.dateTo = '2026-12-31'
  await flushPromises()
  assert.ok(![...local.values.values()].join('').includes('NUM-123'))
  const preset = {
    generated_by: 9, status: 'used', category: 'cat', format_id: 'format-1', page: 1, page_size: 20,
    date_from: '2026-12-01', date_to: '2026-12-31',
  }
  const linked = setup(t, 1, permissions, { local, session, format: 'format-2' })
  await flushPromises()
  assert.deepEqual(linked.requests[0], { format_id: 'format-2', page: 1, page_size: 20 })
  linked.route.query.format_id = undefined
  await flushPromises()
  assert.deepEqual(linked.requests.at(-1), { ...preset, search: 'NUM-123' })
  const other = setup(t, 1, permissions, { local, session, id: 42 })
  const nextTab = setup(t, 1, permissions, { local })
  await flushPromises()
  assert.deepEqual(other.requests[0], { page: 1, page_size: 20 })
  assert.deepEqual(nextTab.requests[0], preset)
  assert.equal(nextTab.state.formatFallback('format-1').label, 'FMT - Rapor')
  const limited = setup(t, 1, [], { local })
  await flushPromises()
  assert.equal(limited.state.formatFilter, null)
  assert.equal(limited.state.categoryFilter, null)
  const otherSite = setup(t, 1, permissions, { local, session, site: '/other' })
  await flushPromises()
  assert.deepEqual(otherSite.requests[0], { page: 1, page_size: 20 })
  linked.state.clearFilters()
  await flushPromises()
  assert.deepEqual(linked.requests.at(-1), { page: 1, page_size: 20 })
  assert.equal(local.values.size + session.values.size, 0)
})

test('invalid selections are dropped and clearing a direct link also clears browser preferences', async t => {
  const local = storage()
  const permissions = ['categories.view', 'formats.view']
  const first = setup(t, 1, permissions, { local })
  await flushPromises()
  first.state.creatorFilter = 7
  await flushPromises()
  const [key] = local.values.keys()
  local.setItem(key, JSON.stringify({
    formatFilter: 'removed', categoryFilter: 'deleted', statusFilter: 'retired', creatorFilter: 999,
    dateFrom: '2026-02-31', searchQuery: 'ignored',
  }))
  const restored = setup(t, 1, permissions, { local })
  await flushPromises()
  assert.deepEqual(restored.requests.at(-1), { page: 1, page_size: 20 })
  assert.equal(local.values.size, 0)
  local.setItem(key, JSON.stringify({ creatorFilter: 7 }))
  const linked = setup(t, 1, permissions, { local, format: 'format-1' })
  await flushPromises()
  linked.state.clearFilters()
  await flushPromises()
  assert.equal(linked.route.query.format_id, undefined)
  assert.equal(local.values.size, 0)
  assert.deepEqual(linked.requests.at(-1), { page: 1, page_size: 20 })
})

test('filters work without browser storage and a failed creator lookup can be retried', async t => {
  const blocked = storage()
  blocked.getItem = blocked.setItem = blocked.removeItem = () => { throw new Error('disabled') }
  const { state, requests, documentsApi, messages } = setup(t, 1, [], { local: blocked, session: blocked })
  await flushPromises()
  const getCreators = documentsApi.getCreators
  documentsApi.getCreators = async () => { throw new Error('offline') }
  await state.loadCreators()
  assert.equal(messages.at(-1)?.[0], 'error')
  state.creatorFilter = 7
  await flushPromises()
  assert.equal(requests.at(-1).generated_by, 7)
  documentsApi.getCreators = getCreators
  await state.loadCreators()
  assert.equal(state.creatorOptions.length, 4)
  state.clearFilters()
  await flushPromises()
  assert.equal(requests.at(-1).generated_by, undefined)
})
