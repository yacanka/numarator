import { byKey, create, decode, encode, fail, lists, requireGrant, type Session } from './schema.ts'
import { catalog } from './catalog.ts'
import { consistent } from './publication.ts'
import { documentDetail, documentId, issue, readDocument, setStatus, validateNumber, type Issue } from './documents.ts'
import { history, type Filters } from './queries.ts'
import { renderNumber } from '../engine/index.ts'

export const scopes = {
  'formats:read':'Aktif formatları listeleme ve önizleme',
  'numbers:generate':'Numara üretme',
  'numbers:read':'Geçmiş, detay ve doğrulama',
  'numbers:status':'Kullanıldı veya iptal edildi olarak işaretleme',
}
type Scope = keyof typeof scopes
type Policy = {name:string;scopes:Scope[];allowed_formats:string[];all_formats:boolean;expires_at:string|null}
type Integration = Policy & {id:string;created_by:number;created_at:string;revoked_at:string|null}
function admin(s:Session) {
  if (!s.user.is_staff) fail('Yönetici yetkisi gerekli.',403)
}
export async function integrationList(s:Session) {
  admin(s)
  return (await s.db.rows(lists.Integrations,{orderBy:'Id desc'})).map(row=>decode<Integration>(row.NumData))
}
function verifyPolicy(p:Policy) {
  if (!Array.isArray(p.scopes) || !p.scopes.length || !p.scopes.every(scope=>Object.hasOwn(scopes,scope)))
    fail('Bir veya daha fazla geçerli yetki seçin.')
  if (!Array.isArray(p.allowed_formats) || (p.all_formats!==true && !p.allowed_formats.length))
    fail('İzin verilen formatları seçin.')
}
export async function registerIntegration(s:Session,policy:Policy) {
  admin(s)
  verifyPolicy(policy)
  const name = policy.name.trim()
  if (!name || name.length>100) fail('Entegrasyon adı 1–100 karakter olmalıdır.')
  if (policy.expires_at!==null && !(Date.parse(policy.expires_at)>s.db.now().getTime())) fail('İleri bir tarih seçin.')
  const allowed = policy.all_formats===true?[]:[...new Set(policy.allowed_formats)]
  const formats = await consistent(s.db,async snap=>(await catalog(s.db,snap)).formats)
  if (!allowed.every(id=>formats.get(id)?.status==='active')) fail('Aktif formatları seçin.')
  const id = crypto.randomUUID()
  const item:Integration = {id,name,created_by:s.user.id,created_at:s.db.now().toISOString(),revoked_at:null,
    scopes:[...new Set(policy.scopes)],all_formats:policy.all_formats===true,allowed_formats:allowed,expires_at:policy.expires_at}
  await create(s.db,'Integrations',id,item)
  return item
}
export async function revokeIntegration(s:Session,id:string) {
  admin(s)
  const row = await byKey(s.db,'Integrations',id) ?? fail('Entegrasyon bulunamadı.',404)
  const item = decode<Integration>(row.NumData)
  if (!item.revoked_at) await s.db.update(lists.Integrations,row,{NumData:encode({...item,revoked_at:s.db.now().toISOString()})})
}

// The ID selects an application policy, never an authentication credential.
// Re-evaluate the signed-in user's grants and the policy before every action.
export function integrationClient(open:()=>Promise<Session>,id:string) {
  async function allowed(scope:Scope) {
    const s = await open()
    const row = await byKey(s.db,'Integrations',id) ?? fail('Entegrasyon tanımsız.',403)
    const policy = decode<Integration>(row.NumData)
    verifyPolicy(policy)
    if (policy.id!==id || policy.revoked_at!==null || !policy.scopes.includes(scope) ||
      (policy.expires_at!==null && !(Date.parse(policy.expires_at)>s.db.now().getTime())))
      fail('Bu entegrasyona izin verilmiyor.',403)
    return {s,ids:policy.all_formats===true?undefined:policy.allowed_formats}
  }
  async function discover(scope:Scope) {
    const {s,ids} = await allowed(scope)
    requireGrant(s.user,scope==='formats:read'?'formats.view':'numbers.generate')
    const formats = await consistent(s.db,async snap=>(await catalog(s.db,snap)).formats)
    const list = [...formats.values()].filter(f=>!ids||ids.includes(f.id))
    return {s,list,find:(code:string)=>list.find(f=>f.code===code)??fail('Format bulunamadı.',404)}
  }
  function describe(f:import('../types/index.ts').DocumentFormat) {
    const context_fields = f.segments_config.filter(x=>x.type==='context'||x.type==='select').map(x=>({
      ...x.config,type:x.type,label:x.label,required:x.type==='select'||!Object.hasOwn(x.config,'default'),
    }))
    return {id:f.id,code:f.code,name:f.name,description:f.description,example_output:f.example_output,context_fields}
  }
  return {
    async formats() {
      return (await discover('formats:read')).list.filter(f=>f.status==='active').map(describe)
    },
    async format(code:string) {
      const f = (await discover('formats:read')).find(code)
      if (f.status!=='active') return fail('Aktif format bulunamadı.',404)
      return describe(f)
    },
    async preview(code:string,context:Record<string,unknown>={}) {
      const {s,find} = await discover('formats:read')
      const f = find(code)
      if (f.status!=='active') return fail('Aktif format bulunamadı.',404)
      return renderNumber(f,context,s.user.username,0n,s.db.now(),true)
    },
    async generate(code:string,key:string,input:Omit<Issue,'count'>={}) {
      if (typeof key!=='string' || !/^[\x21-\x7e]{1,128}$/.test(key)) fail('1–128 karakterlik bir işlem anahtarı gerekli.')
      const {s,find} = await discover('numbers:generate')
      const [doc] = await issue(s,find(code).id,{...input,count:1},id+':'+key,id)
      return doc
    },
    async history(filters:Filters={},signal?:AbortSignal) {
      const {s,ids} = await allowed('numbers:read')
      return history(s,filters,signal,ids)
    },
    async document(document:string) {
      const {s,ids} = await allowed('numbers:read')
      return documentDetail(s,document,undefined,ids)
    },
    async validate(number:string) {
      const {s,ids} = await allowed('numbers:read')
      return validateNumber(s,number,ids)
    },
    async status(document:string,target:'cancelled'|'used',reason='') {
      const {s,ids} = await allowed('numbers:status')
      if (!['cancelled','used'].includes(target)) fail('Geçersiz durum.')
      requireGrant(s.user,target==='cancelled'?'numbers.cancel':'numbers.status')
      const doc = await consistent(s.db,async snap=>readDocument(await s.db.get(lists.Documents,documentId(document)),snap))
      if (!doc || (ids&&!ids.includes(doc.format))) return fail('Belge bulunamadı.',404)
      if (doc.status!==target) await setStatus(s,[{id:document,expected_status:'active'}],target,reason,ids)
      return {id:document,status:target,valid:false}
    },
  }
}
