import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPinia } from 'pinia'
import { createVueHarness, flushPromises } from '../../test-support/vue.ts'
import { format } from '../../test-support/fixtures.ts'

function setup(context: any, file: string, count = 101) {
  const formats = Array.from({ length: count }, (_, index) => format(`format-${index + 1}`, `FORMAT_${index + 1}`))
  const pages: number[] = []
  const apiClient = {
    async post(url: string, data?: { favorite: boolean }) {
      const target = formats.findIndex(f => url === `/formats/${f.id}/favorite/`)
      if (target >= 0 && data) {
        if (target === 1) throw new Error('offline')
        const [format] = formats.splice(target, 1)
        Object.assign(format, { is_favorite: data.favorite })
        if (data.favorite) formats.unshift(format)
        else formats.push(format)
        return { data: { data: { is_favorite: data.favorite } } }
      }
      const row = formats.find(f => url === `/formats/${f.id}/deactivate/`)
      if (!row) throw new Error('Unknown action')
      row.status = 'deprecated'
    },
    async delete() { throw new Error('Deletion failed') },
    async get(url: string, config: any = {}) {
      if (url === '/categories/') return { data: { success: true, data: [] } }
      const source = url === '/formats/'
        ? formats.filter(f => f.code.includes(config.params?.search || '') &&
            (!config.params?.status || config.params.status === f.status))
        : []
      if (url === '/formats/') {
        if (file.endsWith('ProductionView.vue')) assert.equal(config.params.production, 1)
        pages.push(config.params.page)
      }
      const page = config.params?.page || 1
      const pageSize = Math.min(config.params?.page_size || 20, 100)
      if (page > Math.max(1, Math.ceil(source.length / pageSize))) throw { response: { status: 404 } }
      return { data: {
        success: true, data: source.slice((page - 1) * pageSize, page * pageSize),
        pagination: { count: source.length, current_page: page, page_size: pageSize,
          total_pages: Math.max(1, Math.ceil(source.length / pageSize)), next: null, previous: null },
      } }
    },
  }
  const harness = createVueHarness({
    '@/components/document/HistoricalImport.vue': {},
    '@/host': { applicationRoot: () => null },
    '@/stores/auth': { useAuthStore: () => ({
      can: (grant: string) => ['formats.view', 'formats.activate', 'formats.delete', 'categories.view', 'numbers.generate'].includes(grant),
    }) },
    '@/api/client': { apiClient }, './client': { apiClient },
    '@/api/attachments': { attachmentsApi: {} },
    'vue-router': { RouterLink: 'a', useRouter: () => ({ push() {} }), useRoute: () => ({ query: {} }) },
  })
  const view = harness.mount(file, {}, [createPinia()])
  context.after(view.unmount)
  return { ...view, formats, pages, messages: harness.messages }
}

test('management cards identify the category and handle uncategorized formats', async context => {
  const view = setup(context, '@/views/FormatsView.vue', 1)
  await flushPromises()
  assert.equal(view.find('small')?.text, 'Kategorisiz')
  Object.assign(view.formats[0], { category_name: 'Arşiv', category_color: '#123456' })
  await view.state.handleGenerated()
  assert.equal(view.find('small')?.text, 'Arşiv')
  assert.equal(view.find('i')?.props.style.backgroundColor, '#123456')
})

test('favorite on the second batch moves to the front without opening the wizard', async context => {
  const view = setup(context, '@/views/ProductionView.vue', 101)
  await flushPromises()
  await view.state.changePage(6)
  assert.equal(view.state.visible[0].id, 'format-101')
  view.find('button')!.props.onClick({ currentTarget: {} })
  await flushPromises()
  assert.equal(view.state.selected, null)
  assert.equal(view.state.page, 1)
  assert.equal(view.state.visible[0].id, 'format-101')
  assert.equal(view.find('button')!.props['aria-pressed'], true)
  await view.state.toggleFavorite(view.state.visible[1], {})
  assert.equal(view.messages.at(-1)?.[0], 'error')
  assert.equal(view.state.visible[0].id, 'format-101')
  await view.state.toggleFavorite(view.state.visible[0], {})
  assert.equal(view.state.visible[0].id, 'format-1')
  assert.deepEqual(view.pages, [1, 2, 1, 1])
})

test('production pages keep the active filter when paging, searching and returning from a format', async context => {
  const view = setup(context, '@/views/ProductionView.vue', 202)
  await flushPromises()
  view.formats[200].status = 'draft'
  view.state.changePage(11)
  await flushPromises()
  assert.equal(view.state.visible.map((item: any) => item.id).join(','), 'format-202')
  view.state.query = 'FORMAT_20'
  await new Promise(resolve => setTimeout(resolve, 350))
  assert.equal(view.state.page, 1)
  assert.equal(view.state.visible.map((item: any) => item.id).join(','), 'format-20,format-200,format-202')
  view.state.showCatalog()
  await flushPromises()
  assert.equal(view.state.total, 3)
  assert.deepEqual(view.pages, [1, 3, 1, 1])
})

test('removing the last matching format returns to the previous valid batch', async context => {
  const view = setup(context, '@/views/FormatsView.vue', 201)
  await flushPromises()
  view.state.statusFilter = 'active'
  await new Promise(resolve => setTimeout(resolve, 350))
  view.state.changePage(11)
  await flushPromises()
  assert.equal(view.state.visibleFormats[0].id, 'format-201')
  await view.state.handleFormatAction('deactivate', view.state.visibleFormats[0])
  await flushPromises()
  assert.equal(view.state.resultCount, 200)
  assert.equal(view.state.page, 10)
  assert.equal(view.state.visibleFormats.at(-1).id, 'format-200')
  assert.deepEqual(view.pages, [1, 1, 3, 2])
  assert.equal(view.messages.some(([kind]) => kind === 'error'), false)
})

test('a failed delete leaves the current batch and page intact', async context => {
  const view = setup(context, '@/views/FormatsView.vue', 201)
  await flushPromises()
  view.state.changePage(11)
  await flushPromises()
  await view.state.handleFormatAction('delete', view.state.visibleFormats[0])
  assert.equal(view.state.page, 11)
  assert.equal(view.state.visibleFormats[0].id, 'format-201')
  assert.deepEqual(view.pages, [1, 3])
  assert.equal(view.messages.at(-1)?.[0], 'error')
})

test('reopening a remote selector clears a previous search and preserves scoped filters', async context => {
  const view = setup(context, '@/views/DocumentsView.vue', 501)
  await flushPromises()
  await view.state.load({ search: 'FORMAT_501', status: 'active' })
  assert.equal(view.state.formatOptions.length, 1)
  view.formats[0].status = 'deprecated'
  await view.state.openFormatMenu(true)
  assert.equal(view.state.formatOptions.length, 100)
  assert.equal(view.state.formatOptions[0].value, 'format-2')
  await view.state.openFormatMenu(true)
  assert.deepEqual(view.pages, [1, 1, 1])
})

test('format management searches formats beyond the API first page and refreshes the full collection', async context => {
  const view = setup(context, '@/views/FormatsView.vue')
  await flushPromises()
  assert.equal(view.state.filteredFormats.length, 101)
  view.state.searchQuery = 'FORMAT_101'
  assert.equal(view.state.filteredFormats.length, 1)
  assert.equal(view.state.filteredFormats[0].id, 'format-101')
  view.formats.push(format('format-102', 'FORMAT_102'))
  await view.state.handleGenerated()
  view.state.searchQuery = 'FORMAT_102'
  assert.equal(view.state.filteredFormats[0].id, 'format-102')
})

test('large format collections load a bounded page and search across the entire catalog', async context => {
  const view = setup(context, '@/views/FormatsView.vue', 501)
  await flushPromises()
  assert.deepEqual(view.pages, [1])
  view.state.changePage(6)
  await flushPromises()
  assert.equal(view.state.visibleFormats[0].id, 'format-101')
  view.state.searchQuery = 'FORMAT_501'
  await new Promise(resolve => setTimeout(resolve, 350))
  await flushPromises()
  assert.equal(view.state.visibleFormats[0].id, 'format-501')
  assert.deepEqual(view.pages, [1, 2, 1])
})

test('a refresh that crosses the local catalog limit preserves the current filter', async context => {
  const view = setup(context, '@/views/FormatsView.vue', 200)
  await flushPromises()
  view.state.searchQuery = 'FORMAT_199'
  await flushPromises()
  assert.equal(view.state.visibleFormats[0].id, 'format-199')
  view.formats.push(format('format-201', 'FORMAT_201'))
  await view.state.handleGenerated()
  assert.equal(view.state.resultCount, 1)
  assert.equal(view.state.visibleFormats[0].id, 'format-199')
})

test('large document format selectors load the next page on demand', async context => {
  const view = setup(context, '@/views/DocumentsView.vue', 501)
  await flushPromises()
  assert.deepEqual(view.pages, [1])
  await view.state.scrollFormats({ target: { scrollTop: 800, clientHeight: 200, scrollHeight: 1000 } })
  assert.equal(view.state.formatOptions.length, 200)
  assert.deepEqual(view.pages, [1, 2])
})

test('document filter contains formats beyond the API first page', async context => {
  const view = setup(context, '@/views/DocumentsView.vue')
  await flushPromises()
  assert.equal(view.state.formatOptions.length, 101)
  assert.ok(view.state.formatOptions.some((option: any) => option.value === 'format-101'))
})
