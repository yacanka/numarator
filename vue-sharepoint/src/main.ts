// src/main.ts
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
import './styles/main.css'
import { initialize } from './runtime'

// Keep the entry module evaluable while a development seed chunk imports
// shared helpers. Top-level await would deadlock that dependency cycle.
initialize().then(() => {
  const app = createApp(App)
  app.use(createPinia())
  app.use(router)
  app.mount('#numarator-app')
}).catch(error => {
  const root = document.getElementById('numarator-app')
  if (root) root.textContent = 'Numaratör başlatılamadı. Site ayarlarını denetleyin.'
  throw error
})
