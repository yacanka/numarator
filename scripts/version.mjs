import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'

// Each app must remain buildable from its own directory, including offline.
const root = new URL('../', import.meta.url)
const apps = ['django-vue/frontend', 'vue-sharepoint']
const read = path => readFileSync(new URL(path, root), 'utf8')
const manifest = path => JSON.parse(read(path))
function versions(app) {
  const lock = manifest(app + '/package-lock.json')
  return [manifest(app + '/package.json').version, lock.version, lock.packages?.['']?.version]
}

const stable = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/
const [target, ...extra] = process.argv.slice(2)
if (extra.length || (target !== undefined && !stable.test(target))) {
  console.error('Kullanım: node scripts/version.mjs [X.Y.Z]')
  process.exit(1)
}

// Only update current package references. Historical upgrade notes keep their versions.
const docs = ['vue-sharepoint/README.md', 'vue-sharepoint/deployment/KURULUM.md']
const reference = /(?<=^# Numaratör |Numarator_SP2019_v|Numarator-)\d+\.\d+\.\d+/gm
if (target) {
  for (const app of apps) {
    if (versions(app).every(value => value === target)) continue
    // npm owns both lockfile version fields. Only validated numeric versions reach the shell.
    execSync('npm version ' + target + ' --no-git-tag-version --ignore-scripts --offline --allow-same-version', {
      cwd: new URL(app + '/', root), stdio: 'inherit',
    })
  }
  for (const path of docs) {
    const source = read(path)
    const updated = source.replace(reference, target)
    if (updated !== source) writeFileSync(new URL(path, root), updated)
  }
}

const version = target ?? manifest(apps[0] + '/package.json').version
const errors = []
for (const app of apps) {
  const [pkg, lock, rootPackage] = versions(app)
  if (!stable.test(pkg) || pkg !== version) errors.push(app + '/package.json')
  if (lock !== version || rootPackage !== version) errors.push(app + '/package-lock.json')
}
for (const path of docs) {
  const references = read(path).match(reference)
  if (!references || references.some(value => value !== version)) errors.push(path)
}

// Source updates can precede packaging. A release must include both distributions.
const archives = ['NumaratorManager-windows-x64_v', 'Numarator_SP2019_v'].map(prefix => prefix + version + '.zip')
const release = name => new URL('releases/' + name, root)
if (stable.test(version) && archives.some(name => existsSync(release(name)) || existsSync(release(name + '.sha256')))) {
  const current = new Set(archives.flatMap(name => [name, name + '.sha256']))
  for (const name of readdirSync(release(''))) {
    if (/\.zip(?:\.sha256)?$/i.test(name) && !current.has(name)) errors.push('Eski veya beklenmeyen paket dosyası ' + name)
  }
  for (const name of archives) {
    const checksum = release(name + '.sha256')
    if (!existsSync(release(name)) || !existsSync(checksum)) {
      errors.push(name + ' veya SHA-256 dosyası eksik')
      continue
    }
    const hash = createHash('sha256').update(readFileSync(release(name))).digest('hex')
    if (readFileSync(checksum, 'utf8').trim() !== hash + '  ' + name) errors.push(name + ' SHA-256 uyuşmuyor')
  }
}
if (errors.length) {
  console.error('Sürüm denetimi başarısız. Beklenen ' + version + '\n' + errors.join('\n'))
  process.exitCode = 1
} else {
  console.log('Django ve SharePoint v' + version)
}
