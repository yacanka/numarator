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

const fragment = strFromU8(unzipSync(buildArchive(fixture).bytes)['ScriptEditor.html'])
const script = fragment.match(/<script>([\s\S]+)<\/script>/)[1]

async function launch(web, errorTag) {
  const calls = []
  const root = { dataset: {}, setAttribute(key, value) { this[key] = value } }
  const document = {
    getElementById(id) { assert.equal(id, 'numarator-app'); return root },
    createElement: tag => ({ tag }),
    head: { appendChild(element) {
      calls.push(element)
      if (element.tag === errorTag) element.onerror()
      else element.onload()
    } },
  }
  const window = { location: { origin: 'https://site.test' }, _spPageContextInfo: web && { webAbsoluteUrl: web } }
  runInNewContext(script, { window, document, URL })
  await new Promise(resolve => setImmediate(resolve))
  return { root, calls }
}

test('subsite loader requests only the stylesheet and module using verified local bytes', async () => {
  assert.match(fragment, /id="numarator-app"/)
  assert.doesNotMatch(fragment, /\beval\(|\bfetch\(|XMLHttpRequest/)
  for (const web of ['https://site.test', 'https://site.test/sites/alt']) {
    const { root, calls } = await launch(web + '/')
    assert.equal(root.dataset.webUrl, web)
    assert.deepEqual(calls.map(c => c.tag), ['link', 'script'])
    assert.equal(calls[0].href, web + '/' + prefix + 'assets/style-456.css')
    assert.equal(calls[0].rel, 'stylesheet')
    assert.equal(calls[1].src, web + '/' + prefix + 'assets/app-123.js')
    assert.equal(calls[1].type, 'module')
    const hash = createHash('sha384').update(fixture.dist['assets/app-123.js']).digest('base64')
    assert.equal(calls[1].integrity, 'sha384-' + hash)
  }
})

test('missing context, cross-origin, HTTP, credentials and query strings stop before loading assets', async () => {
  for (const web of [undefined, '', '/sites/local', 'https://other.test', 'https://site.test:1234',
    'http://site.test', 'https://user@site.test', 'https://site.test?q=1', 'https://site.test#fragment']) {
    const { root, calls } = await launch(web)
    assert.equal(calls.length, 0)
    assert.equal(root.role, 'alert')
    assert.match(root.textContent, /SharePoint site/)
  }
})

test('a failed stylesheet or module shows a visible error and stops loading', async () => {
  for (const tag of ['link', 'script']) {
    const { root, calls } = await launch('https://site.test', tag)
    assert.equal(calls.at(-1).tag, tag)
    assert.equal(root.role, 'alert')
    assert.match(root.textContent, /yüklenemedi/)
  }
})
