import react from '@vitejs/plugin-react'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig, searchForWorkspaceRoot } from 'vite'

const HOST = process.env.HOST || '0.0.0.0'
const PORT = Number(process.env.PORT || 6001)
const HARNESS_PUBLIC_URL = process.env.HARNESS_PUBLIC_URL || 'http://127.0.0.1:6060'
const KANBAN_API_URL = process.env.KANBAN_API_URL || 'http://127.0.0.1:6011'

const libRoot = realpathSync(fileURLToPath(new URL('../../component-library', import.meta.url)))
const triggersRoot = realpathSync(fileURLToPath(new URL('../../packages/prompt-triggers', import.meta.url)))
const kanbanProxy = {
  target: KANBAN_API_URL,
  changeOrigin: true,
  xfwd: true,
  rewrite: (path) => path.replace(/^\/harness\/kanban-api(?=\/|$)/, ''),
}

const proxy = {
  '/harness/kanban-api/': kanbanProxy,
  '^/harness/(?:m/|api/|machines\\.json$)': { target: HARNESS_PUBLIC_URL, ws: true, changeOrigin: true },
}

export default defineConfig({
  clearScreen: false,
  base: '/harness/',
  plugins: [react()],
  resolve: {
    alias: [
      { find: /^component-library$/, replacement: `${libRoot}/src/index.js` },
      { find: /^prompt-triggers$/, replacement: `${triggersRoot}/index.js` },
    ],
    dedupe: ['react', 'react-dom', 'react-virtuoso', '@xterm/xterm'],
  },
  server: {
    host: HOST,
    port: PORT,
    strictPort: true,
    allowedHosts: true,
    proxy,
    fs: {
      allow: [searchForWorkspaceRoot(process.cwd()), libRoot, triggersRoot, fileURLToPath(new URL('../chat/src', import.meta.url))],
    },
    watch: {
      usePolling: true,
      interval: 500,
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
