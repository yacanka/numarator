import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { build } from 'vite'
import { chromium } from 'playwright'
import { unzipSync, strFromU8 } from 'fflate'
import { server } from '../test-support/sharepoint.ts'
import { groups, initializeGate, schema } from '../src/domain/schema.ts'
import { resolveUser, seedAccess } from '../src/domain/access.ts'
import { saveFormat } from '../src/domain/catalog.ts'
import { history } from '../src/domain/queries.ts'
import { registerIntegration } from '../src/domain/integration.ts'

const installed = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(p=>p && existsSync(p))
const browser = await chromium.launch({executablePath:installed,headless:true})
try {
  const page = await browser.newPage({acceptDownloads:true,viewport:{width:1440,height:960}})
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror',error=>{errors.push(error.message);console.error(error.message)})
  page.on('requestfailed',r=>console.error('Request failed:',new URL(r.url()).origin,r.failure()?.errorText))
  let expectingDenial = process.argv.includes('--release')
  page.on('console',msg=>{
    if(msg.type()!=='error' || (expectingDenial && msg.text().includes('403 (Forbidden)'))) return
    errors.push(msg.text().slice(0,200))
  })
  const button = name=>page.getByRole('button',{name,exact:true})
  const nav = name=>page.getByRole('link',{name,exact:true}).click()
  const shown = name=>page.getByText(name,{exact:true}).first().waitFor()
  const definitions = 'Kategoriler ve Durumlar'
  const choose = name=>page.locator('.n-base-select-option').filter({hasText:name}).click()
  async function checkListEditor() {
    await nav('Format Yönetimi')
    await button('Yeni Format').click()
    const addList = async()=>{
      await page.locator('.segment-palette-item').getByText('Seçim Listesi',{exact:true}).click()
      assert.equal(await page.locator('.segment-list input').count(),0)
      await button('Düzenle').last().click()
      await button('Seçenek ekle').waitFor()
    }
    await addList()
    assert.equal(await page.getByPlaceholder('Seçenek adı').count(),0)
    await button('Seçenek ekle').click()
    const name = page.getByLabel('1. seçenek adı',{exact:true})
    await name.fill('Satış')
    await page.getByLabel('1. seçenek kodu',{exact:true}).fill('sa')
    await button('1. seçenekten sonra ekle').click()
    await page.getByLabel('2. seçenek adı',{exact:true}).fill('Planlama')
    await page.getByLabel('2. seçenek kodu',{exact:true}).fill('pl')
    await page.getByPlaceholder('Yeni liste adı').fill('Bölümler')
    await button('Yeni liste olarak kaydet').click()
    await shown('Bölümler')
    assert.ok(await button('Üzerine yaz').isDisabled())
    await button('1. seçeneği aşağı taşı').click()
    assert.equal(await name.inputValue(),'Planlama')
    assert.ok(await button('Üzerine yaz').isEnabled())
    await button('1. seçeneği aşağı taşı').click()
    assert.ok(await button('Üzerine yaz').isDisabled())
    await name.fill('Satış ofisi')
    await button('Üzerine yaz').click()
    await page.locator('.saved-lists button:disabled').filter({hasText:'Üzerine yaz'}).waitFor()
    await button('Uygula').click()
    await addList()
    await page.locator('.saved-lists .n-base-selection').click()
    await choose('Bölümler')
    assert.equal(await name.inputValue(),'Satış ofisi')
    await page.locator('.saved-lists').getByRole('button',{name:'Sil',exact:true}).click()
    await page.locator('.n-popconfirm').getByRole('button',{name:'Sil',exact:true}).click()
    await page.locator('.saved-lists').getByRole('button',{name:'Sil',exact:true}).waitFor({state:'hidden'})
    await page.locator('.n-popconfirm').waitFor({state:'hidden'})
    assert.equal(await name.inputValue(),'Satış ofisi')
    await name.focus()
    await page.keyboard.press('Escape')
    await button('Uygulamadan kapat').click()
    await button('2. segmenti yukarı taşı').click()
    assert.match(await page.locator('.segment-info').first().innerText(),/birim2/)
    await nav('Belgeler')
    await button('Düzenlemeye devam et').click()
    await button('Formatlara dön').click()
    await button('Kaydetmeden ayrıl').click()
    await button('Yeni Format').waitFor()
    console.log('Personal list creation, overwrite, reuse, removal, segment order and navigation guards passed.')
  }
  const download = async name=>{
    const [file] = await Promise.all([page.waitForEvent('download'),button(name).first().click()])
    assert.equal(await file.failure(),null)
    return {name:file.suggestedFilename(),bytes:await readFile(await file.path())}
  }
  if (process.argv.includes('--release')) {
    const {version} = JSON.parse(await readFile('package.json','utf8'))
    const files = unzipSync(await readFile('package/Numarator_SP2019_v'+version+'.zip'))
    const {db,web:site,fetcher} = server()
    let denied = true
    const freshSite = new Map([
      ['web/roledefinitions',{results:[
        {Id:20,RoleTypeKind:2,BasePermissions:{Low:'138612833',High:'176'}},
        {Id:50,RoleTypeKind:5},
      ]}],
      ['web/associatedownergroup',{Id:3}],
      ['web/sitegroups',{results:[]}],
      ['web/lists',{results:[]}],
    ])
    const remote = []
    const assets = []
    const apiCalls = []
    const classic = site+'/SitePages/Test.aspx'
    const dialog = page.getByRole('dialog',{name:'Numaratör',exact:true})
    async function checkShell() {
      assert.equal(await page.title(),'Numaratör')
      assert.deepEqual(await dialog.boundingBox(),{x:0,y:0,...page.viewportSize()})
      assert.ok(await dialog.evaluate(d=>d.matches(':modal')))
      assert.doesNotMatch(await dialog.innerText(),/SharePoint|Numaratör’ü aç/i)
      assert.ok(await page.locator('#ribbon').evaluate(ribbon=>{
        ribbon.focus()
        return document.activeElement!==ribbon && document.elementFromPoint(innerWidth-10,10)?.id==='numarator-host'
      }),'the classic page must not intercept keyboard or pointer input')
    }
    await page.route('**/*',async route=>{
      const url = route.request().url()
      if (url.split('?')[0]===classic) return route.fulfill({contentType:'text/html',body:
        '<!doctype html><meta charset="utf-8"><script>window._spPageContextInfo={webAbsoluteUrl:"'+site+'/"}</script>'+
        '<style>button {color: red !important; min-width: 430px} #ribbon {position:fixed;right:0;z-index:2147483647}</style>'+
        '<form><button id="ribbon" type="button">Düzenle</button><div style="transform:translateZ(0);overflow:hidden;height:80px">'+
        strFromU8(files['ScriptEditor.html'])+'</div></form>'})
      if (url.startsWith(site+'/_api/')) {
        remote.push(route.request().method())
        apiCalls.push({url,headers:route.request().headers()})
        if (denied) return route.fulfill({status:403,contentType:'application/json',body:'{}'})
        const req = route.request()
        const path = new URL(url).pathname.split('/_api/')[1]
        if (req.method()==='GET' && freshSite.has(path)) return route.fulfill({json:{d:freshSite.get(path)}})
        const res = await fetcher(url,{method:req.method(),headers:req.headers(),body:req.postData()})
        return route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:await res.text()})
      }
      const path = url.slice(site.length+1).split('?')[0]
      assets.push(path)
      if (!url.startsWith(site+'/SiteAssets/') || !files[path]) {
        errors.push('Unexpected URL '+url)
        return route.abort()
      }
      return route.fulfill({contentType:path.endsWith('.css')?'text/css':'text/javascript',body:Buffer.from(files[path])})
    })
    await page.goto(classic+'?x=1&awc=off#/system')
    await shown('Sistem durumu')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await checkShell()
    assert.ok((await button('Uygulamaya dön').boundingBox()).width<250)
    await page.getByText(/HTTP 403 .*Erişim reddedildi/).waitFor()
    assert.deepEqual(assets,['SiteAssets/Numarator/numarator.js'])
    assert.deepEqual(files['Script-Editor.txt'],files['ScriptEditor.html'])
    assert.ok(remote.length>0)
    assert.ok(remote.every(method=>method==='GET'))
    assert.ok(apiCalls.some(call=>call.url.startsWith(site+'/_api/web/currentuser?')))
    assert.equal(await page.getByText('Giden Evrak').count(),0)
    const sdk = await page.evaluate(async url=>Object.keys(await import(url)),site+'/SiteAssets/Numarator/client/numarator.js')
    assert.deepEqual(sdk,['createNumarator'])
    console.log('Production ZIP loaded on HTTPS subsite. Denied REST requests cause no writes or demo fallback.')
    denied=false
    expectingDenial=false
    await button('Yeniden denetle').click()
    const missing = schema.length + Object.keys(groups).length + 1
    await shown(missing+' kurulum öğesi eksik')
    assert.equal(await page.getByText('Eksik',{exact:true}).count(),missing)
    assert.equal(await page.getByText(/denetim başarısız/).count(),0)
    assert.ok(await button('Kurulumu başlat').isDisabled())
    assert.ok(remote.every(method=>method==='GET'))
    const beforeLanding = apiCalls.length
    await page.goto(classic+'?fresh=1#/')
    await shown(missing+' kurulum öğesi eksik')
    assert.ok(apiCalls.slice(beforeLanding).every(({url})=>!url.includes('/getbytitle(') && !url.includes('/getbyname(')),
      'first visit must not address a missing list or group directly')
    assert.ok(remote.every(method=>method==='GET'))
    freshSite.clear()
    console.log('Fresh site audit reports missing lists, groups and role without writes.')
    await seedAccess(db)
    await initializeGate(db)
    const s = {db,user:await resolveUser(db,await db.currentUser())}
    const f = await saveFormat(s,'create',undefined,{
      code:'KABUL',name:'Kabul formatı',status:'active',segments_config:[
        {type:'static',order:0,config:{value:'K-'}},{type:'sequence',order:1,config:{padding:5}},
      ],
    })
    const integration = await registerIntegration(s,{name:'Deneme',all_formats:false,allowed_formats:[f.id],
      scopes:['numbers:read','numbers:generate'],expires_at:null})
    await page.goto(classic+'#/')
    await nav('Format Yönetimi')
    await shown('Kabul formatı')
    const previous = [assets.length,remote.length]
    await page.keyboard.press('Escape')
    await checkShell()
    await shown('Kabul formatı')
    assert.deepEqual([assets.length,remote.length],previous,'Escape must retain the same instance')
    await button('Kullanıcı menüsü').click()
    await shown('Profil')
    await page.keyboard.press('Escape')
    await page.getByText('Profil',{exact:true}).waitFor({state:'hidden'})
    await dialog.waitFor()
    await button('Kullanıcı menüsü').click()
    await shown('Profil')
    await page.getByText('Kabul formatı',{exact:true}).first().click()
    await page.getByText('Profil',{exact:true}).waitFor({state:'hidden'})
    await page.locator('.n-select').first().click()
    await page.locator('.n-base-select-option').filter({hasText:'Aktif'}).click()
    await shown('Kabul formatı')
    await button('Oluştur').click()
    await button('1 Numara Oluştur').waitFor()
    await page.keyboard.press('Escape')
    await button('1 Numara Oluştur').waitFor({state:'hidden'})
    await dialog.waitFor()
    await page.keyboard.press('Escape')
    await checkShell()
    await button('Oluştur').click()
    await button('1 Numara Oluştur').click()
    await page.locator('.generated-item').filter({hasText:'K-00001'}).waitFor()
    assert.ok(apiCalls.some(call=>call.url===site+'/_api/contextinfo'))
    assert.ok(apiCalls.some(({headers})=>headers['x-http-method']==='MERGE' && headers['if-match'] && headers['x-requestdigest']))
    await button('Belgelerde Göster').click()
    await button('Excel indir').click()
    const xlsx = unzipSync((await download('Raporu indir (.xlsx)')).bytes)
    assert.ok(Object.entries(xlsx).some(([name,bytes])=>name.startsWith('xl/worksheets/') && strFromU8(bytes).includes('K-00001')))
    const replay = await page.evaluate(async ({site,id})=>{
      const {createNumarator} = await import(site+'/SiteAssets/Numarator/client/numarator.js')
      const api = createNumarator(site,id)
      const a = await api.generate('KABUL','work-1')
      const b = await api.generate('KABUL','work-1')
      return [a.document_number,b.document_number,(await api.validate(a.document_number)).valid]
    },{site,id:integration.id})
    assert.deepEqual(replay,['K-00002','K-00002',true])
    assert.equal((await history(s)).pagination.count,2)
    await saveFormat(s,'create',undefined,{
      code:'BIRIM',name:'Birim yazısı',status:'active',description:'Birim ve proje koduna göre yazışma',
      segments_config:[
        {type:'select',order:0,label:'Birim',description:'Yazıyı gönderen birimi seçin.',config:{
          key:'unit',options:['Muhasebe','Satış','Finans','Arşiv','Depo','Dağıtım','Hukuk'].map((label,i)=>({label,code:'B'+i})),
        }},
        {type:'separator',order:1,config:{}},
        {type:'context',order:2,label:'Proje',config:{key:'job',default:'gen',max_length:3}},
        {type:'separator',order:3,config:{}},
        {type:'sequence',order:4,config:{padding:4}},
      ],
    })
    await nav('Üretim')
    await button('Birim yazısı formatını seç').click()
    await shown('Yazıyı gönderen birimi seçin.')
    await page.locator('.n-step').getByText('Proje',{exact:true}).waitFor()
    await page.locator('.n-step').last().click()
    await button('Devam et').click()
    await shown('Listeden bir seçenek belirleyin.')
    await page.getByPlaceholder('Seçenek ara').fill('huku')
    await page.getByRole('radio',{name:/Hukuk/}).check()
    assert.equal(await page.locator('output').textContent(),'B6-GEN-####')
    await button('Devam et').click()
    const field = page.getByPlaceholder('Değer girin')
    assert.equal(await field.inputValue(),'gen')
    await field.fill('abc')
    assert.equal(await page.locator('output .active').textContent(),'ABC')
    await page.locator('.n-step').first().press('Enter')
    await page.getByRole('radio',{name:/Muhasebe/}).check()
    await button('Devam et').click()
    assert.equal(await field.inputValue(),'abc')
    assert.equal((await history(s)).pagination.count,2)
    await button('Numara Üret').click()
    await shown('B0-ABC-0001')
    await shown('Bu belgeye henüz dosya eklenmedi.')
    await page.locator('.status .n-base-selection').click()
    await page.locator('.n-base-select-option').filter({hasText:'Kullanıldı'}).click()
    await button('Durumu kaydet').click()
    await shown('Belge durumu · Kullanıldı')
    await button('Aynı formatla tekrar').click()
    assert.ok(await page.getByRole('radio',{name:/Muhasebe/}).isChecked())
    await button('Devam et').click()
    assert.equal(await field.inputValue(),'abc')
    assert.equal((await history(s)).pagination.count,3)
    await button('Formatlara dön').click()
    await button('Birim yazısı formatını seç').waitFor()
    console.log('Guided generation, editable defaults, backward navigation, status and repeat passed.')
    await checkListEditor()
    await page.setViewportSize({width:390,height:844})
    await page.goto(classic+'#/documents')
    await page.locator('.document-card').first().waitFor()
    assert.deepEqual(await dialog.boundingBox(),{x:0,y:0,...page.viewportSize()})
    await button('Menüyü aç').click()
    await page.keyboard.press('Escape')
    await dialog.waitFor()
    await button('Menüyü aç').click()
    await nav('Format Yönetimi')
    await shown('Kabul formatı')
    await page.keyboard.press('Escape')
    await checkShell()
    console.log('Full-page isolation, menus, nested Esc, mobile navigation and XLSX passed.')
    console.log('Production app and standalone client share one REST counter. Replay and validation passed.')
  } else {
    // An isolated in-memory bundle exercises relative imports and the worker.
    // Demo code is enabled only here and in the local development server.
    const bundle = await build({mode:'browser-test',build:{write:false},logLevel:'error'})
    const assets = new Map(bundle.output.map(o=>[o.fileName,o.type==='asset'?o.source:o.code]))
    const root = 'https://localhost/'
    await page.route('**/*',async route=>{
      const url = route.request().url()
      const path = url.slice(root.length) || 'index.html'
      if (!url.startsWith(root)||!assets.has(path)) {
        errors.push('Unexpected request: '+new URL(url).origin)
        return route.abort()
      }
      const contentType = path.endsWith('.html')?'text/html':path.endsWith('.css')?'text/css':'text/javascript'
      await route.fulfill({contentType,body:Buffer.from(assets.get(path))})
    })
    await page.goto(root)
    await nav('Format Yönetimi')
    await shown('Giden Evrak')
    await button('Oluştur').click()
    await button('1 Numara Oluştur').click()
    const number = (await page.locator('.generated-item').first().innerText()).trim()
    assert.match(number,/^EVR-\d{4}-00004$/)
    assert.match((await download('CSV İndir')).name,/\.csv$/)
    await button('Belgelerde Göster').click()
    await page.getByPlaceholder('Numara ara...').fill(number)
    await button('Numarayı doğrula').click()
    await shown('Numara geçerli')
    await button('Excel indir').click()
    const result = await download('Raporu indir (.xlsx)')
    const workbook = unzipSync(result.bytes)
    assert.ok(Object.keys(workbook).some(k=>k.startsWith('xl/worksheets/') && strFromU8(workbook[k]).includes(number)))
    await page.getByRole('link',{name:number,exact:true}).click()
    await shown('Bu belgeye henüz dosya eklenmedi.')
    const png = Buffer.from(await page.evaluate(()=>{
      const canvas = document.createElement('canvas')
      canvas.width=canvas.height=2
      return canvas.toDataURL().split(',')[1]
    }),'base64')
    const file = {name:'belge.png',mimeType:'image/png',buffer:png}
    await page.locator('input[type=file]').setInputFiles([file,file])
    await button('belge.png dosyasını indir').nth(1).waitFor()
    assert.deepEqual((await download('belge.png dosyasını indir')).bytes,png)
    await nav(definitions)
    await button('Yeni kategori').click()
    await page.getByPlaceholder('Kategori adı').fill('Deneme')
    await page.getByPlaceholder('Ör. EVRAK').fill('DENEME')
    await button('Kaydet').click()
    await shown('DENEME')
    await page.getByText('Doküman Durumları',{exact:true}).click()
    await button('Yeni durum').click()
    await page.getByPlaceholder('Durum adı').fill('İnceleniyor')
    await button('Kaydet').click()
    await shown('İnceleniyor')
    await nav('Belgeler')
    const firstStatus = page.locator('tbody tr').first().locator('.n-base-selection')
    await firstStatus.click()
    await choose('İnceleniyor')
    await firstStatus.getByText('İnceleniyor',{exact:true}).waitFor()
    await nav(definitions)
    await page.getByText('Doküman Durumları',{exact:true}).click()
    const definition = page.locator('.definition').filter({hasText:'İnceleniyor'})
    await definition.getByText('1 belge',{exact:true}).waitFor()
    await definition.getByRole('button',{name:'Düzenle'}).click()
    await page.getByPlaceholder('Durum adı').fill('Onay bekliyor')
    await button('Kaydet').click()
    await shown('Onay bekliyor')
    await nav('Belgeler')
    await firstStatus.getByText('Onay bekliyor',{exact:true}).waitFor()
    await button('Excel indir').click()
    const report = unzipSync((await download('Raporu indir (.xlsx)')).bytes)
    assert.ok(strFromU8(report['xl/worksheets/sheet1.xml']).includes('Onay bekliyor'))
    await nav(definitions)
    await page.getByText('Doküman Durumları',{exact:true}).click()
    await page.locator('.definition').filter({hasText:'Onay bekliyor'}).getByRole('button',{name:'Sil'}).click()
    assert.ok(await button('Aktar ve sil').isDisabled())
    await page.locator('.n-modal .n-base-selection').click()
    await choose('Kullanıldı')
    await button('Aktar ve sil').click()
    await shown('Durum silindi.')
    await page.getByText('Kategoriler',{exact:true}).click()
    await page.locator('.definition').filter({hasText:'Yazışmalar'}).getByRole('button',{name:'Sil'}).click()
    assert.ok(await button('Aktar ve sil').isDisabled())
    await page.locator('.n-modal .n-base-selection').click()
    await choose('Deneme')
    await button('Aktar ve sil').click()
    await shown('Kategori silindi.')
    await nav('Belgeler')
    await firstStatus.getByText('Kullanıldı',{exact:true}).waitFor()
    await page.getByRole('link',{name:number,exact:true}).click()
    await shown('Deneme')
    console.log('Category reassignment, custom status, rename, export and transfer passed.')
    await checkListEditor()
    await nav('Format Yönetimi')
    await button('Düzenle').first().click()
    await page.getByPlaceholder('Fatura Numarası').fill('Güncel Evrak')
    await button('Kaydet').click()
    await shown('Format güncellendi')
    await nav('Kullanıcılar')
    await button('Kullanıcı ekle').waitFor()
    await nav('Entegrasyonlar')
    await page.getByPlaceholder('Ör. AW Center').fill('Örnek')
    await page.getByText('Mevcut ve gelecekteki tüm formatlar').click()
    await button('Entegrasyon oluştur').click()
    await button('Erişimi iptal et').waitFor()
    await nav('Ayarlar')
    await shown('Profil Ayarları')
    await nav('Sistem ve kurtarma')
    await shown('Deneme ortamı')
    await button('İlişkileri denetle').click()
    await page.getByText(/kayıt ve rol bağlantıları doğrulandı/).waitFor()
    await button('Uygulamaya dön').click()
    await page.setViewportSize({width:390,height:844})
    await button('Menüyü aç').click()
    await nav('Belgeler')
    await page.locator('.document-card').first().waitFor()
    console.log('Passed generation, CSV, exact validation, XLSX, attachments, editing, accounts, integration, settings, recovery and mobile UI.')
    await button('Menüyü aç').click()
    await nav('Üretim')
    await page.getByPlaceholder('Format adı veya kodu').fill('EVRAK')
    await button('Güncel Evrak formatını seç').click()
    assert.match(await page.locator('output').textContent(),/^EVR-\d{4}-#####$/)
    assert.equal(await page.locator('.n-step').count(),0)
    await button('Numara Üret').click()
    await page.getByText(/^EVR-\d{4}-00005$/).waitFor()
    await page.locator('input[type=file]').setInputFiles(file)
    await button('belge.png dosyasını indir').waitFor()
    await button('Belgeyi aç').click()
    await shown('Belge bilgileri')
    await button('belge.png dosyasını indir').waitFor()
  }
  assert.deepEqual(errors,[])
} catch(error) {
  console.error((await pageContent()).slice(0,340))
  process.exitCode = 1
  console.error(error)
} finally {
  await browser.close()
}

async function pageContent() {
  const active = browser.contexts()[0]?.pages()[0]
  return active ? active.locator('body').innerText({timeout:1500}) : ''
}
