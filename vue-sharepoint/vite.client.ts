import { defineConfig } from 'vite'

export default defineConfig({
  base:'./',
  build:{
    target:'es2022',outDir:'dist/client',
    lib:{entry:'src/sdk.ts',formats:['es'],fileName:()=> 'numarator.js'},
  },
})
