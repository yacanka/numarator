import assert from 'node:assert/strict'
import test from 'node:test'
import { strToU8, zipSync } from 'fflate'
import { validateAttachment } from './index.ts'

const pdf = '%PDF-1.4\n%%EOF\n'
const limit = 25 * 1024 * 1024

test('accepts exactly 25 MiB, rejects empty, larger and unsafe names', async () => {
  const body = new File(['%PDF-', new Uint8Array(limit - 10), '%%EOF'], 'başvuru.PDF')
  await validateAttachment(body)
  await assert.rejects(validateAttachment(new File([body, ' '], 'başvuru.pdf')), /25 MB/)
  await assert.rejects(validateAttachment(new File([], 'boş.pdf')), /boş/)
  for (const name of ['../a.pdf', 'a\\b.pdf', 'a:b.pdf', 'a\x7f.pdf', 'a\u202e.pdf', 'a\u2069.pdf', 'x'.repeat(252) + '.pdf']) {
    await assert.rejects(validateAttachment(new File([pdf], name)), /Geçersiz dosya adı/)
  }
})

test('requires a matching signature and a PDF trailer in the last 1024 bytes', async () => {
  for (const name of ['a.exe', 'a.png', 'a.jpeg', 'a.docx', '.pdf']) {
    await assert.rejects(validateAttachment(new File([pdf], name, { type: 'application/pdf' })), /geçerli/)
  }
  for (const body of ['wrong%%EOF', '%PDF-1.4', pdf + ' '.repeat(1024)]) {
    await assert.rejects(validateAttachment(new File([body], 'rapor.pdf')), /geçerli/)
  }
})

test('Office validation checks part names, container integrity and macros without extracting files', async () => {
  const types = { '[Content_Types].xml': strToU8('<Types/>') }
  const parts = { docx: 'word/document.xml', xlsx: 'xl/workbook.xml', pptx: 'ppt/presentation.xml' }
  for (const [extension, path] of Object.entries(parts)) {
    const main = { [path]: strToU8('<main/>') }
    const entries = { ...types, ...main }
    const archive = zipSync(entries)
    const name = 'belge.' + extension
    await validateAttachment(new File([archive], name))
    const invalid = [
      zipSync(main), zipSync(types), archive.slice(0, -1), strToU8('PK\x03\x04bad'),
      zipSync({ ...entries, 'word/VbaPRoject.bin': new Uint8Array(2) }),
    ]
    for (const content of invalid) {
      await assert.rejects(validateAttachment(new File([content], name)), /geçerli/)
    }
    await assert.rejects(validateAttachment(new File([archive], extension === 'docx' ? 'a.xlsx' : 'a.docx')), /geçerli/)
  }
})

test('image dimensions are bounded before native decoding and decoded images are released', async t => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  let opened = 0
  let closed = 0
  globalThis.createImageBitmap = async () => {
    opened++
    return { close: () => { closed++ } } as ImageBitmap
  }
  t.after(() => { Reflect.deleteProperty(globalThis, 'createImageBitmap') })
  const image = new File([png], 'foto.PNG')
  await validateAttachment(image)
  const huge = Buffer.from(png)
  huge.writeUInt32BE(100_000_000, 16)
  await assert.rejects(validateAttachment(new File([huge], 'foto.png')), /geçerli/)
  const damaged = Buffer.from(png)
  damaged[42] ^= 1
  await assert.rejects(validateAttachment(new File([damaged], 'foto.png')), /geçerli/)
  await assert.rejects(validateAttachment(new File([png.slice(0, 35)], 'foto.png')), /geçerli/)
  await assert.rejects(validateAttachment(new File([png], 'foto.jpg')), /geçerli/)
  assert.equal(opened, 1)
  assert.equal(closed, 1)
  globalThis.createImageBitmap = async () => { throw new DOMException('decode', 'InvalidStateError') }
  await assert.rejects(validateAttachment(image), /geçerli/)
})
