import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  base: './',
  plugins: [vue()],
  resolve: {
    alias: [
      { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) },
      // evtd 0.2.4 walks parentNode and misses document listeners at a shadow boundary.
      { find: /^evtd$/, replacement: fileURLToPath(new URL('./src/shadow-events.ts', import.meta.url)) },
    ],
  },
  build: {
    target: 'es2022',
    cssCodeSplit: false,
    // The classic page loads one app module. Keep the XLSX worker on its own URL.
    rollupOptions: { output: { inlineDynamicImports: true, entryFileNames: 'numarator.js' } },
  },
  worker: { format: 'es' },
})
