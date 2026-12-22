// Serialized into ScriptEditor.html. Keep this function self-contained.
export function launchNumarator(prefix) {
  'use strict'
  const host = document.getElementById('numarator-host')
  if (!host || host.shadowRoot) return
  const shadow = host.attachShadow({ mode: 'open' })
  // Only the native editor state may suppress the app. Never use URL switches.
  if (document.querySelector('[name="MSOLayout_InDesignMode"]')?.value === '1' ||
      document.querySelector('[name="MSOSPWebPartManager_DisplayModeName"]')?.value === 'Design') {
    shadow.textContent = 'Numaratör · Düzenleme modu'
    return
  }

  const dialog = document.createElement('dialog')
  const root = document.createElement('div')
  root.id = 'numarator-app'
  root.dataset.pageTitle = document.title
  document.title = 'Numaratör'
  root.textContent = 'Numaratör yükleniyor…'
  const overlays = document.createElement('div')
  overlays.id = 'numarator-overlays'
  function fail(message) {
    root.setAttribute('role', 'alert')
    root.textContent = message
  }
  if (typeof dialog.showModal !== 'function') {
    shadow.appendChild(root)
    fail('Tam sayfa görünümü için güncel Edge veya Chrome kullanın.')
    return
  }

  dialog.setAttribute('aria-label', 'Numaratör')
  dialog.setAttribute('closedby', 'none')
  dialog.lang = 'tr'
  dialog.dir = 'ltr'
  dialog.style.cssText = 'position:fixed;inset:0;margin:0;padding:0;border:0;width:100%;height:100%;' +
    'max-width:none;max-height:none;overflow:hidden;overscroll-behavior:contain;font:14px/1.6 system-ui'
  dialog.append(root, overlays)
  shadow.appendChild(dialog)
  // Esc still reaches menus, forms and nested dialogs.
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !dialog.querySelector('dialog[open]')) event.preventDefault()
  }, true)
  dialog.addEventListener('cancel', event => event.preventDefault())
  dialog.showModal()

  let web
  const raw = window._spPageContextInfo?.webAbsoluteUrl
  if (typeof raw !== 'string' || !raw.trim()) {
    fail('Uygulama adresi bulunamadı. Numaratör bağlantısını kontrol edin.')
    return
  }
  try {
    const site = new URL(raw)
    if (site.protocol !== 'https:' || site.origin !== window.location.origin ||
        site.username || site.password || /[?#\\]/.test(raw)) throw new Error()
    web = site.href.replace(/\/+$/, '')
  } catch {
    fail('Uygulama adresi sayfayla aynı kaynaktan ve HTTPS üzerinden olmalı.')
    return
  }

  root.dataset.webUrl = web
  const base = web + '/' + prefix + '/'
  // Validate the entire manifest before adding any elements. An invalid SRI
  // string could otherwise leave a resource without a usable digest.
  function validAsset(asset, extension) {
    if (typeof asset?.path !== 'string' || typeof asset.integrity !== 'string') return false
    const path = asset.path.replace(/\?v=[a-f0-9]{16}$/, '')
    return /^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/.test(path) && path.endsWith(extension) &&
      /^sha384-[A-Za-z0-9+/]{64}$/.test(asset.integrity)
  }
  async function readManifest() {
    const response = await fetch(base + 'manifest.json', {
      cache: 'no-store', mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) throw new Error()
    const { version, styles, main } = await response.json()
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(version) ||
        !Array.isArray(styles) || !styles.every(style => validAsset(style, '.css')) ||
        !validAsset(main, '.js')) throw new Error()
    return { styles, main }
  }

  function load(asset, isStyle) {
    return new Promise((resolve, reject) => {
      const element = document.createElement(isStyle ? 'link' : 'script')
      element.integrity = asset.integrity
      element.onload = resolve
      element.onerror = reject
      if (isStyle) {
        element.rel = 'stylesheet'
        element.href = base + asset.path
        shadow.appendChild(element)
      } else {
        element.type = 'module'
        element.src = base + asset.path
        document.head.appendChild(element)
      }
    })
  }
  readManifest()
    .then(async ({ styles, main }) => {
      await Promise.all(styles.map(style => load(style, true)))
      await load(main, false)
    })
    .catch(() => fail('Numaratör yüklenemedi. Sayfayı yenileyin. Sorun sürerse yöneticinize başvurun.'))
}
