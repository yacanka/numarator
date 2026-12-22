import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomBytes } from 'node:crypto'
import { MemoryStore } from '../demo/memory.ts'
import { SpError, type Row } from '../sharepoint/store.ts'
import { initializeGate, lists, type Session } from './schema.ts'
import { gate, pending, recover } from './publication.ts'
import { categoryList, detail, formatList, saveCategory, saveFormat, versions } from './catalog.ts'
import { documentDetail, issue, setNote, setStatus, validateNumber } from './documents.ts'
import { history, statistics } from './queries.ts'
import { integrationClient, registerIntegration, revokeIntegration } from './integration.ts'

async function setup(db=new MemoryStore()) {
  const s:Session = {db,user:{
    id:1,username:'test',first_name:'',last_name:'',email:'',role:'admin',is_staff:true,is_superuser:true,
  }}
  await initializeGate(db)
  const category = (await saveCategory(s,undefined,{code:'A',name:'Kategori'}))!
  const f = (await saveFormat(s,'create',undefined,{name:'Belge',code:'DOC',status:'active',category:category.id,
    segments_config:[{type:'static',config:{value:'Ö-'},order:0},{type:'sequence',config:{padding:5},order:1}],
  }))!
  return {s,db,category,f}
}

test('only bulk generation can reserve more than one number', async()=>{
  const {s,db,f} = await setup()
  const user = {...s.user,is_staff:false,is_superuser:false,permissions:['formats.view','numbers.generate']}
  const before = await gate(db)
  for (const count of [2,100]) await assert.rejects(issue({db,user},f.id,{count}),{status:403})
  assert.deepEqual(await gate(db),before)
  assert.equal((await issue({db,user},f.id))[0].document_number,'Ö-00001')
  user.permissions.push('numbers.bulk_generate')
  assert.deepEqual((await issue({db,user},f.id,{count:2})).map(d=>d.document_number),['Ö-00002','Ö-00003'])
})

function choice(key:string,group_sequence=true,codes=['A','B']) {
  return {type:'select' as const,order:0,config:{key,group_sequence,options:codes.map(code=>({label:code,code}))}}
}

test('grouped counters use only marked codes and survive reordering, retries and concurrent batches', async()=>{
  const {s,f} = await setup()
  const project = choice('project'), unit = choice('unit'), office = choice('office',false)
  const seq = {...f.segments_config[1],config:{padding:4}}
  await saveFormat(s,'edit',f.id,{segments_config:[project,unit,office,seq],sequence_start:100,sequence_step:5})
  const batch = (project:string,unit:string,office:string,key?:string)=>
    issue(s,f.id,{count:2,context_data:{project,unit,office}},key)
  const first = await batch('A','B','A','one')
  assert.deepEqual(first.map(d=>d.document_number),['ABA0100','ABA0105'])
  assert.deepEqual(await batch('A','B','A','one'),first)
  const [other,a,b] = await Promise.all([batch('A','A','A'),batch('A','B','B'),batch('A','B','A')])
  assert.equal(other[0].document_number,'AAA0100')
  assert.deepEqual([...a,...b].map(d=>Number(d.sequence_value)).sort(),[110,115,120,125])
  await saveFormat(s,'edit',f.id,{segments_config:[unit,project,office,seq]})
  assert.equal((await batch('A','B','A'))[0].document_number,'BAA0130')
  assert.equal((await detail(s,f.id)).current_sequence,null)
})

test('grouped configuration locks on successful issue, even after cancellation, but copies start unlocked',async()=>{
  const {s,f} = await setup()
  const seq = f.segments_config[1]
  const project = choice('project')
  const edit = (segments_config:typeof f.segments_config)=>saveFormat(s,'edit',f.id,{segments_config})
  await assert.rejects(edit([project]),/sıra/i)
  await assert.rejects(edit([{...seq,config:{group_sequence:true}}]))
  await assert.rejects(edit([{...project,config:{...project.config,group_sequence:'false'}},seq]))
  await edit([project,seq])
  await assert.rejects(issue(s,f.id),/seçenek/)
  await edit([seq])
  await edit([project,seq])
  const [doc] = await issue(s,f.id,{context_data:{project:'A'}})
  await setStatus(s,[{id:doc.id}],'cancelled','Test')
  for (const fields of [[seq],[choice('project',false),seq],[choice('other'),seq],[project,choice('unit'),seq],[project]]) {
    await assert.rejects(edit(fields),{status:409})
  }
  await edit([choice('project',true,['C']),seq])
  assert.equal((await issue(s,f.id,{context_data:{project:'C'}}))[0].sequence_value,'1')
  await edit([project,seq])
  assert.equal((await issue(s,f.id,{context_data:{project:'A'}}))[0].sequence_value,'2')
  const copy = (await saveFormat(s,'duplicate',f.id))!
  assert.equal(copy.total_generated,0)
  assert.equal(copy.segments_config[0].config.group_sequence,true)
  await saveFormat(s,'edit',copy.id,{segments_config:[seq]})
})

test('grouped SDK generation shares the same validated counters and receipts as the app',async()=>{
  const {s,f} = await setup()
  await saveFormat(s,'edit',f.id,{segments_config:[choice('project'),...f.segments_config]})
  const registration = await registerIntegration(s,{name:'Test',all_formats:false,allowed_formats:[f.id],
    scopes:['formats:read','numbers:generate'],expires_at:null})
  const sdk = integrationClient(async()=>s,registration.id)
  assert.equal((await sdk.format(f.code)).context_fields[0].group_sequence,true)
  const generate = (project:string)=>sdk.generate(f.code,project,{context_data:{project}})
  assert.equal((await generate('A')).sequence_value,'1')
  assert.equal((await generate('A')).sequence_value,'1')
  assert.equal((await generate('B')).sequence_value,'1')
  assert.equal((await issue(s,f.id,{context_data:{project:'A'}}))[0].sequence_value,'2')
})

test('legacy documents without group fields prevent enabling grouping',async()=>{
  const {s,f} = await setup()
  await issue(s,f.id)
  await assert.rejects(saveFormat(s,'edit',f.id,{segments_config:[choice('project'),...f.segments_config]}),{status:409})
})

test('new start applies only to groups without issues in the target period',async()=>{
  const db = new MemoryStore()
  db.now=()=>new Date('2026-06-01T12:00:00Z')
  const {s,f} = await setup(db)
  await saveFormat(s,'edit',f.id,{segments_config:[
    {type:'date',order:0,config:{format:'YYYY'}},choice('project'),f.segments_config[1]]})
  const next = async(project:string)=>(await issue(s,f.id,{context_data:{project}}))[0].sequence_value
  assert.equal(await next('A'),'1')
  await saveFormat(s,'edit',f.id,{sequence_start:50,sequence_reset_period:'yearly'})
  assert.equal(await next('A'),'2')
  assert.equal(await next('B'),'50')
  await saveFormat(s,'edit',f.id,{sequence_reset_period:'never'})
  assert.equal(await next('A'),'3')
  assert.equal(await next('B'),'51')
})

test('grouped period changes preserve each maximum across an interrupted publication',async()=>{
  const db = new Interrupted()
  let now = new Date('2026-12-31T20:59:59Z')
  db.now=()=>now
  const {s,f} = await setup(db)
  await saveFormat(s,'edit',f.id,{sequence_reset_period:'yearly',
    segments_config:[{type:'date',order:0,config:{format:'YYYY'}},choice('project'),f.segments_config[1]]})
  const generate = (project:string,count=1)=>issue(s,f.id,{context_data:{project},count})
  db.mode = 'stage'
  await assert.rejects(generate('A',3),/kayboldu/)
  await recover(s,await gate(db))
  assert.equal((await generate('B'))[0].sequence_value,'1')
  now = new Date('2026-12-31T21:00:00Z')
  assert.equal((await generate('A'))[0].sequence_value,'1')
  await saveFormat(s,'edit',f.id,{sequence_reset_period:'never'})
  assert.equal((await generate('A'))[0].sequence_value,'4')
  assert.equal((await generate('B'))[0].sequence_value,'2')
})

test('10 concurrent batches of 100 publish each sequence exactly once',async()=>{
  const {s,db,f} = await setup()
  const batches = await Promise.all(Array.from({length:10},(_,i)=>issue({...s,user:{...s.user,id:i+1}},f.id,{count:100})))
  const docs = batches.flat()
  assert.equal(new Set(docs.map(doc=>doc.document_number)).size,1000)
  assert.equal(new Set(docs.map(doc=>doc.id)).size,1000)
  assert.equal((await detail(s,f.id)).current_sequence,'1000')
  assert.equal((await statistics(s)).documents.total_generated,1000)
  assert.equal((await history(s,{page:9,page_size:100})).data.length,100)
  assert.equal((await db.rows(lists.Operations)).length,12)
  assert.equal(pending(await gate(db)),undefined)
})

test('two identical requests share the receipt, a changed payload is refused',async()=>{
  const {s,f} = await setup()
  const request = ()=>issue(s,f.id,{count:4},'retry')
  const [a,b] = await Promise.all([request(),request()])
  assert.deepEqual(a,b)
  await assert.rejects(issue(s,f.id,{count:5},'retry'),/anahtarı/)
  assert.equal((await history(s)).pagination.count,4)
})

test('bulk status uses a compact intent even for distinct large metadata',async()=>{
  const {s,f} = await setup()
  const targets = []
  for (let i=0;i<10;i++) {
    const metadata = {note:randomBytes(7000).toString('base64')}
    const rows = await issue(s,f.id,{count:10,metadata})
    targets.push(...rows)
  }
  const updated = await setStatus(s,targets.map(doc=>({id:doc.id,expected_status:doc.status})),'used')
  assert.deepEqual(updated.map(d=>d.metadata),targets.map(d=>d.metadata))
  assert.equal((await statistics(s)).documents.used_count,100)
})

class Interrupted extends MemoryStore {
  mode = ''
  writes = 0
  async create(list:string,fields:Record<string,unknown>) {
    const row = await super.create(list,fields)
    if (list===lists.Documents && ++this.writes===3 && this.mode==='stage') {
      this.mode = ''
      throw new SpError('Yanıt kayboldu',0,true)
    }
    return row
  }
  async update(list:string,row:Row,changes:Record<string,unknown>) {
    const next = await super.update(list,row,changes)
    if (list===lists.Sequences && row.NumKey==='publication' &&
      JSON.parse(next.NumData).phase===this.mode) {
      this.mode = ''
      throw new SpError('Yanıt kayboldu',0,true)
    }
    return next
  }
}
for (const phase of ['planning','stage','published']) {
  test('interrupted '+phase+' has one visible state and resumes without gaps',async()=>{
    const db = new Interrupted()
    const {s,f} = await setup(db)
    db.mode = phase
    await assert.rejects(issue(s,f.id,{count:10},'one'),/kayboldu/)
    const lock = await gate(db)
    const expected = phase==='published'?10:0
    assert.equal((await history(s)).data.length,expected)
    assert.equal((await statistics(s)).formats.total_documents,expected)
    assert.equal((await validateNumber(s,'Ö-00001')).valid,!!expected)
    const ordinary = {...s.user,is_staff:false,is_superuser:false}
    await assert.rejects(recover({db,user:ordinary},lock),{status:403})
    await assert.rejects(recover({db,user:{...ordinary,id:2}},lock),{status:403})
    assert.equal((await gate(db)).etag,lock.etag)
    await recover({db,user:{...s.user,id:2,is_superuser:false}},lock)
    await assert.rejects(recover(s,lock),/değişti/)
    const docs = await issue(s,f.id,{count:10},'one')
    assert.equal(docs.length,10)
    assert.equal((await db.rows(lists.Documents)).length,10)
    assert.equal((await issue(s,f.id))[0].sequence_value,'11')
  })
}

test('a blocked operator is warned once, then continues after administrator recovery',async t=>{
  const db = new Interrupted()
  const {s,f} = await setup(db)
  db.mode = 'stage'
  await assert.rejects(issue(s,f.id,{count:3},'first'),/kayboldu/)
  const lock = await gate(db)
  const events:string[] = []
  const operator:Session = {
    db,user:{...s.user,id:2,is_staff:false,is_superuser:false,permissions:['numbers.generate']},
    onPublicationWait:()=>{
      events.push('waiting')
      return ()=>events.push('cleared')
    },
  }
  const rows = db.rows.bind(db)
  let polls = 0
  t.mock.method(db,'rows',async (...args:Parameters<typeof rows>)=>{
    if (args[1]?.filter==="NumKey eq 'publication'" && ++polls===3) {
      events.push('recover')
      await recover(s,lock)
    }
    return rows(...args)
  })
  const docs = await issue(operator,f.id,{},'second')
  assert.deepEqual(events,['waiting','recover','cleared'])
  assert.equal(docs[0].sequence_value,'4')
  assert.deepEqual(await issue(operator,f.id,{},'second'),docs)
  assert.deepEqual(events,['waiting','recover','cleared'])
  assert.equal((await history(s)).pagination.count,4)
})

test('wait timeout clears the warning and leaves the interrupted transaction untouched',async t=>{
  const db = new Interrupted()
  const {s,f} = await setup(db)
  db.mode = 'planning'
  await assert.rejects(issue(s,f.id,{},'first'),/kayboldu/)
  const lock = await gate(db)
  let now = Date.now()
  t.mock.method(Date,'now',()=>now)
  const rows = db.rows.bind(db)
  t.mock.method(db,'rows',(...args:Parameters<typeof rows>)=>{
    if (args[1]?.filter==="NumKey eq 'publication'") now += 160000
    return rows(...args)
  })
  const events:string[] = []
  const other = {...s,user:{...s.user,id:2},onPublicationWait:()=>{
    events.push('waiting')
    return ()=>events.push('cleared')
  }}
  await assert.rejects(issue(other,f.id,{},'blocked'),{status:409,message:/Bekleme süresi doldu/})
  assert.deepEqual(events,['waiting','cleared'])
  assert.deepEqual(await gate(db),lock)
})

test('shared notes require both grants, reject invalid input and detect concurrent writes and clears',async()=>{
  const {db,s,f} = await setup()
  const [{id}] = await issue(s,f.id)
  const initial = await documentDetail(s,id)
  assert.equal(initial.note,'')
  assert.equal(initial.note_revision,0)
  assert.equal(initial.note_updated_at,null)
  const user = {...s.user,is_staff:false,is_superuser:false,permissions:['documents.view']}
  const edit = (note:string,expected_revision=0)=>setNote({db,user},id,{note,expected_revision})
  await assert.rejects(edit('forbidden'),{status:403})
  user.permissions = ['numbers.status']
  await assert.rejects(edit('forbidden'),{status:403})
  await assert.rejects(documentDetail({db,user},id),{status:403})
  user.permissions.push('documents.view')
  await assert.rejects(edit('x'.repeat(2001)),{status:400})
  await assert.rejects(edit('n',-1),{status:400})
  await assert.rejects(setNote(s,id,{note:'n',expected_revision:0,status:'used'} as any),{status:400})
  const saved = await edit('🌍'.repeat(2000))
  assert.equal(saved.note_updated_by_username,user.username)
  assert.ok(saved.note_updated_at)
  const results = await Promise.allSettled([edit('A',1),edit('B',1)])
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(results.find(r=>r.status==='rejected')?.reason.status,409)
  assert.equal((await edit('',2)).note_revision,3)
  await assert.rejects(edit('stale'),{status:409})
  assert.equal((await documentDetail(s,id)).note,'')
})

test('note recovery preserves status and metadata and keeps notes out of integrations and logs',async()=>{
  const db = new Interrupted()
  const {s,f} = await setup(db)
  const registration = await registerIntegration(s,{name:'Test',all_formats:true,allowed_formats:[],
    scopes:['numbers:read','numbers:generate'],expires_at:null})
  const sdk = integrationClient(async()=>s,registration.id)
  const generate = ()=>sdk.generate(f.code,'one',{metadata:{field:'value'}})
  const {id,document_number} = await generate()
  const note = 'internal-note'
  db.mode='staging'
  await assert.rejects(setNote(s,id,{note,expected_revision:0}),/kayboldu/)
  assert.equal((await documentDetail(s,id)).note,'')
  await recover(s,await gate(db))
  assert.equal((await documentDetail(s,id)).note,note)
  await setStatus(s,[{id}],'used')
  db.mode='published'
  await assert.rejects(setNote(s,id,{note:note+'2',expected_revision:1}),/kayboldu/)
  assert.equal((await documentDetail(s,id)).note,note+'2')
  await recover(s,await gate(db))
  const current = await documentDetail(s,id)
  assert.equal(current.note_revision,2)
  assert.equal(current.status,'used')
  assert.deepEqual(current.metadata,{field:'value'})
  for (const data of [await generate(),await sdk.document(id),await sdk.history(),await sdk.validate(document_number),
    await db.rows(lists.AuditLogs),await db.rows(lists.Operations)]) {
    assert.doesNotMatch(JSON.stringify(data),/internal-note|shared_note|note_revision|note_updated/)
  }
})

test('note recovery rejects a plan that would overwrite lifecycle fields',async()=>{
  const db = new Interrupted()
  const {s,f} = await setup(db)
  const [{id}] = await issue(s,f.id)
  db.mode='staging'
  await assert.rejects(setNote(s,id,{note:'test',expected_revision:0}),/kayboldu/)
  const lock = await gate(db)
  const plan = JSON.parse(lock.NumNext)
  plan.changes[0].value.status = 'used'
  const altered = await db.update(lists.Sequences,lock,{NumNext:JSON.stringify(plan)})
  await assert.rejects(recover(s,altered),{status:409})
  const doc = await documentDetail(s,id)
  assert.equal(doc.status,'active')
  assert.equal(doc.note,'')
})

test('bulk status verifies every source, hides partial updates, updates counts on recovery',async()=>{
  const db = new Interrupted()
  const {s,f} = await setup(db)
  const docs = await issue(s,f.id,{count:100})
  const targets = docs.map(d=>({id:d.id,expected_status:d.status}))
  await assert.rejects(setStatus(s,[...targets.slice(0,99),{id:docs[99].id,expected_status:'used'}],'cancelled'),/değişti/)
  assert.equal((await history(s,{status:'active'})).pagination.count,100)
  db.mode='published'
  await assert.rejects(setStatus(s,targets,'cancelled','Kontrol'),/kayboldu/)
  assert.equal((await history(s,{status:'active'})).pagination.count,0)
  assert.equal((await statistics(s)).documents.cancelled_count,100)
  await recover(s,await gate(db))
  assert.equal((await documentDetail(s,docs[0].id)).cancellation_reason,'Kontrol')
  await assert.rejects(setStatus(s,[targets[0],targets[0]],'used'),/farklı/)
  const [r] = await setStatus(s,[{id:docs[0].id,expected_status:'cancelled'}],'expired')
  assert.equal(r.cancelled_at,null)
  assert.equal(r.cancellation_reason,'')
})

test('guided generation checks the selected revision before allocating a number', async () => {
  const {s, f} = await setup()
  const changed = (await saveFormat(s, 'edit', f.id, {name:'Güncel'}))!
  await assert.rejects(issue(s, f.id, {expected_revision:f.revision}), {status:409})
  assert.equal((await history(s)).pagination.count, 0)
  const [doc] = await issue(s, f.id, {expected_revision:changed.revision})
  assert.equal(doc.document_number, 'Ö-00001')
})

test('segment descriptions survive copying and versioning without reserving a sequence', async () => {
  const {s, f} = await setup()
  const field = {type:'context' as const, order:0, description:'Proje kodunu girin.', config:{key:'project'}}
  await saveFormat(s, 'edit', f.id, {segments_config:[field, f.segments_config[1]]})
  const copy = (await saveFormat(s, 'duplicate', f.id))!
  assert.equal(copy.segments_config[0].description, field.description)
  const [version] = await versions(s, f.id)
  assert.deepEqual(version.segments_config[0], field)
  assert.equal((await history(s)).pagination.count, 0)
  assert.equal((await issue(s, f.id, {context_data:{project:'doc'}}))[0].document_number, 'DOC00001')
})

test('catalog, versions, stale edits, filters and cross-format collisions',async()=>{
  const {s,f,category} = await setup()
  assert.equal((await categoryList(s))[0].id,category.id)
  assert.equal((await formatList(s,{category:category.id,search:'bel'})).pagination.count,1)
  const copy = (await saveFormat(s,'duplicate',f.id))!
  assert.equal(copy.status,'draft')
  await assert.rejects(issue(s,copy.id),/aktif/)
  await saveFormat(s,'activate',copy.id)
  await assert.rejects(saveFormat(s,'edit',copy.id,copy),/değişti/)
  assert.equal((await versions(s,copy.id)).length,2)
  await issue(s,f.id,{count:2})
  assert.equal((await issue(s,copy.id))[0].sequence_value,'3')
  await assert.rejects(saveFormat(s,'delete',copy.id),/silinemez/)
  await assert.rejects(saveCategory(s,category.id,{},true),/bağlı/)
  const extra = (await saveFormat(s,'duplicate',copy.id))!
  await saveFormat(s,'delete',extra.id)
  assert.equal((await formatList(s)).pagination.count,2)
  await assert.rejects(saveFormat(s,'create',undefined,{...f,revision:undefined}),/kullanılıyor/)
  assert.equal((await history(s,{category:category.id,search:'ö-0000'})).pagination.count,3)
  assert.equal((await history(s,{format_id:f.id,generated_by:s.user.id})).pagination.count,2)
  await assert.rejects(history(s,{format_id:f.id,page:3,page_size:1}),{status:404})
  await assert.rejects(history(s,{page_size:2.5}),/Geçersiz sayfa/)
  assert.equal((await validateNumber(s,'ö-00001')).exists,false)
  assert.equal((await detail(s,f.id)).total_generated,2)
  const restricted = {...s,user:{...s.user,is_staff:false,is_superuser:false,permissions:[]}}
  await assert.rejects(issue(restricted,f.id),/yetkiniz/)
  await assert.rejects(saveFormat(restricted,'activate',f.id),/yetkiniz/)
  for (const count of [0,-1,1.1,101]) await assert.rejects(issue(s,f.id,{count}),/100/)
})

test('Istanbul date rollover and switching reset periods maintain prior maxima',async()=>{
  const db = new MemoryStore()
  let now = new Date('2026-12-31T20:59:59Z')
  db.now=()=>now
  const {s,f} = await setup(db)
  await saveFormat(s,'edit',f.id,{sequence_reset_period:'daily',sequence_step:2,
    segments_config:[{type:'date',config:{format:'YYYYMMDD'},order:0},...f.segments_config.map(x=>({...x,order:x.order+1}))]})
  assert.equal((await issue(s,f.id,{count:5}))[4].sequence_value,'9')
  now = new Date('2026-12-31T21:00:00Z')
  assert.equal((await issue(s,f.id))[0].sequence_value,'1')
  await saveFormat(s,'edit',f.id,{sequence_reset_period:'never'})
  assert.equal((await issue(s,f.id))[0].sequence_value,'11')
  const stats = (await statistics(s)).documents
  assert.equal(stats.this_month_count,2)
  assert.equal(stats.today_count,2)
  assert.equal(stats.activity.length,365)
  assert.equal(stats.this_week_count,7)
  assert.equal((await history(s,{date_from:'2026-12-31',date_to:'2026-12-31'})).pagination.count,5)
})

test('integration policies, allowed formats, idempotency, validation, status and revocation',async()=>{
  const {s,f} = await setup()
  const other = (await saveFormat(s,'duplicate',f.id))!
  await saveFormat(s,'activate',other.id)
  const registration = await registerIntegration(s,{name:'Örnek',all_formats:false,allowed_formats:[f.id],
    scopes:['formats:read','numbers:generate','numbers:read','numbers:status'],expires_at:null})
  const client = integrationClient(async()=>s,registration.id)
  assert.deepEqual((await client.formats()).map(d=>d.code),['DOC'])
  assert.equal((await client.format('DOC')).name,f.name)
  assert.equal(await client.preview('DOC'),'Ö-00001')
  await assert.rejects(client.generate(other.code,'a'),/bulunamadı/)
  const first = await client.generate('DOC','a',{external_reference:'1'})
  assert.equal((await client.generate('DOC','a',{external_reference:'1'})).id,first.id)
  await assert.rejects(client.generate('DOC','a',{external_reference:'2'}),/anahtarı/)
  const [blocked] = await issue(s,other.id)
  await assert.rejects(client.document(blocked.id),/bulunamadı/)
  assert.equal((await client.history()).pagination.count,1)
  assert.equal((await client.validate(blocked.document_number)).exists,false)
  assert.equal((await client.validate(first.document_number)).valid,true)
  assert.deepEqual(await client.status(first.id,'used'),{id:first.id,status:'used',valid:false})
  await client.status(first.id,'used')
  await assert.rejects(client.status(first.id,'cancelled'),/değişti/)
  await revokeIntegration(s,registration.id)
  await assert.rejects(client.formats(),/izin/)
  await assert.rejects(client.generate('DOC','a',{external_reference:'1'}),/izin/)
})
