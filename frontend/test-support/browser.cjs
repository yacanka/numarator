// Invoked by the native HTTPS integration test against its disposable database.
const assert = require('node:assert/strict')
const { chromium } = require('playwright-core')

async function run() {
  const app = process.env.BASE
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  try {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true, viewport: { width: 1366, height: 830 }, locale: 'tr-TR',
    })
    await context.route('**/*', route =>
      new URL(route.request().url()).origin === app ? route.continue() : route.abort())
    const p = await context.newPage()
    p.setDefaultTimeout(10000)
    const errors = []
    p.on('pageerror', error => errors.push(error.message))
    const path = () => new URL(p.url()).pathname
    await p.goto(app + '/login')
    const icon = await p.locator('link[rel=icon]').getAttribute('href')
    assert.match(icon, /numarator-.*\.svg$/)
    assert.ok((await context.request.get(new URL(icon, app).href)).ok())
    await p.locator('input').first().fill('native-regression')
    await p.locator('input').nth(1).fill(process.env.TEST_PASSWORD)
    await p.getByRole('button', { name: 'Login' }).click()
    await p.getByText('Toplam Format', { exact: true }).waitFor()

    await p.goto(app + '/settings/api-keys')
    await p.getByRole('button', { name: 'Yeni API Anahtarı' }).click()
    const modal = p.locator('.n-modal.n-card')
    await modal.getByPlaceholder('Örn. AW Center Local').waitFor()
    for (const width of [1366, 375]) {
      await p.setViewportSize({ width, height: 650 })
      const size = await modal.evaluate(el => [el.offsetWidth, el.scrollWidth])
      assert.ok(size[0] <= Math.min(520, width - 32) && size[1] <= size[0], 'Modal width ' + size)
    }
    await modal.getByRole('button', { name: 'Vazgeç' }).click()
    await p.goto(app + '/settings/users')
    await p.getByRole('button', { name: 'Kullanıcı davet et' }).click()
    await p.getByPlaceholder('E-posta adresi').fill('viewer@example.org')
    await p.getByRole('button', { name: 'Bağlantı oluştur' }).click()
    const invitation = await p.getByLabel('Davet bağlantısı').inputValue()
    assert.equal(new URL(invitation).origin, app)
    assert.equal(new URL(invitation).pathname, '/register')
    assert.equal(new URL(invitation).hash.length, 44)
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), 375)
    const viewer = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 375, height: 812 } })
    viewer.setDefaultTimeout(10000)
    viewer.on('pageerror', error => errors.push(error.message))
    const registration = await viewer.goto(invitation)
    assert.equal(registration.status(), 200)
    await viewer.getByText('Numarator’a katıl').waitFor()
    assert.deepEqual(errors, [])
    assert.equal(await viewer.getByRole('alert').count(), 0)
    const fields = ['test-viewer', 'Test', 'Viewer', process.env.TEST_PASSWORD, process.env.TEST_PASSWORD]
    for (const [i, value] of fields.entries()) await viewer.locator('input').nth(i).fill(value)
    assert.equal(new URL(viewer.url()).hash, '')
    await viewer.getByRole('button', { name: 'Hesap oluştur' }).click()
    await viewer.waitForURL('**/login')
    await viewer.locator('input').first().fill('test-viewer')
    await viewer.locator('input').nth(1).fill(process.env.TEST_PASSWORD)
    await viewer.getByRole('button', { name: 'Login' }).click()
    await viewer.getByText('Toplam Format', { exact: true }).waitFor()
    await viewer.goto(app + '/formats/new')
    await viewer.waitForURL('**/formats')
    await viewer.getByText('FIRST', { exact: true }).first().waitFor()
    assert.equal(await viewer.getByRole('button', { name: /Oluştur|Düzenle|Yeni Format/ }).count(), 0)
    await viewer.goto(app + '/settings/users')
    await viewer.waitForURL(app + '/')
    await viewer.close()
    await p.reload()
    await p.getByText('test-viewer', { exact: true }).waitFor()
    await p.getByRole('button', { name: 'Düzenle' }).click()
    await modal.locator('.n-base-selection').first().click()
    await p.getByText('Operatör', { exact: true }).click()
    await modal.getByRole('button', { name: 'Kaydet' }).click()
    await p.locator('.entry').getByText('Operatör', { exact: true }).waitFor()
    await p.setViewportSize({ width: 1366, height: 830 })
    await p.goto(app + '/')
    await p.getByText('Toplam Format', { exact: true }).waitFor()

    await p.route('**/api/v1/documents/stats/', r => r.fulfill({
      status: 503, json: { success: false, error: { message: 'Service unavailable' } },
    }))
    await p.reload()
    await p.getByText('Tekrar dene', { exact: true }).waitFor()
    await p.getByText('Toplam Format', { exact: true }).waitFor()
    await p.unroute('**/api/v1/documents/stats/')
    await Promise.all([
      p.waitForResponse(r => r.url().endsWith('/documents/stats/') && r.ok()),
      p.getByText('Tekrar dene', { exact: true }).click(),
    ])
    await p.getByText('Tekrar dene', { exact: true }).waitFor({ state: 'hidden' })

    await p.getByRole('link', { name: 'Format Yönetimi' }).focus()
    await p.keyboard.press('Enter')
    await p.getByRole('button', { name: 'Oluştur', exact: true }).first().click()
    await p.getByRole('button', { name: '1 Numara Oluştur' }).click()
    await p.getByText(/^(FIRST|SECOND)0005$/, { exact: true }).last().waitFor()
    await p.goto(app + '/documents')
    await p.getByText(/^(FIRST|SECOND)0005$/).first().waitFor()
    await p.setViewportSize({ width: 375, height: 812 })
    await p.getByRole('button', { name: 'Menüyü aç' }).waitFor()
    const number = p.getByText(/^(FIRST|SECOND)0005$/).first()
    await number.waitFor()
    const bounds = await number.boundingBox()
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 375)
    assert.equal(await p.locator('.n-data-table').count(), 0)
    await p.getByRole('button', { name: 'Menüyü aç' }).click()
    await p.getByRole('dialog').waitFor()
    await p.keyboard.press('Tab')
    assert.equal(await p.evaluate(() => document.activeElement.tagName), 'A')
    await p.keyboard.press('Escape')
    await p.getByRole('dialog').waitFor({ state: 'hidden' })

    await p.route('**/auth/logout/', r => r.abort('failed'))
    await p.getByRole('button', { name: 'Kullanıcı menüsü' }).focus()
    await p.keyboard.press('Enter')
    await p.getByText('Çıkış Yap', { exact: true }).waitFor()
    await p.keyboard.press('ArrowDown')
    await p.keyboard.press('ArrowDown')
    await p.keyboard.press('Enter')
    const retry = p.getByText('Çıkışı tekrar dene', { exact: true })
    await retry.waitFor()
    assert.equal(path(), '/documents')
    await p.unroute('**/auth/logout/')
    await retry.click()
    await p.waitForURL('**/login*')
    await p.goto(app + '/documents')
    await p.getByRole('button', { name: 'Login' }).waitFor()
    assert.equal(path(), '/login')
    console.log('Chromium OK', bounds)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}

run().catch(error => {
  console.error(error)
  process.exitCode = 1
})
