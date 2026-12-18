import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveUser, seedAccess } from '../domain/access.ts'
import { saveFormat, versions } from '../domain/catalog.ts'
import { issue, setStatus, validateNumber } from '../domain/documents.ts'
import { gate, pending, recover } from '../domain/publication.ts'
import { checkIntegrity } from '../domain/integrity.ts'
import { history, statistics } from '../domain/queries.ts'
import { initializeGate, lists } from '../domain/schema.ts'
import { SharePointClient } from './client.ts'
import { server } from '../../test-support/sharepoint.ts'

test('SP2019 verbose REST • issue, replay, validate, change status and list the committed numbers', async () => {
  const { db, seen } = server()
  await initializeGate(db)
  await seedAccess(db)
  const s = { db, user: await resolveUser(db, await db.currentUser()) }
  const original = await gate(db)
  const format = await saveFormat(s, 'create', undefined, {
    code: 'EVR', name: 'Giden Evrak', status: 'active', sequence_reset_period: 'yearly',
    segments_config: [
      { type: 'static', order: 0, config: { value: 'EVR-' } },
      { type: 'date', order: 1, config: { format: 'YYYY' } },
      { type: 'separator', order: 2, config: { value: '-' } },
      { type: 'sequence', order: 3, config: { padding: 4 } },
    ],
  })
  assert.ok(format)
  assert.equal((await versions(s, format.id)).length, 1)
  await assert.rejects(db.update(lists.Sequences, original, { NumPending: 'stale' }), { status: 412 })
  const input = { count: 2, external_reference: "İşlem & A'nın kaydı" }
  const docs = await issue(s, format.id, input, 'request-1')
  assert.deepEqual(docs.map(d => d.document_number), ['EVR-2025-0001', 'EVR-2025-0002'])
  const writes = seen.inserts + seen.merges
  assert.deepEqual(await issue(s, format.id, input, 'request-1'), docs)
  assert.equal(seen.inserts + seen.merges, writes)
  const page = await history(s, { format_id: format.id })
  assert.deepEqual(page.data.map(d => d.id), [docs[1].id, docs[0].id])
  assert.equal(page.data[1].external_reference, input.external_reference)
  assert.equal((await validateNumber(s, docs[0].document_number)).valid, true)
  const [used] = await setStatus(s, [{ id: docs[0].id, expected_status: 'active' }], 'used')
  assert.equal(used.status, 'used')
  assert.equal((await validateNumber(s, docs[0].document_number)).valid, false)
  assert.equal((await history(s, { status: 'active' })).pagination.count, 1)
  assert.equal((await statistics(s)).documents.used_count, 1)
  const projected = await db.get(lists.Documents,Number(used.id))
  assert.equal(projected.GeneratedById,s.user.id)
  assert.equal(projected.NumStatus,'used')
  assert.equal((await db.get(lists.Formats,projected.FormatLookupId)).NumKey,format.id)
  assert.equal((await checkIntegrity(db)).updated,0)
  assert.equal((await gate(db)).NumPending, null)
  assert.equal((await db.rows(lists.AuditLogs)).length, 3)
  assert.ok(seen.windows >= 2 && seen.merges > 3 && seen.inserts > 2)
  assert.equal(seen.digests, 1)
  assert.equal(seen.stale, 1)
})

async function issueFixture(changeResponse?: (reply: Response, index:number)=>Promise<Response>) {
  const { fetcher, seen, web } = server()
  const db = new SharePointClient(web,async (url,init)=>{
    const response = await fetcher(url,init)
    return changeResponse && String(url).endsWith('/$batch')
      ? changeResponse(response,seen.batches.length) : response
  })
  await initializeGate(db)
  await seedAccess(db)
  const s = { db, user: await resolveUser(db, await db.currentUser()) }
  const format = await saveFormat(s, 'create', undefined, {
    code:'DOC', name:'Belge', status:'active', segments_config:[
      {type:'static',order:0,config:{value:'DOC-'}},{type:'sequence',order:1,config:{padding:5}},
    ],
  })
  await issue(s, format!.id, {count:1}, 'warm')
  assert.deepEqual(seen.batches,[])
  return { s, seen, id:format!.id }
}

test('production REST batches only reads and keeps output order, write counts and replay semantics',async()=>{
  const {s,seen,id} = await issueFixture()
  let first = 2
  for (const count of [1,10,50,100]) {
    const before = {...seen}
    const docs = await issue(s,id,{count},'run-'+count)
    const requests = seen.requests - before.requests
    assert.equal(requests, count===1 ? 49 : 41+count*3+5*Math.ceil(count/20))
    assert.equal(seen.inserts-before.inserts, count+2)
    assert.equal(seen.merges-before.merges, count+9)
    assert.deepEqual(docs.map(d=>d.sequence_value),Array.from({length:count},(_,i)=>String(first+i)))
    first += count
    const writes = seen.inserts+seen.merges
    assert.deepEqual(await issue(s,id,{count},'run-'+count),docs)
    assert.equal(seen.inserts+seen.merges,writes)
  }
  assert.ok(seen.batches.includes(20))
  assert.equal((await gate(s.db)).NumPending,null)
})

test('batch endpoint unavailable falls back to individual reads on this web only',async()=>{
  const {s,seen,id} = await issueFixture()
  seen.batchFailure = 405
  const docs = await issue(s,id,{count:21},'legacy')
  assert.equal(docs.length,21)
  assert.deepEqual(seen.batches,[20])
  assert.equal((await gate(s.db)).NumPending,null)
})

test('an inner 403 aborts allocation even when the envelope is 200, and is not retried as a single GET',async()=>{
  const {s,seen,id} = await issueFixture(async response=>new Response(
    (await response.text()).replace('HTTP/1.1 200 OK','HTTP/1.1 403 Forbidden'),{headers:response.headers}))
  await assert.rejects(issue(s,id,{count:2}),{status:403,uncertain:false})
  assert.deepEqual(seen.batches,[2])
  assert.equal((await gate(s.db)).NumPending,null)
  assert.equal((await history(s)).pagination.count,1)
})

test('missing verification part prevents publication and administrator recovery preserves the receipt',async()=>{
  const {s,id} = await issueFixture(async (response,index)=>{
    if (index!==3) return response
    const body = await response.text()
    return new Response(body.slice(0,body.lastIndexOf('--batchresponse_')),{headers:response.headers})
  })
  await assert.rejects(issue(s,id,{count:3},'incomplete'),/Toplu okuma/)
  const lock = await gate(s.db)
  assert.equal(pending(lock)?.phase,'staging')
  assert.equal((await history(s)).pagination.count,1)
  await recover({...s,user:{...s.user,id:9,is_superuser:false}},lock)
  const docs = await issue(s,id,{count:3},'incomplete')
  assert.deepEqual(docs.map(d=>d.sequence_value),['2','3','4'])
  assert.equal((await history(s)).pagination.count,4)
  assert.equal((await gate(s.db)).NumPending,null)
})

test('batched cross-format collisions consume only the required extra sequence values',async()=>{
  const {s,id} = await issueFixture()
  await issue(s,id,{count:3})
  const copy = (await saveFormat(s,'duplicate',id))!
  await saveFormat(s,'activate',copy.id)
  const docs = await issue(s,copy.id,{count:21})
  assert.deepEqual(docs.map(d=>d.sequence_value),Array.from({length:21},(_,i)=>String(i+5)))
  assert.equal((await issue(s,copy.id))[0].sequence_value,'26')
})
