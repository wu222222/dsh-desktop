import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

/**
 * Renderer build for the Electron window. Output is loaded via
 * `BrowserWindow.loadFile(dist/renderer/index.html)`, so:
 *  - `base: './'` → relative asset URLs (file:// can't use absolute /assets).
 *  - CSP stays `script-src 'self'`: Vite emits local static JS, no inline.
 * `@dsh-cc/core` resolves through the pnpm workspace link to packages/core/lib.
 */
export default defineConfig({
  root: path.resolve(here, 'src/ui'),
  base: './',
  plugins: [react()],
  build: {
    outDir: path.resolve(here, 'dist/renderer'),
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
  },
})
