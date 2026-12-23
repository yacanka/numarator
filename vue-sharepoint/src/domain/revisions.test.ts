import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDemo } from '../demo/seed.ts'
import { server } from '../../test-support/sharepoint.ts'
import { seedAccess } from './access.ts'
import { analysis } from './analytics.ts'
import { detail, saveFormat } from './catalog.ts'
import { documentDetail, issue, revisions, revise, setName, setNote, setStatus, validateNumber } from './documents.ts'
import { preview, save } from './history.ts'
import { checkIntegrity, upgrade } from './integrity.ts'
import { integrationClient, registerIntegration } from './integration.ts'
import { gate, recover } from './publication.ts'
import { history, recent, statistics } from './queries.ts'
import { decode, encode, initializeGate, lists } from './schema.ts'
import { saveStatus } from './statuses.ts'

test('upgrading v11 reads existing rows as unnamed first revisions without rewriting them', async()=>{
  const s = await createDemo()
  const {db} = s
  const row = await db.get(lists.Documents,1)
  const data = decode(row.NumData)
  for (const field of ['revision_number','document_name','name_revision','is_latest']) delete data[field]
  const legacy = await db.update(lists.Documents,row,{NumData:encode(data)})
  await db.update(lists.Sequences,await gate(db),{NumSchema:'11'})
  await upgrade(db)
  assert.deepEqual(await db.get(lists.Documents,1),legacy)
  const [doc] = await revisions(s,'1')
  assert.deepEqual([doc.document_name,doc.name_revision,doc.revision_number,doc.is_latest],['',0,1,true])
  assert.equal((await revise(s,'1')).revision_number,2)
  await checkIntegrity(db)
})

test('name edits require status grant and a fresh token independent of note and status', async()=>{
  const {db,user} = await createDemo()
  const s = {db,user:{...user,is_staff:false,is_superuser:false,permissions:[] as string[]}}
  const write = (document_name:string,expected_revision=0)=>setName(s,'1',{document_name,expected_revision})
  for (const permissions of [['numbers.status'],['documents.view'],['documents.view','numbers.generate']]) {
    s.user.permissions = permissions
    await assert.rejects(write('test'),{status:403})
  }
  s.user.permissions = ['documents.view','numbers.status']
  for (const name of ['a\nb','a\rb','a\0b','😀'.repeat(201),null as any]) await assert.rejects(write(name),{status:400})
  await assert.rejects(write('ok',-1),{status:400})
  await assert.rejects(setName(s,'1',{document_name:'X',expected_revision:0,status:'used'} as any),{status:400})
  const name = 'Test'+ '😀'.repeat(196)
  assert.deepEqual(await write(' '+name+' '),{document_name:name,name_revision:1})
  await setNote(s,'1',{note:'internal',expected_revision:0})
  await setStatus(s,[{id:'1'}],'used')
  await assert.rejects(write('conflict'),{status:409})
  assert.deepEqual((await history(s,{search:'test'})).data.map(doc=>doc.id),['1'])
  assert.deepEqual(await write('',1),{document_name:'',name_revision:2})
  const doc = await documentDetail(s,'1')
  assert.deepEqual([doc.document_name,doc.note,doc.note_revision,doc.status],['','internal',1,'used'])
})

test('only the current non-cancelled row can be revised once, with both permissions', async()=>{
  const s = await createDemo()
  const {db,user} = s
  for (const permissions of [['numbers.generate'],['documents.view'],['numbers.status','documents.view']]) {
    const member = {db,user:{...user,is_staff:false,permissions}}
    await assert.rejects(revise(member,'1'),{status:403})
    if (!permissions.includes('documents.view')) await assert.rejects(revisions(member,'1'),{status:403})
  }
  const actor = {db,user:{...user,id:2,username:'other',is_staff:false,permissions:['documents.view','numbers.generate']}}
  const before = await statistics(s)
  const source = await documentDetail(s,'1')
  await setNote(s,'1',{note:'private',expected_revision:0})
  await setName(s,'1',{document_name:'İlk ad',expected_revision:0})
  const [used] = await setStatus(s,[{id:'1'}],'used')
  const attempts = await Promise.allSettled([revise(actor,'1'),revise(actor,'1')])
  assert.equal(attempts.filter(result=>result.status==='fulfilled').length,1)
  assert.equal(attempts.find(result=>result.status==='rejected')?.reason.status,409)
  const [next,first] = await revisions(actor,'1')
  assert.deepEqual([first.revision_number,first.is_latest,next.revision_number,next.is_latest],[1,false,2,true])
  assert.deepEqual([next.document_name,next.name_revision,next.status,next.used_at],['İlk ad',0,'used',used.used_at])
  assert.deepEqual([next.generated_by,next.generated_by_username,next.sequence_value],[2,'other',source.sequence_value])
  assert.equal((await documentDetail(s,next.id)).note,'')
  assert.equal((await documentDetail(s,'1')).note,'private')
  actor.user.permissions.push('dashboard.view')
  assert.equal((await recent(actor,'mine'))[0].id,next.id)
  const custom = await saveStatus(s,undefined,{name:'Onay',color:'#001122'})
  await setStatus(s,[next],custom!.code)
  const third = await revise(s,next.id)
  assert.equal(third.status,custom!.code)
  assert.deepEqual((await revisions(s,next.id)).map(row=>row.id),[third.id,next.id,first.id])
  assert.equal((await validateNumber(s,source.document_number)).document?.id,third.id)
  assert.equal((await validateNumber(s,source.document_number,[])).exists,false)
  assert.equal((await history(s,{document_number:source.document_number})).pagination.count,3)
  assert.equal((await statistics(s)).documents.today_count,before.documents.today_count+2)
  await setStatus(s,[third],'cancelled')
  for (const id of ['1',next.id,third.id]) await assert.rejects(revise(s,id),{status:409})
  assert.equal((await validateNumber(s,source.document_number)).valid,false)
  assert.equal((await issue(s,source.format))[0].sequence_value,'4')
  await checkIntegrity(db)
})

test('a historical revision counts as production without a sequence or import attribution on REST',async()=>{
  const {db} = server()
  const {user} = await createDemo()
  await seedAccess(db)
  await initializeGate(db)
  const s = {db,user}
  const f = (await saveFormat(s,'create',undefined,{code:'DOC',name:'Belge',status:'active',
    segments_config:[{type:'sequence',config:{padding:3},order:0}]}))!
  const input = {format_id:f.id,rows:[{number:'001'}]}
  await save(s,input,crypto.randomUUID())
  const [doc] = (await history(s)).data
  const next = await revise(s,doc.id)
  assert.equal(next.sequence_value,null)
  assert.equal(next.generated_by,user.id)
  assert.equal(next.is_historical,false)
  assert.equal(next.imported_by,undefined)
  assert.equal((await revisions(s,doc.id))[0].id,next.id)
  assert.equal((await preview(s,input)).errors.length,1)
  assert.equal((await statistics(s)).documents.today_count,1)
  assert.equal((await detail(s,f.id)).total_generated,2)
  assert.equal((await issue(s,f.id))[0].document_number,'002')
  await checkIntegrity(db)
})

test('integration validation tracks the head but replay keeps the issued ID and original attribution',async()=>{
  const s = await createDemo()
  const {db} = s
  const f = await documentDetail(s,'1')
  const registration = await registerIntegration(s,{name:'Test',all_formats:false,allowed_formats:[f.format],
    scopes:['numbers:read','numbers:generate'],expires_at:null})
  const sdk = integrationClient(async()=>s,registration.id)
  const request = ()=>sdk.generate(f.format_code,'first',{context_data:{dept:'A'},metadata:{label:'Test'},external_reference:'Ref'})
  const first = await request()
  await setNote(s,first.id,{note:'private',expected_revision:0})
  const nextDay = new Date(db.now().getTime()+86400000)
  db.now = ()=>nextDay
  const next = await revise(s,first.id)
  assert.deepEqual(next.context_data,first.context_data)
  assert.deepEqual(next.metadata,first.metadata)
  assert.equal(next.external_reference,first.external_reference)
  assert.equal((await request()).id,first.id)
  assert.equal((await sdk.document(first.id)).is_latest,false)
  assert.equal((await sdk.validate(first.document_number)).document?.id,next.id)
  const rows = await sdk.history({document_number:first.document_number})
  assert.deepEqual(rows.data.map(row=>row.id),[next.id,first.id])
  assert.doesNotMatch(JSON.stringify(rows),/private|shared_note|latest_revision/)
  assert.equal((await recent(s,'mine'))[0].id,next.id)
  assert.equal((await statistics(s)).documents.today_count,1)
  const report = await analysis(s,{})
  assert.equal(report.integration,1)
  assert.equal(report.manual,4)
  assert.equal(report.days.at(-1)?.count,1)
})

for (const phase of ['staging','published']) {
  test('interrupted '+phase+' revision exposes one consistent state and recovers once',async()=>{
    const s = await createDemo()
    const {db} = s
    const first = await documentDetail(s,'1')
    const second = await revise(s,'1')
    const update = db.update.bind(db)
    db.update = async(list,row,fields)=>{
      const saved = await update(list,row,fields)
      if (list===lists.Sequences && row.NumKey==='publication' && decode(saved.NumData).phase===phase) {
        db.update = update
        throw new Error('lost response')
      }
      return saved
    }
    await assert.rejects(revise(s,second.id),/lost response/)
    const expected = phase==='published'?3:2
    assert.equal((await validateNumber(s,first.document_number)).document?.revision_number,expected)
    assert.equal((await revisions(s,'1')).length,expected)
    assert.equal((await statistics(s)).documents.total_generated,expected+2)
    await recover(s,await gate(db))
    assert.equal((await revisions(s,'1')).length,3)
    await assert.rejects(revise(s,second.id),{status:409})
    await checkIntegrity(db)
  })
}
