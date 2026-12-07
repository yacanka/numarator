import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    ...(process.env.NUMARATOR_DEV_NO_WATCH === '1' ? { watch: null, hmr: false } : {}),
    proxy: {
      '/api': process.env.NUMARATOR_DEV_BACKEND_URL || 'http://127.0.0.1:8000',
    },
  },
})
