import { Zip, ZipDeflate, strToU8 } from 'fflate'
import type { ExportRow, ReportStatus } from './index.ts'
import { systemStatuses } from '../domain/statusDefinitions.ts'

const xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const sheetNS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const relNS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const packageNS = 'http://schemas.openxmlformats.org/package/2006'
const columns = [
  ['Belge numarası', 32], ['Kategori', 22], ['Format kodu', 18], ['Format adı', 27],
  ['Durum', 19], ['Sıra', 14], ['Oluşturan', 22], ['Oluşturulma', 23],
  ['Kullanım', 23], ['İptal', 23], ['Dış referans', 27],
  ['Kaynak', 19], ['Aktaran', 22], ['Aktarım tarihi', 23],
  ['Belge adı', 32], ['Revizyon', 14],
] as const
const lastColumn = String.fromCharCode(65 + columns.length - 1)

const styles = {
  title: { fill: '142F4C', color: 'FFFFFF', bold: true, size: 17 },
  subtitle: { fill: '142F4C', color: 'BCE1EE' },
  filters: { fill: 'E6F2F6', color: '1C4757' },
  heading: { fill: '106B76', color: 'FFFFFF', bold: true },
  odd: { fill: 'FFFFFF', color: '18344E' },
  even: { fill: 'F1F6FA', color: '18344E' },
}
const styleIds = Object.fromEntries([...Object.keys(styles), 'oddDate', 'evenDate', 'oddDay', 'evenDay'].map((name, i) => [name, i + 1]))
type StatusStyles = Map<string, { label: string; style: number }>

function foreground(fill: string) {
  const [r, g, b] = [0, 2, 4].map(i => {
    const c = parseInt(fill.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '000000' : 'FFFFFF'
}

function styleSheet(definitions: readonly ReportStatus[]) {
  const statuses: StatusStyles = new Map()
  const fonts = ['<font><sz val="11"/><name val="Calibri"/></font>']
  const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>']
  const formats = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>']
  function add(style: { fill: string; color: string; size?: number; bold?: boolean }, center = false) {
    const bold = center || style.bold
    const size = style.size ?? 11
    fonts.push(`<font>${bold ? '<b/>' : ''}<sz val="${size}"/><color rgb="FF${style.color}"/><name val="Calibri"/></font>`)
    fills.push(`<fill><patternFill patternType="solid"><fgColor rgb="FF${style.fill}"/></patternFill></fill>`)
    const align = center ? 'horizontal="center"' : 'horizontal="left" indent="1"'
    formats.push(`<xf numFmtId="0" fontId="${fonts.length - 1}" fillId="${fills.length - 1}" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment ${align} vertical="center"/></xf>`)
  }
  for (const style of Object.values(styles)) add(style)
  for (const name of ['odd', 'even']) {
    formats.push(formats[styleIds[name]].replace('numFmtId="0"', 'numFmtId="164" applyNumberFormat="1"'))
  }
  for (const name of ['odd', 'even']) {
    formats.push(formats[styleIds[name]].replace('numFmtId="0"', 'numFmtId="165" applyNumberFormat="1"'))
  }
  for (const { code, color, name } of definitions) {
    if (!/^#[a-f0-9]{6}$/i.test(color)) throw new Error('Geçersiz durum rengi.')
    const fill = color.slice(1).toUpperCase()
    statuses.set(code, { label: name, style: formats.length })
    add({ fill, color: foreground(fill) }, true)
  }
  const xml = `<styleSheet xmlns="${sheetNS}">
    <numFmts count="2"><numFmt numFmtId="164" formatCode="dd.mm.yyyy hh:mm:ss"/>
      <numFmt numFmtId="165" formatCode="dd.mm.yyyy"/></numFmts>
    <fonts count="${fonts.length}">${fonts.join('')}</fonts>
    <fills count="${fills.length}">${fills.join('')}</fills>
    <borders count="1"><border/></borders>
    <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
    <cellXfs count="${formats.length}">${formats.join('')}</cellXfs>
    <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
  </styleSheet>`
  return { statuses, xml }
}

const zone = 'Europe/Istanbul'
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

// Excel stores a local wall time as a fractional day with a fictitious
// 29 February 1900. The source timestamps include offsets or UTC Z.
function serialDate(value: string | null) {
  if (!value) return null
  const instant = new Date(value)
  const [day, month, year, hour, minute, second] = clock.format(instant).split(/\D+/).map(Number)
  const days = Date.UTC(year, month - 1, day, hour, minute, second, instant.getUTCMilliseconds()) / 86_400_000 + 25569
  return days < 61 ? days - 1 : days
}

function filterSummary(filters: Record<string, unknown>, statuses: StatusStyles, first?: ExportRow) {
  const status = filters.status as ExportRow['status']
  const values = [
    ['Format', filters.format_id && (first?.format_code ?? filters.format_id)],
    ['Kategori', filters.category && (first?.category_name ?? filters.category)],
    ['Durum', statuses.get(status)?.label ?? status],
    ['Arama', filters.search], ['Başlangıç', filters.date_from],
    ['Bitiş', filters.date_to], ['Kullanıcı No', filters.generated_by],
    ...Object.entries(JSON.parse(String(filters.segment_filters || '{}'))),
  ]
  return values.filter(([, value]) => value).map(([key, value]) => `${key} = ${value}`).join('   •   ') || 'Tüm belgeler'
}

function escapeText(value: string) {
  return value.slice(0, 32767)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uD800-\uDFFF\uFFFE\uFFFF]/gu, '')
    .replace(/_x[0-9a-f]{4}_/gi, '_x005F$&')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;')
}

function cell(ref: string, style: string | number, value: string | number | null) {
  const start = `<c r="${ref}" s="${typeof style === 'number' ? style : styleIds[style]}"`
  if (value == null || value === '') return `${start}/>`
  if (typeof value === 'number') return `${start}><v>${value}</v></c>`
  // Explicit inline strings prevent formula execution and preserve leading zeros.
  return `${start} t="inlineStr"><is><t xml:space="preserve">${escapeText(value)}</t></is></c>`
}

function documentRow(doc: ExportRow, row: number, statuses: StatusStyles) {
  const status = statuses.get(doc.status)
  const style = row % 2 ? 'odd' : 'even'
  const dateStyle = style + 'Date'
  const sequence = String(doc.sequence_value ?? '')
  const generated = serialDate(doc.generated_at)
  return `<row r="${row}">` +
    cell('A' + row, style, doc.document_number) +
    cell('B' + row, style, doc.category_name) +
    cell('C' + row, style, doc.format_code) +
    cell('D' + row, style, doc.format_name) +
    cell('E' + row, status?.style ?? style, status?.label ?? doc.status) +
    cell('F' + row, style, /^(0|[1-9]\d{0,14})$/.test(sequence) ? Number(sequence) : sequence) +
    cell('G' + row, style, doc.generated_by_username) +
    cell('H' + row, doc.is_historical ? style + 'Day' : dateStyle,
      doc.is_historical && generated !== null ? Math.floor(generated) : generated) +
    cell('I' + row, dateStyle, serialDate(doc.used_at)) +
    cell('J' + row, dateStyle, serialDate(doc.cancelled_at)) +
    cell('K' + row, style, doc.external_reference) +
    cell('L' + row, style, doc.is_historical ? 'Geçmiş belge' : 'Üretim') +
    cell('M' + row, style, doc.imported_by_username ?? null) +
    cell('N' + row, dateStyle, serialDate(doc.imported_at ?? null)) +
    cell('O' + row, style, doc.document_name ?? '') +
    cell('P' + row, style, doc.revision_number ?? 1) + '</row>'
}

function header(now: Date, summary: string) {
  const [day, month, year, hour, minute] = clock.format(now).split(/\D+/)
  const subtitle = `${day}.${month}.${year} ${hour}:${minute}`
  const widths = columns.map(([, width], i) => `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`)
  const headings = columns.map(([label], i) => cell(String.fromCharCode(65 + i) + '4', 'heading', label))
  return `<worksheet xmlns="${sheetNS}">
    <sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
    <sheetViews><sheetView showGridLines="0" workbookViewId="0">
      <pane xSplit="1" ySplit="4" topLeftCell="B5" activePane="bottomRight" state="frozen"/>
      <selection pane="topRight" activeCell="B1" sqref="B1"/>
      <selection pane="bottomLeft" activeCell="A5" sqref="A5"/>
      <selection pane="bottomRight" activeCell="B5" sqref="B5"/>
    </sheetView></sheetViews>
    <sheetFormatPr defaultRowHeight="21"/>
    <cols>${widths.join('')}</cols>
    <sheetData>
    <row r="1" ht="34" customHeight="1">${cell('A1', 'title', 'Numaratör   /   Belge raporu')}</row>
    <row r="2" ht="23" customHeight="1">${cell('A2', 'subtitle', subtitle)}</row>
    <row r="3" ht="26" customHeight="1">${cell('A3', 'filters', summary)}</row>
    <row r="4" ht="25" customHeight="1">${headings.join('')}</row>`
}

function footer(last: number) {
  return `</sheetData>
    <autoFilter ref="A4:${lastColumn}${last}"/>
    <mergeCells count="3"><mergeCell ref="A1:${lastColumn}1"/><mergeCell ref="A2:${lastColumn}2"/><mergeCell ref="A3:${lastColumn}3"/></mergeCells>
    <pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>
  </worksheet>`
}

function manifest(count: number, styleXml: string) {
  const names = Array.from({ length: count }, (_, i) => i ? `Belgeler ${i + 1}` : 'Belgeler')
  const sheets = names.map((name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="sheet${i + 1}"/>`)
  const titles = names.map((name, i) => `<definedName name="_xlnm.Print_Titles" localSheetId="${i}">'${name}'!$1:$4</definedName>`)
  const types = names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
  const refs = names.map((_, i) => `<Relationship Id="sheet${i + 1}" Type="${relNS}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
  return {
    '[Content_Types].xml': `<Types xmlns="${packageNS}/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${xlsx}.main+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
      ${types.join('')}</Types>`,
    '_rels/.rels': `<Relationships xmlns="${packageNS}/relationships">
      <Relationship Id="workbook" Type="${relNS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${sheetNS}" xmlns:r="${relNS}">
      <bookViews><workbookView/></bookViews><sheets>${sheets.join('')}</sheets>
      <definedNames>${titles.join('')}</definedNames></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${packageNS}/relationships">
      <Relationship Id="styles" Type="${relNS}/styles" Target="styles.xml"/>${refs.join('')}</Relationships>`,
    'xl/styles.xml': styleXml,
  }
}

/** Stream worksheet XML directly into ZIP. Only compressed output survives a batch. */
export class Workbook {
  private parts: BlobPart[] = []
  private bytes = 0
  private zip = new Zip((error, chunk) => {
    if (error) throw error
    this.bytes += chunk.length
    if (this.bytes >= 2 ** 32) throw new Error('Excel raporu ZIP boyut sınırını aşıyor.')
    this.parts.push(chunk)
  })
  private sheet!: ZipDeflate
  private sheets = 0
  private row = 4
  private start = ''
  private filters: Record<string, unknown>
  private now: Date
  private maxRows: number
  private styles: ReturnType<typeof styleSheet>

  constructor(filters: Record<string, unknown>, now: Date, maxRows = 1_048_576 - 4,
    definitions: readonly ReportStatus[] = systemStatuses) {
    this.filters = filters
    this.now = now
    this.maxRows = maxRows
    this.styles = styleSheet(definitions)
  }

  private open(first?: ExportRow) {
    if (!this.start) this.start = header(this.now, filterSummary(this.filters, this.styles.statuses, first))
    this.sheet = new ZipDeflate(`xl/worksheets/sheet${++this.sheets}.xml`, { level: 1 })
    this.zip.add(this.sheet)
    this.sheet.push(strToU8(this.start))
    this.row = 4
  }

  append(rows: ExportRow[]) {
    if (!this.sheets) this.open(rows[0])
    let xml = ''
    for (const doc of rows) {
      // ZIP32 stores uncompressed sizes in four bytes. Leave space for the
      // buffered XML and final row even for very long text values.
      if (this.row === this.maxRows + 4 || this.sheet.size >= 2 ** 32 - 8 * 1024 * 1024) {
        this.sheet.push(strToU8(xml + footer(this.row)), true)
        this.open()
        xml = ''
      }
      xml += documentRow(doc, ++this.row, this.styles.statuses)
      if (xml.length >= 262144) {
        this.sheet.push(strToU8(xml))
        xml = ''
      }
    }
    if (xml) this.sheet.push(strToU8(xml))
  }

  finish(): Blob {
    if (!this.sheets) this.open()
    this.sheet.push(strToU8(footer(this.row)), true)
    for (const [name, xml] of Object.entries(manifest(this.sheets, this.styles.xml))) {
      const part = new ZipDeflate(name)
      this.zip.add(part)
      part.push(strToU8(xml), true)
    }
    this.zip.end()
    return new Blob(this.parts, { type: xlsx })
  }
}
