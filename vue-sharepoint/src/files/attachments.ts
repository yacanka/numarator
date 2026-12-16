const officeParts = new Map([
  ['docx', 'word/document.xml'],
  ['xlsx', 'xl/workbook.xml'],
  ['pptx', 'ppt/presentation.xml'],
])
const invalidFile = 'PDF, DOCX, XLSX, PPTX, JPG veya PNG biçiminde geçerli bir dosya seçin.'
const decoder = new TextDecoder()
const maxImagePixels = 89_478_485 // Same limit as Pillow's DecompressionBombWarning.

async function validPdf(file: File) {
  return await file.slice(0, 5).text() === '%PDF-' && (await file.slice(-1024).text()).includes('%%EOF')
}

// Read names from the central directory only. Do not decompress untrusted ZIP
// entries or allocate buffers based on their declared uncompressed sizes.
function validOffice(bytes: Uint8Array, required: string) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u16 = (offset: number) => view.getUint16(offset, true)
  const u32 = (offset: number) => view.getUint32(offset, true)
  if (bytes.length < 22 || u32(0) !== 0x04034b50) return false
  let end = bytes.length - 22
  const earliest = Math.max(0, end - 65535)
  while (end >= earliest && u32(end) !== 0x06054b50) end--
  if (end < earliest || end + 22 + u16(end + 20) !== bytes.length) return false
  const count = u16(end + 10)
  let offset = u32(end + 16)
  if (u32(end + 4) !== 0 || count !== u16(end + 8) || offset + u32(end + 12) !== end) return false

  let types = false
  let main = false
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || u32(offset) !== 0x02014b50) return false
    const length = u16(offset + 28)
    const start = offset + 46
    const local = u32(offset + 42)
    if (local + 30 + length > offset || u32(local) !== 0x04034b50 || u16(local + 26) !== length) return false
    const name = decoder.decode(bytes.subarray(start, start + length))
    if (name.includes('\0') || name.toLowerCase().endsWith('vbaproject.bin')) return false
    if (name !== decoder.decode(bytes.subarray(local + 30, local + 30 + length))) return false
    if (name === '[Content_Types].xml') types = true
    if (name === required) main = true
    offset = start + length + u16(offset + 30) + u16(offset + 32)
  }
  return offset === end && types && main
}

function safeDimensions(width: number, height: number) {
  return width > 0 && height > 0 && width * height <= maxImagePixels
}

// Browsers may decode a PNG with a broken checksum. Match Image.verify()
// by checking the CRC of each chunk, including its four-byte type.
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0)
  return value
})

function validChunk(view: DataView, start: number, end: number) {
  if (end + 4 > view.byteLength) return false
  let crc = 0xffffffff
  for (let i = start; i < end; i++) crc = crcTable[(crc ^ view.getUint8(i)) & 255] ^ (crc >>> 8)
  return (~crc >>> 0) === view.getUint32(end)
}

function validPng(view: DataView) {
  if (view.byteLength < 45 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a) return false
  if (view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) return false // IHDR
  if (!safeDimensions(view.getUint32(16), view.getUint32(20))) return false
  let data = false
  for (let offset = 8; offset + 12 <= view.byteLength;) {
    const length = view.getUint32(offset)
    const type = view.getUint32(offset + 4)
    if (!validChunk(view, offset + 4, offset + 8 + length)) return false
    if (type === 0x49444154 && length) data = true // IDAT
    if (type === 0x49454e44) return data && !length // IEND
    offset += length + 12
  }
  return false
}

function validJpeg(view: DataView) {
  if (view.byteLength < 12 || view.getUint16(0) !== 0xffd8) return false
  let frame = false
  let offset = 2
  while (offset + 4 <= view.byteLength) {
    if (view.getUint8(offset++) !== 0xff) return false
    while (offset < view.byteLength && view.getUint8(offset) === 0xff) offset++
    if (offset + 3 > view.byteLength) return false
    const marker = view.getUint8(offset++)
    const length = view.getUint16(offset)
    if (length < 2 || offset + length > view.byteLength) return false
    if (marker === 0xda) return frame && offset + length < view.byteLength // Start of scan.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 8 || !safeDimensions(view.getUint16(offset + 5), view.getUint16(offset + 3))) return false
      frame = true
    }
    offset += length
  }
  return false
}

async function matches(file: File, extension: string) {
  if (extension === 'pdf') return validPdf(file)
  const part = officeParts.get(extension)
  if (part) return validOffice(new Uint8Array(await file.arrayBuffer()), part)
  if (!['jpg', 'jpeg', 'png'].includes(extension)) return false

  const view = new DataView(await file.arrayBuffer())
  if (!(extension === 'png' ? validPng(view) : validJpeg(view))) return false
  // Check dimensions before asking the browser to decode the image.
  const bitmap = await createImageBitmap(file, { resizeWidth: 1, resizeHeight: 1 })
  bitmap.close()
  return true
}

export function attachmentExtension(name: string, size: number) {
  if (!Number.isSafeInteger(size) || size < 1 || size > 25 * 1024 * 1024) {
    throw new Error('Dosya boş veya 25 MB sınırını aşıyor.')
  }
  if (typeof name !== 'string' || name.length > 255 || /[/\\:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name)) {
    throw new Error('Geçersiz dosya adı.')
  }
  const dot = name.lastIndexOf('.')
  const extension = name.slice(dot + 1).toLowerCase()
  if (dot <= 0 || (!officeParts.has(extension) && !['png', 'jpg', 'jpeg', 'pdf'].includes(extension))) {
    throw new Error(invalidFile)
  }
  return extension
}

/** Browser preflight only. SharePoint still enforces access and upload policy. */
export async function validateAttachment(file: File): Promise<void> {
  const extension = attachmentExtension(file.name, file.size)
  let valid = false
  try {
    valid = await matches(file, extension)
  } catch (error) {
    if (!(error instanceof DOMException)) throw error
    // The native image decoder rejects malformed content with InvalidStateError.
  }
  if (!valid) throw new Error(invalidFile)
}
