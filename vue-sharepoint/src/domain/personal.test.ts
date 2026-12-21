import assert from 'node:assert/strict'
import { test } from 'node:test'
import { strFromU8, unzipSync } from 'fflate'
import { server } from '../../test-support/sharepoint.ts'
import { createDemo } from '../demo/seed.ts'
import { Workbook } from '../files/workbook.ts'
import { catalog, formatList, saveFormat } from './catalog.ts'
import { issue, setStatus } from './documents.ts'
import { setFavorite } from './favorites.ts'
import { integrationClient, registerIntegration } from './integration.ts'
import { gate } from './publication.ts'
import { creators, history, recent, scan } from './queries.ts'
import { create, decode, groups, initializeGate, lists, schema, type Session } from './schema.ts'

const restricted = (s:Session,...permissions:string[])=>({
  ...s,user:{...s.user,is_staff:false,is_superuser:false,permissions},
})

test('favorites are private, reversible and ordered before filtering and pagination',async()=>{
  const s = await createDemo()
  const {db} = s
  const spec = schema.find(list=>list.title===lists.Favorites)!
  assert.equal(spec.ownItems,true)
  assert.deepEqual(spec.read,[])
  assert.deepEqual(spec.write,[groups.writer,groups.admin])
  assert.equal(spec.fields[0].unique,false)
  const operator = restricted(s,'formats.view','numbers.generate')
  const other = {...s,user:{...s.user,id:2}}
  const item = decode((await db.rows(lists.Formats))[0].NumData)
  for (let i=1;i<=100;i++) {
    const id = crypto.randomUUID()
    await create(db,'Formats',id,{...item,id,code:'D'+i,name:'Yeni '+i})
  }
  const production = {production:1,page_size:100}
  const [last] = (await formatList(operator,{...production,page:2})).data
  assert.equal(last.id,item.id)
  assert.deepEqual(await setFavorite(operator,item.id,true),{is_favorite:true})
  const first = (await formatList(operator,production)).data[0]
  assert.equal(first.id,item.id)
  assert.equal(first.is_favorite,true)
  assert.equal((await formatList(other,production)).data[0].is_favorite,false)
  assert.equal((await formatList(operator,{search:'Yeni',production:1})).data[0].code,'D100')
  assert.equal((await formatList(s)).data[0].code,'D100')
  const second = (await formatList(s)).data[3]
  await setFavorite(operator,second.id,true)
  await setFavorite(operator,item.id,true)
  assert.deepEqual((await formatList(s,production)).data.slice(0,2).map(f=>f.id),[second.id,item.id])
  await setFavorite(operator,second.id,false)
  await setFavorite(operator,second.id,false)
  assert.equal((await formatList(s,production)).data[0].id,item.id)
  await saveFormat(s,'deactivate',item.id)
  assert.equal((await formatList(s,production)).pagination.count,100)
  await assert.rejects(setFavorite(operator,item.id,true),{status:404})
  await assert.rejects(setFavorite(operator,item.id,'false'),{status:400})
  await assert.rejects(setFavorite(restricted(s,'formats.view'),item.id,false),{status:403})
  await assert.rejects(formatList(restricted(s,'formats.view'),production),{status:403})
  const [row] = await db.rows(lists.Favorites)
  await db.update(lists.Favorites,row,{AuthorId:2})
  await assert.rejects(formatList(operator,production),{status:403})
  await assert.rejects(setFavorite(operator,item.id,false),{status:403})
})

test('favorites merge concurrent edits over SharePoint REST and leave issuance untouched',async()=>{
  const {db} = server()
  await initializeGate(db)
  const s = {...await createDemo(),db}
  const ids:string[] = []
  for (const code of ['A','B','C']) {
    const f = await saveFormat(s,'create',undefined,{code,name:code,status:'active',
      segments_config:[{type:'sequence',order:0,config:{}}]})
    ids.push(f!.id)
  }
  await Promise.all(ids.slice(0,2).map(id=>setFavorite(s,id,true)))
  assert.equal((await db.rows(lists.Favorites)).length,1)
  const before = await gate(db)
  await Promise.all([setFavorite(s,ids[0],false),setFavorite(s,ids[2],true)])
  const list = await formatList(s,{production:1})
  assert.deepEqual(list.data.map(f=>[f.id,f.is_favorite]),[[ids[2],true],[ids[1],true],[ids[0],false]])
  assert.deepEqual(await gate(db),before)
  assert.deepEqual(await db.rows(lists.Documents),[])
})

test('recent, all and creator filters distinguish interactive and integration records before limiting rows',async()=>{
  const s = await createDemo()
  const {db} = s
  const [f] = (await formatList(s)).data
  const other = {...s,user:{...s.user,id:2,username:'DOMAIN\\demo'}}
  const integration = await registerIntegration(s,{name:'Test',scopes:['numbers:generate'],
    allowed_formats:[f.id],all_formats:false,expires_at:null})
  const client = integrationClient(async()=>s,integration.id)
  assert.deepEqual(await recent(other,'mine'),[])
  await issue(s,f.id,{count:3})
  const generated = await client.generate(f.code,'automatic')
  await setStatus(s,[{id:generated.id}],'used')
  const [foreign] = await issue(other,f.id)
  assert.deepEqual((await recent(s,'mine')).map(doc=>doc.id),['6','5','4','3','2'])
  assert.deepEqual((await recent(s,'all')).map(doc=>doc.id),['8','7','6','5','4'])
  assert.deepEqual((await recent(other,'mine')).map(doc=>doc.id),['8'])
  assert.deepEqual(await creators(restricted(s,'documents.view')),[{id:1,username:'demo'},{id:2,username:'demo'}])
  await assert.rejects(recent(s,'invalid'),{status:400})
  await assert.rejects(recent(restricted(s,'documents.view'),'all'),{status:403})
  await assert.rejects(recent(restricted(s,'dashboard.view'),'mine'),{status:403})
  await assert.rejects(recent({...s,user:{...s.user,id:0}},'mine'),{status:403})
  await assert.rejects(creators(restricted(s,'dashboard.view')),{status:403})

  const filter = {generated_by:s.user.id}
  const mine = (await history(s,filter)).data
  assert.deepEqual(mine.map(doc=>doc.id),['7','6','5','4','3','2','1'])
  const snap = await gate(db)
  const workbook = new Workbook(filter,db.now())
  for await (const doc of scan(s,snap,await catalog(db,snap),filter)) workbook.append([doc])
  const archive = unzipSync(new Uint8Array(await workbook.finish().arrayBuffer()))
  const sheet = strFromU8(archive['xl/worksheets/sheet1.xml'])
  assert.match(sheet,/Kullanıcı No = 1/)
  assert.ok(mine.every(doc=>sheet.includes(doc.document_number)))
  assert.ok(!sheet.includes(foreign.document_number))
})

test('creator choices hide staged documents and support cancellation',async()=>{
  const s = await createDemo()
  await s.db.create(lists.Documents,{NumActor:'7',NumLogin:'pending',NumPending:'unfinished',NumNext:'{}'})
  assert.deepEqual(await creators(s),[{id:1,username:'demo'}])
  await assert.rejects(creators(s,AbortSignal.abort()),{name:'AbortError'})
})
