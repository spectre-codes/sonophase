import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

export default defineConfig({
  cacheDir: '.vite-cache',
  server: { hmr: false },
  optimizeDeps: { include: ['mediabunny', 'firebase/ai', 'firebase/app-check', 'firebase/app'] },
  build: {
    target: 'es2022',
    rollupOptions: {
      preserveEntrySignatures: 'strict',
      output: { entryFileNames: '[name].js' },
      input: {
        workstation: fileURLToPath(new URL('./index.html', import.meta.url)),
        harness: fileURLToPath(new URL('./harness/index.html', import.meta.url)),
        engine: fileURLToPath(new URL('./src/index.ts', import.meta.url))
      }
    }
  },
  worker: { format: 'es' }
})
