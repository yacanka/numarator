import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { strFromU8, strToU8, unzipSync } from 'fflate'
import { buildArchive } from './package.mjs'

const prefix = 'SiteAssets/Numarator/'
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const fixture = {
  version: '1.0.0',
  dist: {
    'index.html': strToU8(`<script type="module" crossorigin src="./assets/app-123.js"></script>
      <link rel="modulepreload" href="./assets/vendor.js">
      <link rel="stylesheet" crossorigin href="./assets/style-456.css">`),
    'assets/app-123.js': strToU8('import "./vendor.js"'),
    'assets/vendor.js': strToU8('export default 1'),
    'assets/style-456.css': strToU8('#numarator-app { color: black }'),
    'assets/worker.js': strToU8('postMessage(1)'),
    'client/numarator.js': strToU8('export const Numarator = {}'),
  },
  readme: strToU8('Numaratör'),
  guide: strToU8('Kurulum'),
  examples: { 'sample.html': strToU8('örnek') },
}

test('archive is reproducible, preserves every relative path and checksums every payload', () => {
  const archive = buildArchive(fixture)
  assert.equal(archive.name, 'Numarator_SP2019_v1.0.0.zip')
  assert.equal(archive.checksum, hash(archive.bytes) + '  ' + archive.name + '\n')
  assert.deepEqual(archive.bytes, buildArchive(fixture).bytes)
  const entries = unzipSync(archive.bytes)
  for (const [path, data] of Object.entries(fixture.dist)) assert.deepEqual(entries[prefix + path], data)
  assert.deepEqual(entries['examples/sample.html'], fixture.examples['sample.html'])
  assert.deepEqual(entries['README.md'], fixture.readme)
  assert.deepEqual(entries['KURULUM.md'], fixture.guide)
  const expected = Object.keys(entries).filter(name => name !== 'SHA256SUMS.txt').sort()
  assert.equal(strFromU8(entries['SHA256SUMS.txt']), expected.map(name => `${hash(entries[name])}  ${name}\n`).join(''))
})

test('upgrading changes the archive name but preserves the site path', () => {
  const next = buildArchive({ ...fixture, version: '2.0.0' })
  assert.equal(next.name, 'Numarator_SP2019_v2.0.0.zip')
  const entries = unzipSync(next.bytes)
  assert.deepEqual(entries[prefix + 'index.html'], fixture.dist['index.html'])
  assert.doesNotMatch(strFromU8(entries['ScriptEditor.html']), /Numarator\/2\.0\.0\//)
})

const manifestPath = prefix + 'manifest.json'
const readManifest = files => JSON.parse(strFromU8(files[manifestPath]))

test('the production module embeds scoped styles and pins the combined bytes in the manifest', async () => {
  const dist = { ...fixture.dist,
    'index.html': strToU8(strFromU8(fixture.dist['index.html']).replace('assets/app-123.js','numarator.js')),
    'numarator.js': strToU8('export const ready = true'),
  }
  const archive = buildArchive({ ...fixture, dist })
  const files = unzipSync(archive.bytes)
  const module = files[prefix + 'numarator.js']
  const snippet = strFromU8(files['ScriptEditor.html'])
  assert.deepEqual(files['Script-Editor.txt'],files['ScriptEditor.html'])
  assert.ok(strFromU8(module).includes(strFromU8(dist['assets/style-456.css'])))
  assert.ok(strFromU8(module).endsWith(strFromU8(dist['numarator.js'])))
  const path = 'numarator.js?v=' + hash(module).slice(0,16)
  const integrity = 'sha384-' + createHash('sha384').update(module).digest('base64')
  assert.deepEqual(readManifest(files), { version: fixture.version, styles: [], main: { path, integrity } })
  assert.ok(!snippet.includes(path) && !snippet.includes(integrity))
  assert.doesNotMatch(snippet,/style-456|awc=off|SharePoint’e dön/)
  assert.deepEqual(archive.bytes, buildArchive({ ...fixture, dist }).bytes)

  const updated = { ...dist, 'assets/style-456.css': strToU8('body { color: blue }') }
  const next = unzipSync(buildArchive({ ...fixture, version: '2.0.0', dist: updated }).bytes)
  assert.deepEqual(next['Script-Editor.txt'], files['Script-Editor.txt'])
  assert.equal(strFromU8(next['ScriptEditor.html']), fragment)
  const web = 'https://site.test'
  const first = await launch(web, { manifest: readManifest(files) })
  const second = await launch(web, { manifest: readManifest(next) })
  assert.deepEqual(first.calls.map(c => c.src), [web + '/' + prefix + path])
  assert.equal(first.calls[0].integrity, integrity)
  assert.notEqual(second.calls[0].src, first.calls[0].src)
  assert.notEqual(second.calls[0].integrity, integrity)
  assert.equal(second.calls[0].src, web + '/' + prefix + readManifest(next).main.path)
  assert.equal(second.calls[0].integrity, readManifest(next).main.integrity)
})

test('fail closed for incomplete or non-local builds', () => {
  for (const file of ['index.html', 'client/numarator.js', 'assets/style-456.css', 'assets/app-123.js']) {
    assert.throws(() => buildArchive({ ...fixture, dist: { ...fixture.dist, [file]: new Uint8Array() } }))
  }
  const index = strFromU8(fixture.dist['index.html'])
  for (const path of ['https://elsewhere.test/', '../', '/assets/', './assets/../../']) {
    const html = strToU8(index.replace('./assets/', path))
    assert.throws(() => buildArchive({ ...fixture, dist: { ...fixture.dist, 'index.html': html } }), /göreli/)
  }
  assert.throws(() => buildArchive({ ...fixture, examples: { '../index.html': strToU8('x') } }), /yolu/)
  assert.throws(() => buildArchive({ ...fixture, version: '1.0/../../' }), /sürümü/)
})

const archiveFiles = unzipSync(buildArchive(fixture).bytes)
const fragment = strFromU8(archiveFiles['ScriptEditor.html'])
const script = fragment.match(/<script>([\s\S]+)<\/script>/)[1]

async function launch(web, { errorTag, editing, manifest, status = 200, htmlFirst = false } = {}) {
  const calls = []
  const requests = []
  async function fetch(url, options) {
    requests.push({ url, ...options })
    if (htmlFirst && requests.length === 1) {
      return new Response('  <!DOCTYPE html><html>Preview</html>', { headers: { 'Content-Type': 'text/html' } })
    }
    if (status === 0) throw new Error('offline')
    const body = typeof manifest === 'string' ? manifest : JSON.stringify(manifest)
    return new Response(body ?? archiveFiles[manifestPath], { status })
  }
  const nodes = []
  const container = {
    appendChild(element) {
      if (!['link','script'].includes(element.tag)) return
      calls.push(element)
      if (element.tag === errorTag) element.onerror()
      else element.onload()
    },
  }
  const host = { attachShadow() { return this.shadowRoot = container } }
  const document = {
    getElementById(id) { assert.equal(id, 'numarator-host'); return host },
    querySelector() { return editing ? {value:'1'} : null },
    createElement(tag) {
      const element = {
        tag, style: {}, dataset: {}, append() {}, showModal() {},
        addEventListener(name, fn) { this['on'+name] = fn },
        setAttribute(key, value) { this[key] = value },
      }
      nodes.push(element)
      return element
    },
    head: container,
  }
  const window = { location: new URL('https://site.test/page.aspx'), _spPageContextInfo: web && { webAbsoluteUrl: web } }
  runInNewContext(script, { window, document, URL, fetch, AbortSignal })
  await new Promise(resolve => setImmediate(resolve))
  return { root:nodes.find(node=>node.id==='numarator-app'), calls, requests }
}

test('a classic page already in edit mode remains editable', async () => {
  const { root, calls, requests } = await launch('https://site.test', { editing: true })
  assert.equal(root,undefined)
  assert.deepEqual(requests,[])
  assert.deepEqual(calls,[])
})

test('subsite loader reads one fresh local manifest before loading verified styles and module', async () => {
  assert.match(fragment, /id="numarator-host"/)
  assert.doesNotMatch(fragment, /\beval\(|XMLHttpRequest/)
  for (const web of ['https://site.test', 'https://site.test/sites/alt']) {
    const { root, calls, requests } = await launch(web + '/')
    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, web + '/' + manifestPath)
    assert.equal(requests[0].cache, 'no-store')
    assert.equal(requests[0].mode, 'same-origin')
    assert.equal(requests[0].redirect, 'error')
    assert.equal(root.dataset.webUrl, web)
    assert.deepEqual(calls.map(c => c.tag), ['link', 'script'])
    assert.equal(calls[0].href, web + '/' + prefix + 'assets/style-456.css')
    assert.equal(calls[0].rel, 'stylesheet')
    assert.equal(calls[0].integrity, 'sha384-' + createHash('sha384').update(fixture.dist['assets/style-456.css']).digest('base64'))
    assert.equal(calls[1].src, web + '/' + prefix + 'assets/app-123.js')
    assert.equal(calls[1].type, 'module')
    const hash = createHash('sha384').update(fixture.dist['assets/app-123.js']).digest('base64')
    assert.equal(calls[1].integrity, 'sha384-' + hash)
  }
})

test('a 200 HTML preview triggers one same-site SharePoint file read with the correct site path', async () => {
  for (const web of ['https://site.test', 'https://site.test/sites/alt', 'https://site.test/sites/Ar%C5%9Fiv%20O%27Neil']) {
    const { calls, requests } = await launch(web + '/', { htmlFirst: true })
    const path = new URL(web + '/' + manifestPath).pathname.replace('%27', "''")
    assert.deepEqual(requests.map(r => r.url), [
      web + '/' + manifestPath, web + "/_api/web/GetFileByServerRelativeUrl('" + path + "')/$value",
    ])
    assert.equal(requests[1].headers['X-FORMS_BASED_AUTH_ACCEPTED'], 'f')
    assert.equal(requests[1].mode, 'same-origin')
    assert.equal(requests[1].cache, 'no-store')
    assert.equal(requests[1].redirect, 'error')
    assert.deepEqual(calls.map(c => c.tag), ['link', 'script'])
    assert.equal(calls[1].integrity, readManifest(archiveFiles).main.integrity)
  }
})

test('file read errors or unsafe content stop before loading assets and never expose the response', async () => {
  const valid = readManifest(archiveFiles)
  for (const [options, reason] of [
    [{ manifest: '<html>private</html>' }, /HTML/], [{ status: 403 }, /403/],
    [{ manifest: '{private' }, /JSON/], [{ status: 0 }, /okunamadı/],
    [{ manifest: { ...valid, main: { ...valid.main, path: '../private.js' } } }, /geçersiz/],
  ]) {
    const { root, calls, requests } = await launch('https://site.test', { htmlFirst: true, ...options })
    assert.equal(requests.length, 2)
    assert.deepEqual(calls, [])
    assert.equal(root.role, 'alert')
    assert.match(root.textContent, reason)
    assert.doesNotMatch(root.textContent, /private/)
  }
})

test('missing context, cross-origin, HTTP, credentials and query strings stop before loading assets', async () => {
  for (const web of [undefined, '', '/sites/local', 'https://other.test', 'https://site.test:1234',
    'http://site.test', 'https://user@site.test', 'https://site.test?q=1', 'https://site.test#fragment']) {
    const { root, calls, requests } = await launch(web)
    assert.equal(requests.length, 0)
    assert.equal(calls.length, 0)
    assert.equal(root.role, 'alert')
    assert.match(root.textContent, /Uygulama adresi/)
  }
})

test('a failed stylesheet or module shows a visible error and stops loading', async () => {
  for (const tag of ['link', 'script']) {
    const { root, calls } = await launch('https://site.test', { errorTag: tag })
    assert.equal(calls.at(-1).tag, tag)
    assert.equal(root.role, 'alert')
    assert.match(root.textContent, /yüklenemedi/)
  }
})

test('missing, malformed or unsafe manifest stops before any CSS or JS request', async () => {
  const valid = readManifest(archiveFiles)
  const invalid = ['{bad json', null, {}, { ...valid, version: '' },
    { ...valid, styles: null }, { ...valid, main: null },
    { ...valid, styles: [...valid.styles, valid.main] },
    { ...valid, styles: [{ ...valid.styles[0], integrity: '' }] }]
  for (const path of ['https://other.test/a.js', '//site.test/a.js', '/app.js', '../a.js', 'assets/../a.js',
    'assets/%2e%2e/a.js', 'assets\\a.js', 'a.js#x', 'a.js?v=bad', 'a.css', ['a.js']]) {
    invalid.push({ ...valid, main: { ...valid.main, path } })
  }
  for (const integrity of ['', null, 'sha384-bad', valid.main.integrity + ' sha256-other']) {
    invalid.push({ ...valid, main: { ...valid.main, integrity } })
  }
  for (const options of [{ status: 0 }, { status: 404 }, ...invalid.map(manifest => ({ manifest }))]) {
    const { root, calls, requests } = await launch('https://site.test', options)
    assert.equal(requests.length, 1)
    assert.deepEqual(calls, [])
    assert.equal(root.role, 'alert')
    assert.match(root.textContent, /yüklenemedi/)
  }
})
