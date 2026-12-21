// src/main.ts
import { createApp, createRenderer, nodeOps, patchProp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
import './styles/main.css'
import { initialize } from './runtime'
import { maintenanceNotice } from './stores/maintenance'
import { applicationRoot, sharePointRoot } from './host'
import logo from './assets/numarator.svg?inline'

// Keep the entry module evaluable while a development seed chunk imports
// shared helpers. Top-level await would deadlock that dependency cycle.
async function start(root: HTMLElement, web?: string) {
  await initialize(web, notice => { maintenanceNotice.value = notice })
  const shadow = sharePointRoot()
  if (shadow) {
    const icon = document.createElement('link')
    icon.rel = 'icon'
    icon.dataset.numaratorIcon = ''
    icon.href = logo
    document.head.appendChild(icon)
    document.title = 'Numaratör'
  }
  // Naive UI teleports menus, messages and dialogs to "body". The page body
  // is inert under showModal(), so resolve those targets in this app only.
  const renderer = shadow && createRenderer<Node, Element>({
    ...nodeOps, patchProp,
    querySelector: selector => selector === 'body'
      ? shadow.getElementById('numarator-overlays') : shadow.querySelector(selector),
  })
  const app = renderer ? renderer.createApp(App) : createApp(App)
  if (shadow) app.provide('layoutContainer', root)
  app.use(createPinia())
  app.use(router)
  await router.isReady()
  root.replaceChildren()
  app.mount(root)
}

const root = applicationRoot()
if (root) start(root, root.dataset.webUrl).catch(error => {
  root.setAttribute('role', 'alert')
  root.textContent = 'Numaratör başlatılamadı. Site ayarlarını denetleyin.'
  throw error
})
