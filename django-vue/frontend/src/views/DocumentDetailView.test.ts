import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reactive } from 'vue'
import { createVueHarness, deferred, flushPromises } from '../../test-support/vue.ts'
import { document, getStatuses } from '../../test-support/fixtures.ts'

const pdf = { name: 'form.pdf', size: 70 }

function setup(context: any, permissions: string[]) {
  const route = reactive({ params: { id: '1' } })
  const calls: string[] = []
  const documentsApi = {
    getStatuses,
    async getDocument(id: string): Promise<any> {
      calls.push('detail ' + id)
      return { data: { data: { ...document(id, 'ABC-' + id), format_total: 52 } } }
    },
  }
  const attachmentsApi = {
    async list(id: string, page: number) {
      calls.push('list ' + id + ' ' + page)
      return { data: { data: [], pagination: { total_pages: 1 } } }
    },
    async upload(id: string, item: typeof pdf) {
      calls.push('upload ' + id + ' ' + item.name)
      if (item.name === 'fail.pdf') throw Error('Connection interrupted')
    },
    async download() { calls.push('download') },
  }
  const harness = createVueHarness({
    'vue-router': { useRoute: () => route, useRouter: () => ({}) },
    '@/stores/auth': { useAuthStore: () => ({ can: (key: string) => permissions.includes(key) }) },
    '@/api/attachments': { attachmentsApi },
    '@/api/documents': { documentsApi },
  }, { AbortController })
  const mount = (path: string) => {
    const view = harness.mount(path, { documentId: '1' })
    context.after(view.unmount)
    return view
  }
  return { mount, route, calls, documentsApi, attachmentsApi, messages: harness.messages }
}

test('cancelled documents show the cancellation date without the stored reason', async context => {
  const { mount, documentsApi } = setup(context, [])
  documentsApi.getDocument = async id => ({ data: { data: {
    ...document(id, 'ABC-1'), format_total: 1, status: 'cancelled', cancelled_at: '2026-03-01T12:00:00Z',
    cancellation_reason: 'Eski gerekçe', external_reference: 'REF-1',
  } } })
  const view = mount('@/views/DocumentDetailView.vue')
  await flushPromises()
  const details = view.find('dl')!.children.map(item => item.text)
  assert.ok(details.includes('İptal'))
  assert.ok(details.includes('REF-1'))
  assert.ok(!details.includes('İptal gerekçesi'))
  assert.ok(!details.includes('Eski gerekçe'))
})

test('document detail rejects invalid routes, ignores stale responses, and hides unauthorized attachments', async context => {
  const { mount, calls, route, documentsApi } = setup(context, [])
  const first = deferred<any>()
  const detail = documentsApi.getDocument
  documentsApi.getDocument = async id => id === '1' ? first.promise : detail(id)
  const { state } = mount('@/views/DocumentDetailView.vue')
  route.params.id = '2'
  await flushPromises()
  first.resolve({ data: { data: { ...document('1', 'ABC-1'), format_total: 52 } } })
  await flushPromises()
  assert.equal(state.doc.document_number, 'ABC-2')
  route.params.id = '../other'
  await flushPromises()
  assert.equal(state.doc, null)
  assert.match(state.error, /Geçersiz/)
  assert.deepEqual(calls, ['detail 2'])
})

test('attachment list cannot submit or download with view-only grants', async context => {
  const { mount, calls } = setup(context, ['files.view'])
  const { state, find } = mount('@/components/document/DocumentAttachments.vue')
  await flushPromises()
  assert.equal(find('input'), undefined)
  await state.upload([pdf])
  await state.download({ id: 1 })
  assert.deepEqual(calls, ['list 1 1'])
})

test('multiple dropped files are checked individually and a failed upload does not block later files', async context => {
  const { mount, calls, messages } = setup(context, ['files.view', 'files.upload'])
  const { state } = mount('@/components/document/DocumentAttachments.vue')
  await flushPromises()
  state.drop({ dataTransfer: { files: [
    { ...pdf, name: 'bad.exe' }, { ...pdf, name: 'fail.pdf' }, { ...pdf, size: 26 * 1024 * 1024 }, pdf,
  ] } })
  await flushPromises()
  assert.deepEqual(calls, ['list 1 1', 'upload 1 fail.pdf', 'upload 1 form.pdf', 'list 1 1'])
  assert.equal(state.failures.length, 3)
  assert.equal(state.uploading, '')
  assert.equal(messages[0][0], 'success')
})

test('historical document distinguishes its date and importer from generation', async t => {
  const { mount, documentsApi } = setup(t, [])
  documentsApi.getDocument = async id => ({ data: { data: {
    ...document(id, '00042'), format_total: 1, is_historical: true, generated_by: null, sequence_value: null,
    generated_at: '2021-03-05T09:00:00Z', imported_by_username: 'operator',
    imported_at: '2026-03-01T12:00:00Z',
  } } })
  const view = mount('@/views/DocumentDetailView.vue')
  await flushPromises()
  const details = view.find('dl')!.children.map(item => item.text)
  assert.ok(details.includes('Geçmiş belge'))
  assert.ok(details.includes('05.03.2021'))
  assert.ok(details.includes('Aktaran') && details.includes('operator'))
  assert.ok(!details.includes('Sıra numarası') && !details.includes('Oluşturan'))
})
