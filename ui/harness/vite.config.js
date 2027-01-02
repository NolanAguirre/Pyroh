import react from '@vitejs/plugin-react'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import componentLibrary from '../../component-library/vite.js'

const HOST = process.env.HOST || '0.0.0.0'
const PORT = Number(process.env.PORT || 6001)
const HARNESS_PUBLIC_URL = process.env.HARNESS_PUBLIC_URL || 'http://127.0.0.1:6060'
const KANBAN_API_URL = process.env.KANBAN_API_URL || 'http://127.0.0.1:6011'

const triggersRoot = realpathSync(fileURLToPath(new URL('../../packages/prompt-triggers', import.meta.url)))
const kanbanProxy = {
  target: KANBAN_API_URL,
  changeOrigin: true,
  xfwd: true,
  rewrite: (path) => path.replace(/^\/harness\/kanban-api(?=\/|$)/, ''),
}

const proxy = {
  '/harness/kanban-api/': kanbanProxy,
  '^/harness/(?:m/|api/|machines\\.json$)': { target: HARNESS_PUBLIC_URL, ws: true, changeOrigin: true, xfwd: true },
}

export default defineConfig({
  clearScreen: false,
  base: '/harness/',
  plugins: [componentLibrary(), react()],
  resolve: {
    alias: [
      { find: /^prompt-triggers$/, replacement: `${triggersRoot}/index.js` },
    ],
  },
  server: {
    host: HOST,
    port: PORT,
    strictPort: true,
    allowedHosts: true,
    proxy,
    fs: {
      allow: [triggersRoot, fileURLToPath(new URL('../chat/src', import.meta.url))],
    },
  },
  preview: {
    host: HOST,
    port: PORT,
    strictPort: true,
    allowedHosts: true,
    proxy,
  },
})
