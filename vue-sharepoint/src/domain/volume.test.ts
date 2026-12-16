import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MemoryStore, matchesFilter } from '../demo/memory.ts'
import type { Query,Row } from '../sharepoint/store.ts'
import { createDemo } from '../demo/seed.ts'
import { history, scan } from './queries.ts'
import { catalog } from './catalog.ts'
import { gate } from './publication.ts'
import { decode, encode, lists } from './schema.ts'

for (const count of [50000,500000]) {
  test('bounded history scans '+count+' rows across disjoint ID windows',async()=>{
    const s = await createDemo()
    const db = s.db as MemoryStore
    const original = db.rows.bind(db)
    const template = (await original(lists.Documents))[0]
    const data = decode(template.NumData)
    let next = count
    let windows = 0
    // Generate only the rows of each requested window. No large live site is needed.
    db.rows = async (list:string,q:Query={})=>{
      if (list!==lists.Documents) return original(list,q)
      assert.equal(q.orderBy,'Id desc')
      if (q.top===1) return [{...template,Id:count}]
      const bounds = /^Id ge (\d+) and Id le (\d+)$/.exec(q.filter??'')
      assert.ok(bounds)
      const [,low,high] = bounds.map(Number)
      assert.equal(high,next)
      assert.ok(high-low<2000 && low>=1)
      windows++
      const rows:Row[] = []
      for (let i=high;i>=low;i--) {
        const NumData = i%10000===0 ? encode({...data,document_number:'MATCH-'+i}) : template.NumData
        rows.push({...template,Id:i,NumData})
      }
      next=low-1
      return rows
    }
    const result = await history(s,{search:'match-',page_size:2,page:2})
    assert.equal(next,0)
    assert.equal(windows,count/2000)
    assert.equal(result.pagination.count,count/10000)
    assert.deepEqual(result.data.map(doc=>doc.id),[String(count-20000),String(count-30000)])
  })
}

test('history and report scans narrow each window by exact fields, escape references and keep partial matching local',async()=>{
  const s = await createDemo()
  const db = s.db
  const raw = db.rows.bind(db)
  const [row] = await raw(lists.Documents)
  const doc = decode(row.NumData)
  const reference = "A' and Id eq '0"
  const number = "R'001"
  const generated_at = '2026-03-01T21:00:00.000Z'
  await db.update(lists.Documents,row,{
    NumDocumentNumber:number,NumDate:generated_at,NumReference:reference,NumStatus:'active',NumActor:'1',
    NumData:encode({...doc,document_number:number,generated_at,external_reference:reference}),
  })
  const seen:string[] = []
  db.rows = async (list,q={})=>{
    if (list===lists.Documents && q.filter) seen.push(q.filter)
    return raw(list,q)
  }
  const filters = {format_id:doc.format,status:'active',generated_by:1,external_reference:reference,
    document_number:number,date_from:'2026-03-02',date_to:'2026-03-02',search:"r'0"}
  const page = await history(s,filters)
  assert.deepEqual(page.data.map(d=>d.document_number),[number])
  const snap = await gate(db)
  const source = await catalog(db,snap)
  const reportRows = []
  for await (const item of scan(s,snap,source,filters)) reportRows.push(item)
  assert.deepEqual(reportRows,page.data)
  const expected = "Id ge 1 and Id le 3 and NumFormat eq '"+doc.format+"' and NumStatus eq 'active'"+
    " and NumActor eq '1' and NumReference eq 'A'' and Id eq ''0' and NumDocumentNumber eq 'R''001'"+
    " and NumDate ge datetime'2026-03-01T21:00:00Z' and NumDate lt datetime'2026-03-02T21:00:00Z'"
  assert.deepEqual(seen,[expected,expected])
  assert.equal((await history(s,{...filters,search:'other'})).pagination.count,0)
  assert.equal((await history(s,{external_reference:''})).pagination.count,2)
  assert.equal(seen.at(-1),'Id ge 1 and Id le 3')
})

test('a published status can be visible before indexed fields are compacted',async()=>{
  const s = await createDemo()
  const {db} = s
  const [row] = await db.rows(lists.Documents)
  const doc = decode(row.NumData)
  const token = crypto.randomUUID()
  await db.update(lists.Documents,row,{
    NumStatus:'active',NumPending:token,NumNext:encode({...doc,status:'used'}),
  })
  await db.update(lists.Sequences,await gate(db),{
    NumPending:token,NumData:encode({phase:'published',revision:42}),
  })
  const raw = db.rows.bind(db)
  db.rows = async (list,q={})=>{
    if (list===lists.Documents && q.filter) assert.equal(q.filter,'Id ge 1 and Id le 3')
    return raw(list,q)
  }
  assert.equal((await history(s,{format_id:doc.format,status:'used'})).pagination.count,1)
  assert.equal((await history(s,{status:'active'})).pagination.count,2)
})

test('sparse indexed history across 500,000 IDs transfers only matches and unfiltered history stops early',async()=>{
  const s = await createDemo()
  const {db} = s
  const original = db.rows.bind(db)
  const [template] = await original(lists.Documents)
  const doc = decode(template.NumData)
  const observed:string[] = []
  let transferred = 0
  db.rows = async (list,q={})=>{
    if (list!==lists.Documents) return original(list,q)
    if (q.top===1) return [{...template,Id:500000}]
    assert.deepEqual(q.select,['NumData','NumNext','NumPending'])
    const filter = q.filter!
    observed.push(filter)
    const end = Number(/Id le (\d+)/.exec(filter)![1])
    const status = end%10000===0?'used':'active'
    const row = {...template,Id:end,NumStatus:status,NumData:encode({...doc,status})}
    if (!matchesFilter(row,filter)) return []
    transferred++
    return [row]
  }
  const sparse = await history(s,{status:'used',page_size:2,page:2})
  assert.equal(observed.length,250)
  assert.ok(observed.every(f=>f.endsWith(" and NumStatus eq 'used'")))
  assert.equal(transferred,50)
  assert.equal(sparse.pagination.count,50)
  assert.deepEqual(sparse.data.map(doc=>doc.id),['480000','470000'])
  observed.length = 0
  await history(s,{page_size:1})
  assert.deepEqual(observed,['Id ge 499901 and Id le 500000'])
})
