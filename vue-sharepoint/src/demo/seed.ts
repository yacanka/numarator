import { MemoryStore } from './memory.ts'
import { initializeGate } from '../domain/schema.ts'
import { seedAccess, resolveUser } from '../domain/access.ts'
import { saveCategory, saveFormat } from '../domain/catalog.ts'
import { issue } from '../domain/documents.ts'

export async function createDemo() {
  const db = new MemoryStore()
  await seedAccess(db)
  await initializeGate(db)
  const user = await resolveUser(db,{Id:1,LoginName:'demo',Title:'Deneme Kullanıcısı',Groups:[],isOwner:true})
  const s = {db,user}
  const category = await saveCategory(s,undefined,{name:'Yazışmalar',code:'YAZI'})
  const f = await saveFormat(s,'create',undefined,{
    name:'Giden Evrak',code:'EVRAK',description:'Yıllık evrak numarası',category:category!.id,
    status:'active',sequence_reset_period:'yearly',
    segments_config:[
      {type:'static',order:0,config:{value:'EVR-'}},
      {type:'date',order:1,config:{format:'YYYY'}},
      {type:'separator',order:2,config:{value:'-'}},
      {type:'sequence',order:3,config:{padding:5}},
    ],
  })
  await issue(s,f!.id,{count:3})
  return s
}
