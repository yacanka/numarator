import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { build } from 'vite'
import { chromium } from 'playwright'
import { unzipSync, strFromU8 } from 'fflate'
import { marker } from '../src/sharepoint/catalog.ts'
import { server } from '../test-support/sharepoint.ts'
import { groups, initializeGate, schema, lists, create } from '../src/domain/schema.ts'
import { resolveUser, seedAccess } from '../src/domain/access.ts'
import { saveFormat } from '../src/domain/catalog.ts'
import { gate, recover } from '../src/domain/publication.ts'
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
    if(msg.type()!=='error' || (expectingDenial && /403 \(Forbidden\)|503 \(Service Unavailable\)/.test(msg.text()))) return
    errors.push(msg.text().slice(0,200))
  })
  const button = name=>page.getByRole('button',{name,exact:true})
  const nav = name=>page.getByRole('link',{name,exact:true}).click()
  const shown = name=>page.getByText(name,{exact:true}).first().waitFor()
  const managementTab = name=>page.locator('.n-tabs').getByText(name,{exact:true}).click()
  async function checkDocumentList() {
    const total = page.locator('.document-total')
    await total.waitFor()
    assert.equal(await total.evaluate(el=>getComputedStyle(el).whiteSpace),'nowrap')
    const link = page.locator('a.number').first()
    await link.waitFor()
    assert.deepEqual(await link.evaluate(el=>{
      const style = getComputedStyle(el)
      return [style.textDecorationLine,style.fontSize,style.fontWeight]
    }),['none','16px','700'])
  }
  const choose = name=>page.locator('.n-base-select-option').filter({hasText:name}).click()
  async function checkListEditor() {
    await nav('Yönetim')
    await managementTab('Formatlar')
    await button('Yeni Format').click()
    const trigger = page.locator('.segment-palette-item').first()
    await trigger.hover()
    const tooltip = page.locator('.n-tooltip').first()
    await tooltip.waitFor()
    const box = await tooltip.boundingBox()
    assert.ok(box.width > 0 && box.width <= 320 && box.x >= 0 && box.x + box.width <= page.viewportSize().width,
      'Segment tooltip must fit its content and stay inside the viewport')
    await page.mouse.move(0,0)
    const addList = async()=>{
      await page.locator('.segment-palette-item').getByText('Seçim Listesi',{exact:true}).click()
      assert.equal(await page.locator('.segment-list input').count(),0)
      await button('Düzenle').last().click()
      await button('Seçenek ekle').waitFor()
    }
    await addList()
    const grouping = page.getByRole('checkbox',{name:'Her seçenek için ayrı sayaç kullan'})
    assert.equal(await grouping.isChecked(),false)
    await grouping.click()
    assert.equal(await page.getByPlaceholder('Seçenek adı').count(),0)
    await button('Seçenek ekle').click()
    const name = page.getByLabel('1. seçenek adı',{exact:true})
    await name.fill('Satış')
    await page.getByLabel('1. seçenek kodu',{exact:true}).fill('sa')
    await button('1. seçenekten sonra ekle').click()
    await page.getByLabel('2. seçenek adı',{exact:true}).fill('Planlama')
    await page.getByLabel('2. seçenek kodu',{exact:true}).fill('pl')
    const saved = page.locator('.saved-lists')
    const listName = saved.getByLabel('Kayıtlı liste',{exact:true})
    const toggle = saved.getByText('Kayıtlı Listeler',{exact:true})
    assert.ok(await listName.isHidden())
    await toggle.click()
    await listName.waitFor()
    assert.ok(await saved.getByRole('button',{name:'Ekle',exact:true}).isDisabled())
    assert.ok(await saved.getByRole('button',{name:'Sil',exact:true}).isDisabled())
    const desktop = page.viewportSize()
    await page.setViewportSize({width:320,height:720})
    await listName.fill('Bölümler')
    const controls = saved.locator('.list-controls')
    assert.ok(await controls.evaluate(row=>{
      const boxes = [...row.children].map(child=>child.getBoundingClientRect())
      return row.scrollWidth <= row.clientWidth && boxes[0].width >= 120 &&
        boxes.every(box=>Math.abs(box.y-boxes[0].y)<4)
    }),'List controls must stay on one line at 320px')
    await page.setViewportSize(desktop)
    await saved.getByRole('button',{name:'Ekle',exact:true}).click()
    await shown('Liste kaydedildi.')
    assert.equal(await listName.inputValue(),'Bölümler')
    assert.ok(await saved.getByRole('button',{name:'Ekle',exact:true}).isDisabled())
    assert.ok(await button('Güncelle').isDisabled())
    await button('1. seçeneği aşağı taşı').click()
    assert.equal(await name.inputValue(),'Planlama')
    assert.ok(await button('Güncelle').isEnabled())
    await button('1. seçeneği aşağı taşı').click()
    assert.ok(await button('Güncelle').isDisabled())
    await name.fill('Satış ofisi')
    await button('Güncelle').click()
    await page.locator('.saved-lists button:disabled').filter({hasText:'Güncelle'}).waitFor()
    await button('Uygula').click()
    await shown('Ayrı sayaç')
    await addList()
    assert.equal(await grouping.isChecked(),false)
    assert.ok(await listName.isHidden())
    await toggle.click()
    await listName.click()
    await choose('Bölümler')
    assert.equal(await name.inputValue(),'Satış ofisi')
    await page.locator('.saved-lists').getByRole('button',{name:'Sil',exact:true}).click()
    await page.locator('.n-popconfirm').getByRole('button',{name:'Sil',exact:true}).click()
    await shown('Liste silindi. Segmentteki seçenekler korundu.')
    assert.ok(await saved.getByRole('button',{name:'Sil',exact:true}).isDisabled())
    assert.equal(await listName.inputValue(),'')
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
    for (const [name, bytes] of Object.entries(files)) {
      if (/\.(?:js|ts|html|txt|md)$/i.test(name)) {
        assert.doesNotMatch(strFromU8(bytes), /NUM(?:_|_x005f_)Test_/i, 'Unexpected test namespace in ' + name)
      }
    }
    const login = 'i:0#.w|DOMAIN\\owner'
    let denied = true
    let offline = false
    const siteOverrides = new Map([
      ['web/roledefinitions',{results:[
        {Id:20,RoleTypeKind:2,BasePermissions:{Low:'138612833',High:'176'}},
        {Id:50,RoleTypeKind:5},
      ]}],
      ['web/associatedownergroup',{Id:3}],
      ['web/sitegroups',{results:[]}],
      ['web/lists',{results:[]}],
    ])
    const {db,web:site,fetcher} = server(login,()=>siteOverrides.get('web/currentuser')?.Id ?? 1)
    const remote = []
    const assets = []
    const apiCalls = []
    const classic = site+'/SitePages/Test.aspx'
    async function checkWindow() {
      const frame = await dialog.boundingBox()
      assert.ok(frame.x >= 200 && frame.y >= 56 && frame.width < page.viewportSize().width)
      assert.equal(await dialog.evaluate(d=>d.matches(':modal')),false)
      assert.equal(await page.title(),'Ekip sitesi')
      await page.locator('#quick-launch').click()
      assert.ok(await page.locator('#quick-launch').evaluate(el=>document.activeElement===el))
      await page.locator('#ribbon').click()
      await button('Kullanıcı menüsü').click()
      await shown('Profil')
      await page.keyboard.press('Escape')
      await page.getByText('Profil',{exact:true}).waitFor({state:'hidden'})
      await dialog.waitFor()
    }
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
      const windowPage = new URL(url).searchParams.has('classic-page')
      if (url.split('?')[0]===classic) return route.fulfill({contentType:'text/html',body:
        '<!doctype html><meta charset="utf-8"><title>Ekip sitesi</title><script>window._spPageContextInfo={webAbsoluteUrl:"'+site+'/"}</script>'+
        '<style>button {color: red !important; min-width: 430px} #ribbon {position:fixed;right:0;z-index:2147483647}</style>'+
        '<form><button id="ribbon" type="button">Düzenle</button>'+
        (windowPage ? '<a href="#/settings" id="quick-launch" style="position:absolute;top:90px;left:10px">Site içeriği</a>'+
          '<div style="margin-left:200px;padding-top:60px;transform:translateZ(0)">' :
          '<div style="transform:translateZ(0);overflow:hidden;height:80px">')+
        strFromU8(files['ScriptEditor.html'])+'</div></form>'})
      if (url.startsWith(site+'/_api/')) {
        remote.push(route.request().method())
        apiCalls.push({url,headers:route.request().headers()})
        if (offline) return route.fulfill({status:503,contentType:'application/json',body:'{}'})
        if (denied) return route.fulfill({status:403,contentType:'application/json',body:'{}'})
        const req = route.request()
        const path = new URL(url).pathname.split('/_api/')[1]
        if (req.method()==='GET' && siteOverrides.has(path)) return route.fulfill({json:{d:siteOverrides.get(path)}})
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
    await shown('Erişim yetkiniz bulunmuyor.')
    assert.equal(new URL(page.url()).hash,'#/')
    assert.equal(await page.getByText('Sistem durumu',{exact:true}).count(),0)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await checkShell()
    assert.ok((await button('Tekrar dene').boundingBox()).width<250)
    assert.equal(await page.getByText('Toplam Belge',{exact:true}).count(),0)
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
    offline=true
    await button('Tekrar dene').click()
    await shown('Bağlantı kurulamadı. Bağlantınızı kontrol edip tekrar deneyin.')
    assert.equal(await page.getByText('Sistem durumu',{exact:true}).count(),0)
    offline=false
    expectingDenial=false
    await button('Tekrar dene').click()
    await shown('Sistem durumu')
    await button('Yeniden denetle').click()
    const missing = schema.length + Object.keys(groups).length + 2
    await shown(missing+' kurulum öğesi eksik')
    for (const title of ['NUM_Favorites','NUM_Documents','NUM_Operators','NUM_AddEdit']) {
      assert.equal(await page.getByText(title,{exact:true}).count(),1)
    }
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
    siteOverrides.clear()
    console.log('Fresh site audit reports missing lists, groups and role without writes.')
    await seedAccess(db)
    await initializeGate(db)
    siteOverrides.set('web/currentuser',{Id:12,LoginName:'unassigned',Title:'Test',PrincipalType:1})
    siteOverrides.set('web',{EffectiveBasePermissions:{Low:'138612833',High:'176'}})
    for (const target of ['#/','#/system','#/documents']) {
      await page.goto(classic+'?first='+encodeURIComponent(target)+target)
      await shown('Erişim yetkiniz bulunmuyor.')
      assert.equal(new URL(page.url()).hash,'#/')
      assert.equal(await page.getByText('Sistem durumu',{exact:true}).count(),0)
      assert.equal(await page.getByText('Toplam Format',{exact:true}).count(),0)
      assert.equal(await button('Kullanıcı menüsü').count(),0)
    }
    assert.ok(remote.every(method=>method==='GET'))
    const roles = await db.rows(lists.Roles)
    async function signIn(id,role,...memberships) {
      const name = role+'-test'
      const linked = roles.find(row=>row.NumCode===role)
      await create(db,'Users',String(id),{id,username:name,display_name:name,role,
        is_active:true,pending:false,memberships:memberships.sort()},{
        Title:name,NumLogin:name,NumRoleCode:role,NumRole:linked.NumKey,RoleLookupId:linked.Id,
      })
      siteOverrides.set('web/currentuser',{Id:id,LoginName:name,Title:name,PrincipalType:1})
      siteOverrides.set('web/currentuser/groups',{results:memberships.map(Title=>({Title,Description:marker}))})
    }
    await signIn(7,'viewer',groups.reader)
    await page.goto(classic+'?viewer=1#/system')
    await shown('Sistem ve kurtarma için yönetici yetkisi gerekli.')
    await shown('Toplam Format')
    assert.equal(new URL(page.url()).hash,'#/')
    assert.equal(await page.getByRole('link',{name:'Sistem ve kurtarma'}).count(),0)
    assert.equal(await button('Kurulumu başlat').count(),0)
    await button('Kullanıcı menüsü').click()
    await page.getByText('Uygulamadan çık',{exact:true}).click()
    await button('Tekrar giriş yap').waitFor()
    assert.equal(new URL(page.url()).hash,'#/')
    await signIn(8,'admin',groups.admin)
    await page.goto(classic+'?app-admin=1#/system')
    await shown('Bekleyen işlem yok.')
    assert.equal(await button('Kurulumu başlat').count(),0)
    assert.equal(await button('Sınamayı başlat').count(),0)
    assert.ok(remote.every(method=>method==='GET'))
    console.log('Access home, outage, viewer, logout and application administrator passed.')
    siteOverrides.clear()
    const s = {db,user:await resolveUser(db,await db.currentUser())}
    const f = await saveFormat(s,'create',undefined,{
      code:'KABUL',name:'Kabul formatı',status:'active',segments_config:[
        {type:'static',order:0,config:{value:'K-'}},{type:'sequence',order:1,config:{padding:5}},
      ],
    })
    const integration = await registerIntegration(s,{name:'Deneme',all_formats:false,allowed_formats:[f.id],
      scopes:['numbers:read','numbers:generate'],expires_at:null})
    await page.goto(classic+'#/')
    await nav('Yönetim')
    await shown('Kabul formatı')
    const previous = [assets.length,remote.length]
    await page.keyboard.press('Escape')
    await checkShell()
    await shown('Kabul formatı')
    assert.deepEqual([assets.length,remote.length],previous,'Escape must retain the same instance')
    await button('Kullanıcı menüsü').click()
    await shown('Profil')
    assert.ok((await page.locator('.n-dropdown-menu').first().boundingBox()).width < 360,
      'The account menu must not stretch across the SharePoint web part')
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
    // Simulate another user's interrupted planning step while the generation modal is open.
    const idleGate = await gate(db)
    const blocked = await db.update(lists.Sequences,idleGate,{
      NumPending:'other-request',
      NumData:JSON.stringify({phase:'planning',actor:19,username:'other-operator',kind:'issue',
        revision:JSON.parse(idleGate.NumData).revision,started:db.now().toISOString()}),
    })
    await button('1 Numara Oluştur').click()
    const warning = page.getByRole('alert').filter({hasText:'İşleminiz bekliyor'})
    await warning.waitFor()
    assert.equal(await warning.count(),1)
    assert.doesNotMatch(await warning.innerText(),/other-operator|other-request/)
    assert.equal((await gate(db)).etag,blocked.etag)
    assert.equal((await history(s)).pagination.count,0)
    await recover(s,blocked)
    await page.locator('.generated-item').filter({hasText:'K-00001'}).waitFor()
    await warning.waitFor({state:'hidden'})
    assert.equal((await history(s)).pagination.count,1)
    console.log('Blocked generation alerts once, then continues after recovery.')
    assert.ok(apiCalls.some(call=>call.url===site+'/_api/contextinfo'))
    assert.ok(apiCalls.some(({headers})=>headers['x-http-method']==='MERGE' && headers['if-match'] && headers['x-requestdigest']))
    await button('Belgelerde Göster').click()
    await checkDocumentList()
    await page.locator('tbody').getByText('owner',{exact:true}).waitFor()
    assert.equal((await history(s)).data[0].generated_by_username, login)
    await page.getByPlaceholder('Başlangıç',{exact:true}).click()
    await page.locator('.n-date-panel').first().waitFor()
    await page.keyboard.press('Escape')
    await button('Excel indir').click()
    const xlsx = unzipSync((await download('Raporu indir (.xlsx)')).bytes)
    assert.ok(Object.entries(xlsx).some(([name,bytes])=>name.startsWith('xl/worksheets/') && strFromU8(bytes).includes('K-00001')))
    const sheet = strFromU8(xlsx['xl/worksheets/sheet1.xml'])
    assert.match(sheet, />owner</)
    assert.doesNotMatch(sheet, /DOMAIN|Europe\/Istanbul/)
    await page.getByRole('link',{name:'K-00001',exact:true}).click()
    await page.locator('dd').filter({hasText:/^owner$/}).waitFor()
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
          key:'unit',group_sequence:true,options:[
            'Muhasebe','Satış','Finans','Arşiv','Depo','Dağıtım','Hukuk',
            'Üretim','Pazarlama','Kalite','Planlama','Teknik','İletişim',
          ].map((label,i)=>({label,code:'B'+i})),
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
    const optionSearch = page.getByPlaceholder('Seçenek ara')
    await optionSearch.fill('b12')
    assert.equal(await page.getByRole('radio').count(),1)
    await page.getByRole('radio',{name:/İletişim/}).waitFor()
    await optionSearch.fill('huku')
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
    await page.locator('.n-step').first().press('Enter')
    await page.getByRole('radio',{name:/Satış/}).check()
    await button('Devam et').click()
    await button('Numara Üret').click()
    await shown('B1-ABC-0001')
    await button('Aynı formatla tekrar').click()
    await button('Formatlara dön').click()
    await button('Birim yazısı formatını seç').waitFor()
    console.log('Guided generation, editable defaults, backward navigation, status and repeat passed.')
    await nav('Ayarlar')
    await page.getByText('Dark',{exact:true}).click()
    await page.locator('#numarator-app[data-theme="dark"]').waitFor()
    await checkListEditor()
    await managementTab('Durumlar')
    await button('Yeni durum').waitFor()
    await nav('Belgeler')
    await checkDocumentList()
    await page.reload()
    await nav('Yönetim')
    await button('Yeni durum').waitFor()
    await managementTab('Formatlar')
    await shown('Kabul formatı')
    await page.setViewportSize({width:390,height:844})
    await page.goto(classic+'#/documents')
    await page.locator('.document-card').first().waitFor()
    await checkDocumentList()
    await page.locator('.document-card').first().getByText(/· owner$/).waitFor()
    assert.deepEqual(await dialog.boundingBox(),{x:0,y:0,...page.viewportSize()})
    await button('Menüyü aç').click()
    await page.keyboard.press('Escape')
    await dialog.waitFor()
    await button('Menüyü aç').click()
    await nav('Yönetim')
    await shown('Kabul formatı')
    await page.keyboard.press('Escape')
    await checkShell()
    await page.setViewportSize({width:1440,height:960})
    await page.goto(classic+'?classic-page=1#/settings')
    await page.getByText('Yönetici ayarları',{exact:true}).waitFor({timeout:3000})
    await shown('v'+version)
    const chooseMode = label=>page.getByText(label,{exact:true}).click({timeout:3000})
    await checkShell()
    const draft = page.locator('.n-form-item').filter({has: page.getByText('Ad',{exact:true})}).locator('input')
    await draft.fill('Deneme')
    const domain = page.locator('#default-domain')
    assert.equal(await page.locator('.account-name').first().innerText(),'owner')
    assert.equal(await page.locator('.n-form-item').filter({has:page.getByText('Kullanıcı adı',{exact:true})}).locator('input').inputValue(),'owner')
    await domain.fill('DOMAIN')
    await button('Domaini kaydet').click()
    await shown('Varsayılan domain kaydedildi.')
    const beforeSwitch = remote.length
    await chooseMode('Pencere')
    await page.locator('dialog[open]:not(:modal)').first().waitFor()
    await checkWindow()
    assert.equal(await draft.inputValue(),'Deneme')
    assert.ok(remote.slice(beforeSwitch).every(method=>method==='GET'))
    await page.setViewportSize({width:920,height:880})
    await button('Menüyü aç').waitFor({timeout:3000})
    await page.setViewportSize({width:1440,height:960})
    await button('Menüyü aç').waitFor({state:'hidden'})

    // Another administrator on the same browser still starts in full screen.
    siteOverrides.set('web/currentuser',{Id:2,LoginName:'other',Title:'Diğer yönetici',PrincipalType:1})
    await page.reload()
    await shown('Yönetici ayarları')
    await checkShell()
    await page.locator('#default-domain:enabled').waitFor()
    assert.equal(await domain.inputValue(),'DOMAIN')
    console.log('Short profile login and shared site domain passed.')
    siteOverrides.delete('web/currentuser')
    await page.reload()
    await shown('Yönetici ayarları')
    await checkWindow()
    await chooseMode('Tam ekran')
    await page.locator('dialog:modal').first().waitFor()
    await checkShell()
    console.log('Admin display mode, SharePoint navigation and persistence passed.')
    const maintenance = page.getByRole('switch',{name:'Bakım modu'})
    await maintenance.click()
    assert.ok(await button('Bakımı başlat').isDisabled())
    await page.locator('#maintenance-title').fill('Planlı bakım')
    await page.locator('#maintenance-description').fill('Çalışma sürüyor.\n<b>Tekrar deneyin.</b>')
    await button('Önizle').click()
    await shown('Mesaj önizlemesi')
    await shown('Planlı bakım')
    await page.keyboard.press('Escape')
    await button('Bakımı başlat').click()
    await shown('Kullanıcı erişimi kapalı')
    siteOverrides.set('web/currentuser',{Id:7,LoginName:'viewer-test',Title:'viewer-test',PrincipalType:1})
    siteOverrides.set('web/currentuser/groups',{results:[{Title:groups.reader,Description:marker}]})
    siteOverrides.set('web',{EffectiveBasePermissions:{Low:'138612833',High:'176'}})
    await page.goto(classic+'?maintenance=1#/documents')
    await shown('Planlı bakım')
    assert.equal(await page.locator('.notice p').textContent(),'Çalışma sürüyor.\n<b>Tekrar deneyin.</b>')
    assert.equal(await button('Kullanıcı menüsü').count(),0)
    await page.goto(classic+'#/settings')
    await shown('Planlı bakım')
    assert.equal(await maintenance.count(),0)
    siteOverrides.clear()
    await page.goto(classic+'?admin=1#/settings')
    await shown('Kullanıcı erişimi kapalı')
    await maintenance.click()
    await button('Erişimi aç').click()
    await shown('Kullanıcı erişimi açık')
    console.log('Maintenance preview, access block and administrator recovery passed.')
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
    await nav('Yönetim')
    await shown('Giden Evrak')
    await button('Oluştur').click()
    await button('1 Numara Oluştur').click()
    const number = (await page.locator('.generated-item').first().innerText()).trim()
    assert.match(number,/^EVR-\d{4}-00004$/)
    assert.match((await download('CSV İndir')).name,/\.csv$/)
    await button('Belgelerde Göster').click()
    await checkDocumentList()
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
    await nav('Yönetim')
    await managementTab('Kategoriler')
    await button('Yeni kategori').click()
    await page.getByPlaceholder('Kategori adı').fill('Deneme')
    await page.getByPlaceholder('Ör. EVRAK').fill('DENEME')
    await page.getByPlaceholder('Simge ara').fill('KLASÖR')
    await button('Klasör').click()
    await button('Simgeyi kaldır').click()
    await button('Klasör').click()
    await button('Kaydet').click()
    await shown('DENEME')
    await page.locator('.definition').filter({hasText:'DENEME'}).getByLabel('Klasör').waitFor()
    await managementTab('Durumlar')
    await button('Yeni durum').click()
    await page.getByPlaceholder('Durum adı').fill('İnceleniyor')
    await button('Kaydet').click()
    await shown('İnceleniyor')
    await nav('Belgeler')
    const firstStatus = page.locator('tbody tr').first().locator('.n-base-selection')
    await firstStatus.click()
    await choose('İnceleniyor')
    await firstStatus.getByText('İnceleniyor',{exact:true}).waitFor()
    await nav('Yönetim')
    await button('Yeni durum').waitFor()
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
    await nav('Yönetim')
    await button('Yeni durum').waitFor()
    await page.locator('.definition').filter({hasText:'Onay bekliyor'}).getByRole('button',{name:'Sil'}).click()
    assert.ok(await button('Aktar ve sil').isDisabled())
    await page.locator('.n-modal .n-base-selection').click()
    await choose('Kullanıldı')
    await button('Aktar ve sil').click()
    await shown('Durum silindi.')
    await managementTab('Kategoriler')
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
    await nav('Yönetim')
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
    assert.equal(await page.getByText('Yönetici ayarları',{exact:true}).count(),0)
    await nav('Sistem ve kurtarma')
    await shown('Deneme ortamı')
    await button('İlişkileri denetle').click()
    await page.getByText(/kayıt ve rol bağlantıları doğrulandı/).waitFor()
    await button('Uygulamaya dön').click()
    await page.setViewportSize({width:390,height:844})
    await button('Menüyü aç').click()
    await nav('Belgeler')
    await page.locator('.document-card').first().waitFor()
    await checkDocumentList()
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
