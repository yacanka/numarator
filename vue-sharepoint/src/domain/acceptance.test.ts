import assert from 'node:assert/strict'
import { test } from 'node:test'
import { acceptance, hasBootstrap } from './acceptance.ts'
import { MemoryStore } from '../demo/memory.ts'
import { create, encode, initializeGate, lists } from './schema.ts'
import { gate, pending, recover } from './publication.ts'
import { SpError } from '../sharepoint/store.ts'
import { createVueHarness, flushPromises } from '../../test-support/vue.ts'

class Probes extends MemoryStore {
  owner = true
  names: string[] = []
  async currentUser() { return { isOwner: this.owner } }
  async attachmentNames() { return this.names }
  override async attach(list: string, id: number, name: string, data: Blob) {
    await super.attach(list, id, name, data)
    this.names.push(name)
  }
}

async function initialized() {
  const db = new Probes()
  await initializeGate(db)
  await create(db, 'Roles', 'catalog', {})
  return db
}

test('acceptance requires confirmation, site ownership and initialized data before writing', async () => {
  const db = new Probes()
  await assert.rejects(acceptance(db, ''), /TEST/)
  db.owner = false
  await assert.rejects(acceptance(db, 'TEST'), { status: 403 })
  db.owner = true
  await assert.rejects(acceptance(db, 'TEST'), /başlangıç/)
  assert.deepEqual(await db.rows(lists.Settings), [])
})

test('acceptance leaves identifiable independent probes, without issuing a document or changing the gate', async () => {
  const db = await initialized()
  const original = await db.rows(lists.Sequences)
  const first = await acceptance(db, 'TEST')
  const second = await acceptance(db, 'TEST')
  assert.equal(first.ok, true)
  assert.equal(first.checks.length, 4)
  assert.notEqual(first.key, second.key)
  assert.equal((await db.rows(lists.Settings)).length, 2)
  assert.deepEqual((await db.rows(lists.Attachments)).map(row => row.NumDocument), ['probe', 'probe'])
  assert.deepEqual(await db.rows(lists.Documents), [])
  assert.deepEqual(await db.rows(lists.Sequences), original)
})

test('an uncertain write is never counted as a successful constraint test', async () => {
  const db = await initialized()
  const update = db.update.bind(db)
  let attempts = 0
  db.update = async (...args) => {
    if (++attempts === 2) throw new SpError('Belirsiz', 412, true)
    return update(...args)
  }
  const report = await acceptance(db, 'TEST')
  assert.equal(report.ok, false)
  assert.match(report.checks.at(-1)!.name, /ETag/)
  assert.equal(attempts, 2)
  assert.deepEqual(await db.rows(lists.Attachments), [])
})

test('a different downloaded file fails the acceptance report', async () => {
  const db = await initialized()
  db.download = async () => new Blob(['changed'])
  const report = await acceptance(db, 'TEST')
  assert.equal(report.ok, false)
  assert.match(report.checks.at(-1)!.message, /dosya/)
})

test('demo recovery requires an administrator and KURTAR, then refreshes the original gate', async () => {
  const db = await initialized()
  await db.update(lists.Sequences, await gate(db), {
    NumPending: 'sample', NumData: encode({ actor: 8, phase: 'planning', started: db.now().toISOString() }),
  })
  const user = { id: 8, is_superuser: false, is_staff: false }
  const harness = createVueHarness({
    'vue-router': { useRouter: () => ({}) },
    '@/runtime': { isDemo: () => true, database: () => db, session: async () => ({ user, db }) },
    '@/domain/publication': { gate, pending, recover },
    '@/sharepoint/store': { SpError },
  })
  const view = harness.mount('@/views/SystemView.vue')
  await flushPromises()
  assert.equal(view.state.canRecover, false)
  user.id = 3
  user.is_staff = true
  await view.state.inspect()
  assert.equal(view.state.canRecover, true)
  await view.state.resume()
  assert.equal((await gate(db)).NumPending, 'sample')
  view.state.recoveryCode = 'KURTAR'
  user.is_staff = false
  await view.state.resume()
  assert.equal((await gate(db)).NumPending, 'sample')
  user.is_staff = true
  view.state.recoveryCode = 'KURTAR'
  await view.state.resume()
  assert.equal((await gate(db)).NumPending, null)
  assert.equal(view.state.intent, undefined)
  view.unmount()
})

test('system page only reads on entry and can complete missing bootstrap records after KUR', async () => {
  const db = new Probes()
  const summary = [{ name: 'Kurulum', ok: true, message: 'Hazır' }]
  let writes = 0
  const harness = createVueHarness({
    'vue-router': { useRouter: () => ({}) },
    '@/runtime': {
      isDemo: () => false, database: () => Object.assign(db, { clearSchema() {} }),
      bootstrap: async () => {
        writes++
        await initializeGate(db)
        await create(db, 'Roles', 'catalog', {})
      },
    },
    '@/sharepoint/client': { SharePointClient: Probes },
    '@/sharepoint/provision': {
      audit: async () => summary,
      provision: async (_client: Probes, _spec: unknown, confirmation: string) => {
        if (confirmation !== 'KUR') throw new SpError('Onay gerekli.')
        return summary
      },
    },
    '@/domain/acceptance': { acceptance, hasBootstrap },
    '@/domain/publication': { gate, pending, recover },
    '@/sharepoint/store': { SpError },
  })
  const view = harness.mount('@/views/SystemView.vue')
  await flushPromises()
  assert.equal(view.state.ready, true)
  assert.equal(view.state.initialized, false)
  assert.equal(writes, 0)
  view.state.setupCode = 'KUR'
  await view.state.install()
  assert.equal(view.state.initialized, true)
  assert.equal(writes, 1)
  assert.deepEqual(await db.rows(lists.Settings), [])
  view.state.testCode = 'TEST'
  await view.state.testInstallation()
  assert.equal(view.state.report.ok, true)
  view.unmount()
})
