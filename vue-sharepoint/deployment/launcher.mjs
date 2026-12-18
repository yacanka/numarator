// Serialized into ScriptEditor.html. Keep this function self-contained.
export function launchNumarator(prefix, styles, main) {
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
  Promise.all(styles.map(style => load(style, true)))
    .then(() => load(main, false))
    .catch(() => fail('Numaratör yüklenemedi. Sayfayı yenileyin. Sorun sürerse yöneticinize başvurun.'))
}
