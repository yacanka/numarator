import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MemoryStore } from '../demo/memory.ts'
import type { Query,Row } from '../sharepoint/store.ts'
import { createDemo } from '../demo/seed.ts'
import { history } from './queries.ts'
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
