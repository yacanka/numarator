import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDemo} from '../demo/seed.ts'
import {checkIntegrity, upgrade} from './integrity.ts'
import {gate} from './publication.ts'
import {lists,decode,schema} from './schema.ts'
import {saveFormat,saveCategory} from './catalog.ts'
import {issue,setStatus} from './documents.ts'
import {uploadAttachment,downloadAttachment} from './attachments.ts'
import {hasBootstrap} from './acceptance.ts'
import {roleCatalog, saveRole, seedAccess} from './access.ts'

test('five single links, person projection and indexed keys are included in the installation',()=>{
  const links = schema.flatMap(s=>s.fields.filter(f=>f.type==='Lookup').map(f=>[s.title,f.target,f.indexed]))
  assert.deepEqual(links,[
    [lists.Formats,lists.Categories,true],[lists.FormatVersions,lists.Formats,true],
    [lists.Documents,lists.Formats,true],[lists.Attachments,lists.Documents,true],[lists.Users,lists.Roles,true],
  ])
  const fields = schema.find(s=>s.title===lists.Documents)!.fields
  assert.equal(fields.find(f=>f.name==='GeneratedBy')?.type,'User')
  for(const key of ['NumStatus','NumFormat','NumActor','NumDate','NumDocumentNumber','NumReference'])
    assert.equal(fields.find(f=>f.name===key)?.indexed,true)
})

test('v5 grants bulk generation to the format manager once and preserves revocation',async()=>{
  const s=await createDemo()
  const {db}=s
  const manager = async () => (await roleCatalog(s)).roles.find(r=>r.code==='format_manager')!
  async function revoke() {
    const role = await manager()
    await saveRole(s,{name:role.name,permissions:role.permissions.filter(p=>p!=='numbers.bulk_generate')},
      (await roleCatalog(s)).version,role.code)
  }
  await revoke()
  await db.update(lists.Sequences,await gate(db),{NumSchema:'5'})
  assert.equal(await hasBootstrap(db),false)
  await seedAccess(db)
  await upgrade(db)
  assert.ok((await manager()).permissions.includes('numbers.bulk_generate'))
  assert.equal((await gate(db)).NumSchema,'13')
  await revoke()
  for (const NumSchema of ['6','7','8','9','10','11','12']) {
    await db.update(lists.Sequences,await gate(db),{NumSchema})
    assert.equal(await hasBootstrap(db),false)
    await seedAccess(db)
    await upgrade(db)
    assert.equal((await gate(db)).NumSchema,'13')
    assert.ok(!(await manager()).permissions.includes('numbers.bulk_generate'))
  }
  await seedAccess(db)
  await upgrade(db)
  assert.ok(!(await manager()).permissions.includes('numbers.bulk_generate'))
})

test('v3 upgrades keep issued documents and validate grouped counter links',async()=>{
  const s=await createDemo()
  const {db}=s
  const docs=await db.rows(lists.Documents)
  await db.update(lists.Sequences,await gate(db),{NumSchema:'3'})
  assert.equal(await hasBootstrap(db),false)
  await upgrade(db)
  assert.equal((await gate(db)).NumSchema,'13')
  assert.deepEqual(await db.rows(lists.Documents),docs)
  const f=(await saveFormat(s,'create',undefined,{name:'Projeler',code:'PRJ',status:'active',
    segments_config:[{type:'select',order:0,config:{key:'project',group_sequence:true,options:[{code:'A',label:'A'}]}},
      {type:'sequence',order:1,config:{}}]}))!
  await issue(s,f.id,{context_data:{project:'A'}})
  const row=(await db.rows(lists.Sequences)).find(r=>r.NumKey.startsWith('counter:'+f.id+':'))!
  assert.equal(row.NumFormat,f.id)
  await checkIntegrity(db)
})

test('category edit, document and version lookup, person and attachment stay consistent',async()=>{
  const s=await createDemo()
  const {db}=s
  const [f]=await db.rows(lists.Formats)
  const cat=await saveCategory(s,undefined,{name:'Kalite',code:'KLT'})
  await saveFormat(s,'edit',f.NumKey,{category:cat!.id})
  const updated=await db.get(lists.Formats,f.Id)
  assert.equal(updated.NumCategory,cat!.id)
  assert.equal((await db.get(lists.Categories,updated.CategoryLookupId)).NumKey,cat!.id)
  for(const row of await db.rows(lists.FormatVersions)) assert.equal(row.FormatLookupId,f.Id)
  await setStatus(s,[{id:'1',expected_status:'active'}],'used')
  const doc=await db.get(lists.Documents,1)
  assert.equal(doc.NumStatus,'used')
  assert.equal(doc.GeneratedById,s.user.id)
  assert.equal(doc.NumFormat,f.NumKey)
  assert.equal(doc.FormatLookupId,f.Id)
  const signal=new AbortController().signal
  const file=new File(['%PDF-1.4\n%%EOF\n'],'dosya.pdf')
  const metadata=await uploadAttachment(s,'1',file,signal,()=>{})
  const [attachment]=await db.rows(lists.Attachments)
  assert.equal(attachment.NumDocumentKey,doc.NumKey)
  assert.equal(attachment.DocumentLookupId,1)
  assert.equal((await checkIntegrity(db)).updated,0)
  await db.update(lists.Attachments,attachment,{DocumentLookupId:2})
  await assert.rejects(downloadAttachment(s,'1',metadata.id,signal),/DocumentLookupId/)
  await assert.rejects(checkIntegrity(db),/Attachments #1.*DocumentLookupId/)
})

test('a changed category or format link prevents new writes before durable staging',async()=>{
  const s=await createDemo()
  const {db}=s
  const [format]=await db.rows(lists.Formats)
  const doc=await db.get(lists.Documents,1)
  await db.update(lists.Documents,doc,{FormatLookupId:500})
  await assert.rejects(setStatus(s,[{id:'1'}],'cancelled'),/FormatLookupId/)
  await assert.rejects(checkIntegrity(db),/Documents #1.*FormatLookupId/)
  await db.update(lists.Formats,format,{CategoryLookupId:500})
  await assert.rejects(issue(s,format.NumKey),/CategoryLookupId/)
  assert.equal((await gate(db)).NumPending,null)
  assert.equal((await db.rows(lists.Documents)).length,3)
})

test('old site upgrade is additive, restartable and never redirects a conflicting lookup',async()=>{
  const {db}=await createDemo()
  await db.update(lists.Sequences,await gate(db),{NumSchema:null})
  const rows=await db.rows(lists.Documents)
  for (const row of rows) await db.update(lists.Documents,row,{
    Title:row.NumKey,NumStatus:null,NumDocumentNumber:null,FormatLookupId:row.Id===2?99:null,
  })
  await assert.rejects(upgrade(db),/Documents #2.*FormatLookupId/)
  assert.equal(await hasBootstrap(db),false)
  const conflict=await db.get(lists.Documents,2)
  assert.equal(conflict.FormatLookupId,99)
  await db.update(lists.Documents,conflict,{FormatLookupId:null})
  await upgrade(db)
  assert.equal(await hasBootstrap(db),true)
  assert.equal((await upgrade(db)).updated,0)
  for(const original of rows) {
    const now=await db.get(lists.Documents,original.Id)
    assert.equal(now.NumData,original.NumData)
    assert.equal(now.NumDocumentNumber,decode(original.NumData).document_number)
    assert.equal(now.FormatLookupId,original.FormatLookupId)
  }
  await db.update(lists.Sequences,await gate(db),{NumPending:'busy'})
  await assert.rejects(upgrade(db),/bekleyen/)
})
