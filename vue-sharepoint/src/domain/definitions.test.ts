import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDemo } from '../demo/seed.ts'
import { MemoryStore } from '../demo/memory.ts'
import { server } from '../../test-support/sharepoint.ts'
import { SpError } from '../sharepoint/store.ts'
import { byKey, decode, encode, initializeGate, lists, schema, type Session } from './schema.ts'
import { seedAccess } from './access.ts'
import { categoryList, detail, saveCategory, saveFormat, versions } from './catalog.ts'
import { savedLists, saveList } from './savedLists.ts'
import { statusList, saveStatus } from './statuses.ts'
import { issue, setStatus, documentDetail, validateNumber } from './documents.ts'
import { history, statistics } from './queries.ts'
import { gate, pending, recover } from './publication.ts'
import { upgrade, checkIntegrity } from './integrity.ts'
import { hasBootstrap } from './acceptance.ts'

function asRole(s:Session, ...permissions:string[]):Session {
  return {...s,user:{...s.user,is_staff:false,is_superuser:false,permissions}}
}
const options = [{label:'Ortak',code:'O'},{label:'Özel',code:'S'}]

test('saved lists are private even when an account has broader SharePoint permissions',async()=>{
  const s = await createDemo()
  const editor = asRole(s,'formats.edit')
  assert.equal(schema.find(t=>t.title===lists.SavedLists)?.ownItems,true)
  const list = await saveList(editor,undefined,{name:'  Bölümler  ',options})
  assert.ok(list)
  const other = {...s,user:{...s.user,id:2}}
  assert.deepEqual(await savedLists(other),[])
  await assert.rejects(saveList(other,list.id,list),{status:404})
  await assert.rejects(saveList(other,list.id,list,true),{status:404})
  await assert.rejects(savedLists(asRole(s,'formats.view')),{status:403})
  assert.deepEqual(await savedLists(editor),[list])
  assert.equal(list.name,'Bölümler')
  await assert.rejects(saveList(editor,undefined,{name:'BÖLÜMLER',options}),{status:409})
  await assert.rejects(saveList(editor,undefined,{name:'X',options:[]}),/100/)
  await assert.rejects(saveList(editor,undefined,{name:'X',options:[options[0],options[0]]}),/kod/)
  await assert.rejects(saveList(editor,list.id,{...list,options:options.map(({code,label})=>({code,label}))}),/değişmedi/)
  const changed = await saveList(editor,list.id,{...list,options:[...options].reverse()})
  assert.deepEqual(changed?.options,[...options].reverse())
  await assert.rejects(saveList(editor,list.id,list),{status:409})
  await assert.rejects(saveList(editor,list.id,list,true),{status:409})
  await saveList(editor,list.id,changed!,true)
  assert.deepEqual(await savedLists(editor),[])
  const restored = await saveList(editor,undefined,{name:'Bölümler',options})
  assert.notEqual(restored?.revision,changed?.revision)
  await saveList(editor,undefined,{name:'İş   Alanları',options})
  await assert.rejects(saveList(editor,undefined,{name:'iş alanları',options}),{status:409})
})

test('concurrent private list creation without a unique field leaves one name and one winner',async()=>{
  const {db} = server()
  await initializeGate(db)
  const s = {...await createDemo(),db}
  const insert = db.create.bind(db)
  db.create = async (table,fields)=>{
    if (table===lists.SavedLists) await new Promise(resolve=>setTimeout(resolve,30))
    return insert(table,fields)
  }
  const results = await Promise.allSettled(['İş Alanları','iş   alanları'].map(name=>saveList(s,undefined,{name,options})))
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
  assert.ok(results.some(r=>r.status==='rejected' && r.reason.status===409))
  assert.equal((await db.rows(lists.SavedLists)).length,1)
  assert.equal((await savedLists(s)).length,1)
  assert.equal(pending(await gate(db)),undefined)
})

test('a lost private allocation response leaves no visible content, releases the gate and reuses the row',async()=>{
  const {db} = server()
  await initializeGate(db)
  const s = {...await createDemo(),db}
  const insert = db.create.bind(db)
  const input = {name:'Özel seçim',options}
  db.create = async (table,fields)=>{
    const row = await insert(table,fields)
    if (table!==lists.SavedLists) return row
    const lock = await gate(db)
    assert.equal(pending(lock)?.kind,'saved-list')
    assert.ok(!lock.NumData.includes(input.name) && !lock.NumData.includes(row.NumKey))
    throw new SpError('Yanıt alınamadı.',500,true)
  }
  await assert.rejects(saveList(s,undefined,input),{uncertain:true})
  assert.equal(pending(await gate(db)),undefined)
  assert.deepEqual(await savedLists(s),[])
  const restored = await saveList(s,undefined,input)
  assert.deepEqual(await savedLists(s),[restored])
  assert.equal((await db.rows(lists.SavedLists)).length,1)
})

test('v4 upgrades preserve private entries, document numbers and grouped counters',async()=>{
  const s = await createDemo()
  const {db} = s
  const list = await saveList(s,undefined,{name:'Kayıt',options})
  const previous = await gate(db)
  const counters = async()=> (await db.rows(lists.Sequences)).filter(r=>r.Id!==previous.Id)
  const before = await counters()
  const documents = await db.rows(lists.Documents)
  await db.update(lists.Sequences,previous,{NumSchema:'4'})
  assert.equal(await hasBootstrap(db),false)
  await upgrade(db)
  assert.equal(await hasBootstrap(db),true)
  assert.deepEqual(await savedLists(s),[list])
  assert.deepEqual(await counters(),before)
  assert.deepEqual(await db.rows(lists.Documents),documents)
})

test('an existing v2 site gains status definitions without rewriting documents or resetting custom labels',async()=>{
  const db = new MemoryStore()
  const original = await createDemo()
  // A v2 installation has neither the two new lists nor a custom status count.
  for (const table of [lists.Roles,lists.Sequences,lists.Categories,lists.Formats,lists.FormatVersions,lists.Documents]) {
    for (const {Id,etag,...fields} of await original.db.rows(table)) {
      if (fields.NumKey==='publication') fields.NumSchema = '2'
      if (fields.NumKey==='counts') {
        const {custom,...legacy} = decode(fields.NumData)
        fields.NumData = encode(legacy)
      }
      await db.create(table,fields)
    }
  }
  const docs = await db.rows(lists.Documents)
  assert.equal(await hasBootstrap(db),false)
  await upgrade(db)
  assert.equal(await hasBootstrap(db),true)
  assert.equal((await db.rows(lists.DocumentStatuses)).length,4)
  const s = {...original,db}
  const [first] = await statusList(s)
  await saveStatus(s,first.code,{...first,name:'Geçerli',color:'#012345'})
  await upgrade(db)
  assert.equal((await statusList(s))[0].name,'Geçerli')
  assert.deepEqual(await db.rows(lists.Documents),docs)
  assert.equal((await statistics(s)).documents.total_generated,3)
  const custom = await saveStatus(s,undefined,{name:'Beklemede'})
  await setStatus(s,[{id:'1'}],custom.code)
  await checkIntegrity(db)
})

test('custom status management and lifecycle permissions stay separate across the REST boundary',async()=>{
  const {db} = server()
  await initializeGate(db)
  await seedAccess(db)
  const s = {...await createDemo(),db}
  const manager = asRole(s,'categories.manage','categories.view')
  const operator = asRole(s,'documents.view','numbers.status')
  const list = await saveList(s,undefined,{name:'Liste',options})
  assert.deepEqual(await savedLists(s),[list])
  const definitions = await statusList(operator)
  assert.deepEqual(definitions.map(d=>d.code),['active','used','cancelled','expired'])
  for (const d of definitions) await assert.rejects(saveStatus(manager,d.code,d,true),/silinemez/)
  await assert.rejects(saveStatus(operator,undefined,{name:'Test'}),{status:403})
  const empty = await saveStatus(manager,undefined,{name:'Boş'})
  await saveStatus(manager,empty.code,empty,true)
  assert.equal((await statusList(manager)).length,4)
  const custom = await saveStatus(manager,undefined,{name:'Hazır'})
  await assert.rejects(saveStatus(manager,undefined,{name:'hazır'}),{status:409})
  const f = await saveFormat(s,'create',undefined,{
    status:'active',code:'DOC',name:'Belge',segments_config:[{type:'sequence',order:0,config:{padding:4}}],
  })
  const [doc] = await issue(s,f!.id)
  for (const bad of ['__proto__','formats','created','']) {
    await assert.rejects(setStatus(operator,[{id:doc.id}],bad),/durum/i)
  }
  const [updated] = await setStatus(operator,[{id:doc.id}],custom.code)
  assert.equal(updated.used_at,null)
  assert.equal(updated.cancelled_at,null)
  assert.equal((await validateNumber(operator,doc.document_number)).valid,false)
  const renamed = await saveStatus(manager,custom.code,{...custom,name:'Dağıtım',color:'#2a6FFF'})
  assert.equal(renamed.document_count,1)
  assert.equal((await statistics(s)).documents.total_generated,1)
  await assert.rejects(saveStatus(manager,custom.code,custom),{status:409})
  await assert.rejects(saveStatus(s,custom.code,renamed,true),{status:409})
  await assert.rejects(saveStatus(s,custom.code,{...renamed,replacement:'used',expected_document_count:0},true),{status:409})
  await assert.rejects(saveStatus(s,custom.code,{...renamed,replacement:custom.code},true),/hedef/)
  await assert.rejects(saveStatus(manager,custom.code,{...renamed,replacement:'cancelled'},true),{status:403})
  await saveStatus(s,custom.code,{...renamed,replacement:'cancelled',reason:'Kontrol'},true)
  assert.equal((await documentDetail(s,doc.id)).cancellation_reason,'Kontrol')
  assert.equal((await statistics(s)).documents.cancelled_count,1)
  await assert.rejects(setStatus(operator,[{id:doc.id}],custom.code),/durum/i)
  await checkIntegrity(db)
})

test('category removal moves formats, preserves revisions and updates the category of existing documents', async()=>{
  const s = await createDemo()
  const [source] = await categoryList(s)
  const first = (await history(s)).data[0]
  const original = await detail(s,first.format)
  assert.equal(source.format_count,1)
  assert.equal(source.document_count,3)
  const target = (await saveCategory(s,undefined,{name:'Yeni',code:'YENI'}))!
  await assert.rejects(saveCategory(s,source.id,{revision:source.revision},true),{status:409})
  await assert.rejects(saveCategory(s,source.id,{revision:source.revision,replacement:source.id},true))
  const move = {revision:source.revision,replacement:target.id,expected_format_count:1,expected_document_count:3}
  await assert.rejects(saveCategory(s,source.id,{...move,expected_format_count:0},true),{status:409})
  await assert.rejects(saveCategory(s,source.id,{...move,expected_document_count:4},true),{status:409})
  await saveCategory(s,source.id,move,true)
  assert.equal((await documentDetail(s,first.id)).category_name,'Yeni')
  assert.equal((await history(s,{category:target.id})).pagination.count,3)
  assert.equal((await versions(s,original.id)).length,2)
  await assert.rejects(saveFormat(s,'edit',original.id,original),{status:409})
  await saveCategory(s,target.id,{revision:target.revision,replacement:null},true)
  assert.equal((await detail(s,original.id)).category,null)
  assert.equal((await documentDetail(s,first.id)).category_name,null)
  await checkIntegrity(s.db)
})

test('category transfer with more than one page of revisions recovers before publishing',async()=>{
  const s = await createDemo()
  const {db} = s
  const [source] = await categoryList(s)
  const format = (await history(s)).data[0].format
  for (let i=0;i<52;i++) await saveFormat(s,'duplicate',format)
  const write = db.update.bind(db)
  let transfers = 0
  db.update = async (table,row,changes)=>{
    const result = await write(table,row,changes)
    if (table===lists.Formats && ++transfers===51) throw new SpError('Kesinti',503,true)
    return result
  }
  await assert.rejects(saveCategory(s,source.id,{...source,replacement:null},true),/Kesinti/)
  assert.equal((await categoryList(s))[0].format_count,53)
  assert.equal((await history(s,{category:source.id})).pagination.count,3)
  await recover(s,await gate(db))
  assert.equal((await categoryList(s)).length,0)
  assert.equal((await history(s,{category:source.id})).pagination.count,0)
  assert.equal((await versions(s,format)).length,2)
  assert.ok((await db.rows(lists.Formats)).every(row=>row.CategoryLookupId===null && row.NumCategory===null))
  await checkIntegrity(db)
})

for (const phase of ['staging','published']) {
  test('large status transfer publishes once and resumes after interruption in '+phase,async()=>{
    const s = await createDemo()
    const {db} = s
    const format = (await history(s)).data[0].format
    const custom = await saveStatus(s,undefined,{name:'Bekliyor'})
    const first = await issue(s,format,{count:100})
    const second = await issue(s,format,{count:11})
    await setStatus(s,first,custom.code)
    await setStatus(s,second,custom.code)
    const write = db.update.bind(db)
    let transfers = 0
    db.update = async (table,row,changes)=>{
      const result = await write(table,row,changes)
      if (table===lists.Documents && ++transfers===(phase==='staging'?101:112)) {
        throw new SpError('Kesinti',503,true)
      }
      return result
    }
    await assert.rejects(saveStatus(s,custom.code,{...custom,replacement:'used'},true),/Kesinti/)
    const snapshot = await gate(db)
    assert.equal(pending(snapshot)?.phase,phase)
    assert.equal((await history(s,{status:custom.code})).pagination.count,phase==='staging'?111:0)
    assert.equal((await statusList(s)).some(def=>def.code===custom.code),phase==='staging')
    await recover(s,snapshot)
    assert.equal((await statistics(s)).documents.used_count,111)
    assert.equal((await history(s)).pagination.count,114)
    assert.ok((await documentDetail(s,first[0].id)).used_at)
    assert.equal(decode((await byKey(db,'Sequences','counts'))!.NumData).used,111)
    await checkIntegrity(db)
  })
}
