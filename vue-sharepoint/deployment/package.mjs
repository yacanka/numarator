import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strFromU8, strToU8, zipSync } from 'fflate'
import { launchNumarator } from './launcher.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const sri = bytes => 'sha384-' + createHash('sha384').update(bytes).digest('base64')

// Vite emits relative URLs because the SharePoint web can be a subsite.
// Pick only entry tags, never modulepreload links or the separate client.
function entryAssets(dist) {
  const html = strFromU8(dist['index.html'])
  const styles = []
  const modules = []
  for (const [, tag, contents] of html.matchAll(/<(link|script)\b([^>]*)>/gi)) {
    const attrs = Object.fromEntries(Array.from(contents.matchAll(/\s([\w-]+)=["']([^"']*)["']/g),
      ([, key, value]) => [key, value]))
    if (tag === 'link' && attrs.rel === 'stylesheet') styles.push(asset(attrs.href, '.css'))
    if (tag === 'script' && attrs.type === 'module') modules.push(asset(attrs.src, '.js'))
  }
  if (!styles.length || modules.length !== 1) throw new Error('Vite CSS ve giriş modülü doğrulanamadı.')
  return { styles, main: modules[0] }

  function asset(url, extension) {
    if (!/^\.\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/.test(url) || !url.endsWith(extension)) {
      throw new Error('Vite giriş dosyaları göreli yollar kullanmalı.')
    }
    const path = url.slice(2)
    if (!dist[path]?.length) throw new Error('Vite giriş dosyası eksik.')
    return { path, integrity: sri(dist[path]) }
  }
}

function fragment(prefix) {
  return `<div id="numarator-host"></div>
<script>
;(${launchNumarator.toString()})(${JSON.stringify(prefix)})
</script>
`
}

// Inline scoped Vue styles into the fixed-name production entry. The original
// stylesheet remains available to dist/index.html outside the classic page.
function prepareEntry(dist) {
  const entry = entryAssets(dist)
  const path = entry.main.path
  if (path !== 'numarator.js') return entry
  const css = entry.styles.map(style => strFromU8(dist[style.path])).join('\n')
  const inject = `{
  const shadow = document.getElementById('numarator-host')?.shadowRoot
  if (shadow) {
    const style = document.createElement('style')
    style.textContent = ${JSON.stringify(css)}
    shadow.appendChild(style)
  }
}\n`
  const bytes = strToU8(inject + strFromU8(dist[path]))
  dist[path] = bytes
  return { styles: [], main: { path: path + '?v=' + sha256(bytes).slice(0,16), integrity: sri(bytes) } }
}

/** Package already-built bytes, with stable entry ordering and timestamps. */
export function buildArchive({ version, dist, readme, guide, examples = {} }) {
  if (!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(version)) throw new Error('Geçersiz dağıtım sürümü.')
  if (!dist['index.html']?.length || !dist['client/numarator.js']?.length) {
    throw new Error('dist/index.html ve dist/client/numarator.js gerekli.')
  }
  if (!readme?.length || !guide?.length) throw new Error('Kurulum belgeleri eksik.')
  const prefix = 'SiteAssets/Numarator'
  const distribution = { ...dist }
  const manifest = { version, ...prepareEntry(distribution) }
  distribution['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2) + '\n')
  const snippet = strToU8(fragment(prefix))
  const files = {
    'ScriptEditor.html': snippet,
    'Script-Editor.txt': snippet,
    'README.md': readme,
    'KURULUM.md': guide,
  }
  for (const [directory, source] of [[prefix, distribution], ['examples', examples]]) {
    for (const [name, data] of Object.entries(source)) {
      if (name.split('/').some(part => !part || part.startsWith('.') || /[\\:\x00-\x1f]/.test(part))) {
        throw new Error('Geçersiz paket yolu.')
      }
      files[directory + '/' + name] = data
    }
  }

  const sorted = Object.keys(files).sort()
  const entries = Object.fromEntries(sorted.map(name => [name, files[name]]))
  entries['SHA256SUMS.txt'] = strToU8(sorted.map(name => `${sha256(files[name])}  ${name}\n`).join(''))
  const bytes = zipSync(entries, { level: 6, mtime: new Date(2000, 0, 1) })
  const name = `Numarator_SP2019_v${version}.zip`
  return { name, bytes, checksum: `${sha256(bytes)}  ${name}\n` }
}

async function readTree(directory, prefix = '', files = {}) {
  const info = await lstat(directory)
  if (!info.isDirectory()) throw new Error('Paket kaynağı gerçek bir klasör olmalı.')
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const path = join(directory, entry.name)
    const name = prefix + entry.name
    if (entry.isDirectory()) await readTree(path, name + '/', files)
    else if (entry.isFile()) files[name] = await readFile(path)
    else throw new Error('Sembolik bağlantılar pakete eklenemez.')
  }
  return files
}

async function main() {
  const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const examples = (await readdir(root)).includes('examples') ? await readTree(join(root, 'examples')) : {}
  const archive = buildArchive({
    version, examples,
    dist: await readTree(join(root, 'dist')),
    readme: await readFile(join(root, 'README.md')),
    guide: await readFile(join(root, 'deployment', 'KURULUM.md')),
  })
  const output = join(root, 'package')
  await mkdir(output, { recursive: true })
  const path = join(output, archive.name)
  await writeFile(path, archive.bytes)
  await writeFile(path + '.sha256', archive.checksum)
  console.log('Dağıtım paketi hazır. SHA-256', archive.checksum.trim())
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
