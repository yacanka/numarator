import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createVueHarness, flushPromises } from '../../test-support/vue.ts'
import { document, getStatuses } from '../../test-support/fixtures.ts'

function setup(context: any, count = 1, permissions: string[] = ['numbers.status', 'numbers.cancel']) {
  const records = Array.from({ length: count }, (_, index) => document(`document-${index + 1}`, `DOC-${index + 1}`))
  const exports: unknown[] = []
  const downloads: string[] = []
  const documentsApi = {
    getStatuses,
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
    '@/stores/auth': { useAuthStore: () => ({ can: (code: string) => permissions.includes(code) }) },
    'vue-router': { useRoute: () => ({ query: {} }), RouterLink: 'a' },
    '@/api/formats': { formatsApi: { getFormats: async () => ({
      data: { data: [], pagination: { count: 0, total_pages: 1 } },
    }) } },
    '@/api/documents': { documentsApi },
    '@/stores/formats': { useFormatsStore: () => ({
      formats: [], categories: [], fetchCategories: async () => {}, fetchAllFormats: async () => {},
    }) },
  }, {
    navigator: { clipboard: { writeText: async (text: string) => copies.push(text) } },
    document: { createElement: () => ({ download: '', click() { downloads.push(this.download) } }) },
    AbortController,
  })
  const copies: string[] = []
  const view = harness.mount('@/views/DocumentsView.vue')
  context.after(view.unmount)
  return { ...view, documentsApi, records, copies, exports, downloads, messages: harness.messages }
}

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
