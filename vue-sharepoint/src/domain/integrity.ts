import { type Row, type Store, SpError } from '../sharepoint/store.ts'
import { checkRoles, upgradeBulkGeneration } from './access.ts'
import { counts, dayKey, statusTotals } from './counters.ts'
import { gate } from './publication.ts'
import { assertColumns, attachmentColumns, relations } from './relations.ts'
import { canonical, decode, encode, fail, hash, lists, schemaVersion, seedStatuses, type Table } from './schema.ts'
import { statusCatalog } from './statuses.ts'
import { numbered } from './documents.ts'
import { revisionKey, validName, validRevision } from './documentFields.ts'

// NumNumber is unique. Every later row must occupy a distinct slot from 2
// through the original's latest revision. The final balance detects gaps
// without retaining a map of every document on a large site.
async function revisionBalance(db:Store,row:Row,data:Record<string,any>) {
  const revision = data.revision_number??1
  const nameRevision = data.name_revision??0
  const digest = await hash(data.document_number)
  if (!validRevision(revision) || row.NumNumber!==revisionKey(digest,revision) ||
      !validName(data.document_name??'') || (nameRevision!==0 && !validRevision(nameRevision)))
    fail('Numara özeti veya belge alanları geçersiz.',409)
  if (revision===1) {
    const latest = data.latest_revision??1
    if (!validRevision(latest) || (data.is_latest??true)!==(latest===1)) fail('Geçersiz revizyon bağlantısı.',409)
    return latest-1
  }
  const root = await numbered(db,digest)
  const first = root?.NumData && decode(root.NumData)
  if (!first || first.format!==data.format || first.document_number!==data.document_number ||
      !validRevision(first.latest_revision) || revision>first.latest_revision || data.is_historical ||
      data.is_latest!==(revision===first.latest_revision) || data.sequence_value!==first.sequence_value)
    fail('Belge revizyonu ilk kayıtla eşleşmiyor.',409)
  return -1
}

const tables: Table[] = ['Categories','DocumentStatuses','Formats','FormatVersions','Sequences','Documents','Attachments']

// Keep memory bounded, even for installations above the list-view threshold.
async function* windows(db:Store,table:Table) {
  const list = lists[table]
  const [last] = await db.rows(list,{select:['Id'],orderBy:'Id desc',top:1})
  for (let start=1;start<=(last?.Id??0);start+=500) {
    yield await db.rows(list,{filter:'Id ge '+start+' and Id le '+(start+499)})
  }
}

// Publication keys are hashes. This reserved marker is only resumable by KUR,
// never by the recovery path for an interrupted user operation.
const calendarUpgrade = 'upgrade:calendar:13'

export function assertUpgradeReady(start:Row) {
  if (!start.NumPending) return
  if (start.NumPending===calendarUpgrade && start.NumSchema!==schemaVersion && !start.NumNext) return
  fail('Önce bekleyen işlemi mevcut uygulama sürümünde tamamlayın.',409)
}

async function finishUpgrade(db:Store,start:Row,stats:Awaited<ReturnType<typeof counts>>,days:Record<string,number>) {
  let lock = start
  const rebuild = canonical(stats.value.days)!==canonical(days)
  if (rebuild) {
    const row = stats.row ?? fail('Belge sayacı bulunamadı.',409)
    const NumData = encode({...stats.value,days})
    if (NumData.length>63000) fail('Günlük belge toplamları alan sınırını aşıyor.',409)
    // Acquire only after the integrity scan succeeds. Replace rather than
    // increment so that a lost write response can be retried without duplicates.
    if (!lock.NumPending) lock = await db.update(lists.Sequences,start,{NumPending:calendarUpgrade})
    if (lock.NumPending!==calendarUpgrade) fail('Yükseltme kilidi değişti.',409)
    const saved = await db.update(lists.Sequences,row,{NumData})
    if (saved.NumData!==NumData || saved.NumPending) fail('Günlük belge toplamları doğrulanamadı.',409)
  }
  await db.update(lists.Sequences,lock,{NumSchema:schemaVersion,NumPending:null})
  return rebuild ? 1 : 0
}

async function inspect(db:Store,install:boolean) {
  const start = await gate(db)
  assertUpgradeReady(start)
  const backfill = install && !start.NumSchema
  if (start.NumSchema!==schemaVersion) {
    if (!install || (start.NumSchema && !['2','3','4','5','6','7','8','9','10','11','12'].includes(start.NumSchema))) fail('Desteklenmeyen şema sürümü.',409)
    if (!start.NumSchema || start.NumSchema==='2') await seedStatuses(db)
    // A manager's grant may have been deliberately revoked after the v6 upgrade.
    if (!start.NumSchema || ['2','3','4','5'].includes(start.NumSchema)) await upgradeBulkGeneration(db)
  }
  await checkRoles(db)
  const links = relations(db)
  const stats = await counts(db,start)
  const totals = stats.value
  const days:Record<string,number> = {}
  const outstanding = {...totals.formats}
  const statuses = statusTotals(totals)
  const definitions = await statusCatalog(db,start)
  if (Object.keys(statuses).some(code=>!definitions.has(code))) fail('Durum tanımı eksik.',409)
  let checked = 0
  let updated = 0
  let missingRevisions = 0

  async function inspectRow(table:Table,row:Row) {
    const resuming = table==='Sequences' && row.Id===start.Id && row.NumPending===calendarUpgrade && row.etag===start.etag
    if ((row.NumPending && !resuming) || !row.NumData) fail('Tamamlanmamış kayıt.',409)
    const data = decode(row.NumData)
    if (table==='Attachments' && row.NumDocument==='probe' && data.probe===true) return
    const expected = await links.columns(table,row.NumKey,data)
    if (table==='Documents') {
      const balance = await revisionBalance(db,row,data)
      missingRevisions += balance
      if (Math.floor(Date.parse(row.NumDate)/1000)!==Math.floor(Date.parse(data.generated_at)/1000))
        fail('Numara özeti veya tarih eşleşmiyor.',409)
      if (!Object.hasOwn(statuses,data.status) || !Object.hasOwn(outstanding,data.format))
        fail('Durum veya format sayacı bulunamadı.',409)
      statuses[data.status]--
      outstanding[data.format]--
      if (start.NumSchema!==schemaVersion) {
        const day = dayKey(new Date(data.generated_at))
        days[day] = (days[day]??0)+1
      }
    }
    if (table==='Attachments') {
      if (!/^[1-9]\d*$/.test(row.NumDocument) || data.id!==row.NumKey) fail('Geçersiz ek bağlantısı.',409)
      const parent = await db.get(lists.Documents,Number(row.NumDocument))
      if (!parent.NumData || parent.NumPending) fail('Ek için geçerli belge yok.',409)
      Object.assign(expected,attachmentColumns(parent,data))
    }
    const patch:Record<string,unknown> = {}
    for (const [field,value] of Object.entries(expected)) {
      if ((row[field]??null)===value) continue
      // Never repoint an existing link. Only fill missing columns or the
      // previous machine-generated title after the owner confirms KUR.
      if (!backfill || (row[field]!=null && !(field==='Title' && row.Title===row.NumKey)))
        fail('Beklenmeyen değer · '+field,409)
      patch[field] = value
    }
    if (Object.keys(patch).length) {
      assertColumns(await db.update(lists[table],row,patch),expected)
      updated++
    }
    checked++
  }
  for (const table of tables) {
    for await (const rows of windows(db,table)) {
      for (let i=0;i<rows.length;i+=5) {
        const done = await Promise.allSettled(rows.slice(i,i+5).map(async row=>{
          try { await inspectRow(table,row) }
          catch (error) {
            const reason = error instanceof SpError?error.message:'Kayıt çözümlenemedi.'
            fail(lists[table]+' #'+row.Id+' · '+reason,409)
          }
        }))
        for (const result of done) if (result.status==='rejected') throw result.reason
      }
    }
  }
  if (missingRevisions!==0) fail('Eksik belge revizyonu bulundu.',409)
  if ([...Object.values(statuses),...Object.values(outstanding)].some(value=>value!==0))
    fail('Belge toplamları format veya durum sayaçlarıyla eşleşmiyor.',409)
  if ((await gate(db)).etag!==start.etag) fail('Denetim sırasında veri değişti. Yeniden deneyin.',409)
  if (install && start.NumSchema!==schemaVersion) updated += await finishUpgrade(db,start,stats,days)
  return {checked,updated}
}

export function checkIntegrity(db:Store) {
  return inspect(db,false)
}
export function upgrade(db:Store) {
  return inspect(db,true)
}
