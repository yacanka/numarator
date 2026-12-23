import assert from 'node:assert/strict'
import test from 'node:test'
import { Worker as NodeWorker } from 'node:worker_threads'
import { strFromU8, unzipSync } from 'fflate'
import { exportWorkbook, type ExportRow, validateAttachment } from './index.ts'
import { Workbook } from './workbook.ts'
import { createDemo } from '../demo/seed.ts'
import { report, history } from '../domain/queries.ts'
import { saveStatus, statusList } from '../domain/statuses.ts'
import { issue, setStatus } from '../domain/documents.ts'
import { saveFormat } from '../domain/catalog.ts'

const now = new Date('2026-03-01T21:00:00Z')
const record: ExportRow = {
  document_number: '000123', category_name: 'Satış', format_code: 'ORDER', format_name: 'Sipariş',
  sequence_value: 123, status: 'active', generated_by_username: null, generated_at: now.toISOString(),
  used_at: null, cancelled_at: null, external_reference: '=2+2',
}

async function unpack(blob: Blob) {
  const archive = unzipSync(new Uint8Array(await blob.arrayBuffer()))
  return (part: string) => strFromU8(archive['xl/' + part + '.xml'])
}

// Run the same worker module as Vite, adapting the browser messaging API to Node.
class BrowserWorker {
  worker: NodeWorker
  onmessage?: (message: { data: unknown }) => void
  onerror?: (error: Error) => void

  constructor(url: URL) {
    const bridge = `
      import { parentPort } from 'node:worker_threads'
      globalThis.self = globalThis
      globalThis.postMessage = result => parentPort.postMessage(result)
      await import(${JSON.stringify(url.href)})
      parentPort.on('message', data => onmessage({ data }))
    `
    this.worker = new NodeWorker(new URL('data:text/javascript,' + encodeURIComponent(bridge)))
    this.worker.on('message', data => this.onmessage?.({ data }))
    this.worker.on('error', error => this.onerror?.(error))
  }

  postMessage(data: unknown) { this.worker.postMessage(data) }
  terminate() { return this.worker.terminate() }
}

test.before(() => { globalThis.Worker = BrowserWorker as unknown as typeof Worker })
test.after(() => { Reflect.deleteProperty(globalThis, 'Worker') })

test('export consumes all pages, formats local dates and preserves literal values', async () => {
  const filters = { page: 3, page_size: 1, category: 2, format_id: 'id', search: '<&>', status: 'used' }
  async function* rows() {
    yield new Proxy(record, {})
    yield { ...record, status: 'used' as const, generated_by_username: 'i:0#.w|DOMAIN\\member', sequence_value: '10000000000000001',
      document_name: '=SUM(1,2)', revision_number: 3,
      document_number: '=2+2', format_name: 'X\x08Y😀', external_reference: '</t><f>1</f>' }
    for (let i = 0; i < 520; i++) yield { ...record, document_number: 'RPT-' + i }
  }
  const file = await exportWorkbook(rows(), filters, new AbortController().signal, now)
  assert.equal(file.type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  await validateAttachment(new File([file], 'rapor.xlsx'))
  const xml = await unpack(file)
  const sheet = xml('worksheets/sheet1')
  assert.match(sheet, /topLeftCell="B5"/)
  assert.match(sheet, /<autoFilter ref="A4:P526"/)
  assert.match(sheet, /<mergeCell ref="A1:P1"/)
  assert.match(sheet, /Belge adı.*Revizyon/)
  assert.match(sheet, /r="O6"[^>]*t="inlineStr"[^<]*<is><t[^>]*>=SUM\(1,2\)</)
  assert.match(sheet, /r="P5"[^>]*><v>1<\/v>/)
  assert.match(sheet, /r="P6"[^>]*><v>3<\/v>/)
  assert.match(sheet, />02\.03\.2026 00:00</)
  assert.doesNotMatch(sheet, /Europe\/Istanbul|DOMAIN/)
  assert.match(sheet, /r="G6"[^>]*t="inlineStr"[^<]*<is><t[^>]*>member</)
  assert.match(sheet, /Format = ORDER   •   Kategori = Satış   •   Durum = Kullanıldı   •   Arama = &lt;&amp;&gt;/)
  assert.match(sheet, /r="A5"[^>]*t="inlineStr"[^<]*<is><t[^>]*>000123</)
  assert.match(sheet, /r="A6"[^>]*t="inlineStr"[^<]*<is><t[^>]*>=2\+2</)
  assert.match(sheet, /r="F5"[^>]*><v>123<\/v>/)
  assert.match(sheet, /r="F6"[^>]*t="inlineStr"[^<]*<is><t[^>]*>10000000000000001</)
  assert.match(sheet, /r="G5"[^>]*\/>/)
  assert.match(sheet, /r="H5"[^>]*><v>46083<\/v>/)
  assert.match(sheet, /XY😀/)
  assert.match(sheet, /r="K6"[^>]*t="inlineStr"[^<]*<is><t[^>]*>&lt;\/t&gt;&lt;f&gt;1&lt;\/f&gt;/)
  assert.doesNotMatch(sheet, /<f[ >]/)
  assert.match(sheet, /RPT-519/)
  assert.notEqual(sheet.match(/r="E5" s="(\d+)"/)?.[1], sheet.match(/r="E6" s="(\d+)"/)?.[1])
  assert.match(xml('styles'), /dd\.mm\.yyyy hh:mm:ss/)
})

test('empty result creates a valid sheet with labels and an empty filter', async () => {
  const xml = await unpack(await exportWorkbook([], { format_id: 'original' }, new AbortController().signal, now))
  const sheet = xml('worksheets/sheet1')
  assert.match(sheet, /Format = original/)
  assert.match(sheet, /<autoFilter ref="A4:P4"/)
  assert.doesNotMatch(sheet, /<row r="5"/)
})

test('cancellation date is exported without the stored reason', async () => {
  const row = { ...record, status: 'cancelled', cancelled_at: now.toISOString(), cancellation_reason: 'Eski gerekçe' }
  const xml = await unpack(await exportWorkbook([row], {}, new AbortController().signal, now))
  const sheet = xml('worksheets/sheet1')
  assert.match(sheet, /r="J4"[^>]*><is><t[^>]*>İptal</)
  assert.match(sheet, /r="J5"[^>]*><v>46083<\/v>/)
  assert.match(sheet, /r="K4"[^>]*><is><t[^>]*>Dış referans</)
  assert.doesNotMatch(sheet, /İptal gerekçesi|Eski gerekçe|r="Q\d+"/)
})

test('workbook and empty filter summaries use the published status names and colors', async () => {
  const s = await createDemo()
  const signal = new AbortController().signal
  const [active] = await statusList(s)
  await saveStatus(s, active.code, { ...active, name: 'Açık', color: '#654321' })
  const custom = await saveStatus(s, undefined, { name: '=Özel & <değer>', color: '#123456' })
  await setStatus(s, [(await history(s)).data[0]], custom.code)
  const file = await unpack(await report(s, {}, signal))
  const sheet = file('worksheets/sheet1')
  assert.match(sheet, /Açık/)
  assert.match(sheet, /=Özel &amp; &lt;değer&gt;/)
  assert.doesNotMatch(sheet, /<f[ >]/)
  assert.match(file('styles'), /FF123456/)
  assert.match(file('styles'), /FF654321/)
  const empty = await unpack(await report(s, {status: custom.code, search: 'MISSING'}, signal))
  assert.match(empty('worksheets/sheet1'), /Durum = =Özel &amp; &lt;değer&gt;/)
})

test('rollover repeats the filter summary and header without dropping rows', async () => {
  const book = new Workbook({ category: 42 }, now, 2)
  book.append([record, { ...record, document_number: 'second' }])
  book.append([{ ...record, category_name: null, document_number: 'third' }])
  const xml = await unpack(book.finish())
  assert.match(xml('workbook'), /name="Belgeler 2"/)
  assert.match(xml('worksheets/sheet1'), /second.*A4:P6/s)
  assert.match(xml('worksheets/sheet2'), /Kategori = Satış.*Belge numarası.*third.*A4:P5/s)
})

test('select codes intersect before paging and filtered reports include every matching row', async () => {
  const s = await createDemo()
  const options = [{ code: 'A', label: 'Satış' }, { code: 'AA', label: 'Depo' }]
  const format = await saveFormat(s, 'create', undefined, {
    code: 'TEST', name: 'Test', status: 'active', segments_config: [
      { type: 'select', order: 0, config: { key: 'unit__code', options } },
      { type: 'select', order: 1, config: { key: 'contains', options } },
      { type: 'sequence', order: 2, config: {} },
    ],
  })
  const context_data = { unit__code: 'A', contains: 'A' }
  const [first] = await issue(s, format!.id, { context_data, count: 2 })
  await issue(s, format!.id, { context_data: { ...context_data, unit__code: 'AA' } })
  await issue(s, format!.id, { context_data: { ...context_data, contains: 'AA' } })
  const filters = { format_id: format!.id, segment_filters: JSON.stringify(context_data), page_size: 1, page: 2 }
  const result = await history(s, filters)
  assert.equal(result.pagination.count, 2)
  assert.deepEqual(result.data.map(doc => doc.document_number), [first.document_number])
  const xml = await unpack(await report(s, filters, new AbortController().signal))
  const sheet = xml('worksheets/sheet1')
  assert.match(sheet, /unit__code = A   •   contains = A/)
  assert.match(sheet, /<autoFilter ref="A4:P6"/)
  assert.equal((await history(s, { ...filters, page: 1, status: 'used' })).pagination.count, 0)
  for (const invalid of ['{', '[]', '{"note":"A"}', '{"contains":1}', '{"contains":"B"}']) {
    await assert.rejects(history(s, { ...filters, segment_filters: invalid }), { status: 400 })
  }
  await assert.rejects(history(s, { segment_filters: filters.segment_filters }), { status: 400 })
  await assert.rejects(history(s, filters, undefined, []), { status: 400 })
  const restricted = { ...s, user: { ...s.user, is_staff: false, permissions: ['documents.view', 'documents.export'] } }
  await assert.rejects(history(restricted, filters), { status: 403 })
  await assert.rejects(report(restricted, filters, new AbortController().signal), { status: 403 })
})

test('aborted and failed producers never return a partial workbook', async () => {
  const controller = new AbortController()
  function* cancelled() {
    yield record
    controller.abort()
    yield record
    assert.fail('reader continued after abort')
  }
  await assert.rejects(exportWorkbook(cancelled(), {}, controller.signal, now), { name: 'AbortError' })
  await assert.rejects(exportWorkbook([], {}, controller.signal, now), { name: 'AbortError' })
  async function* failed() {
    yield record
    throw new Error('page failed')
  }
  await assert.rejects(exportWorkbook(failed(), {}, new AbortController().signal, now), /page failed/)
})

test('historical exports preserve date and number and identify only the importer', async () => {
  const row = { ...record, sequence_value: null, is_historical: true, imported_by_username: 'DOMAIN\\admin',
    imported_at: now.toISOString(), generated_at: '2026-03-02T09:00:00Z' }
  const xml = await unpack(await exportWorkbook([row, record], {}, new AbortController().signal, now))
  const sheet = xml('worksheets/sheet1')
  assert.match(sheet, /r="A5"[^>]*><is><t[^>]*>000123</)
  assert.match(sheet, /r="F5"[^>]*\/><c r="G5"[^>]*\/>/)
  assert.match(sheet, /r="H5"[^>]*><v>46083<\/v>/)
  assert.match(sheet, /r="L5"[^>]*><is><t[^>]*>Geçmiş belge</)
  assert.match(sheet, /r="M5"[^>]*><is><t[^>]*>admin</)
  assert.match(sheet, /r="N5"[^>]*><v>46083<\/v>/)
  assert.match(sheet, /r="L6"[^>]*><is><t[^>]*>Üretim</)
  assert.doesNotMatch(sheet, />null<|DOMAIN/)
})
