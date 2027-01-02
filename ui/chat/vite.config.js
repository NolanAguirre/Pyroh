import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import componentLibrary from '../../component-library/vite.js'

// s6-envdir (make start) or explicit environment values override these defaults.
const HARNESS_PUBLIC_URL = process.env.HARNESS_PUBLIC_URL || 'http://127.0.0.1:6060'
const HOST = process.env.HOST || readFileSync(new URL('./env-dir/default/HOST', import.meta.url), 'utf8').trim()
const PORT = process.env.PORT || readFileSync(new URL('./env-dir/default/PORT', import.meta.url), 'utf8').trim()
const API_TARGET = process.env.API_TARGET || readFileSync(new URL('./env-dir/default/API_TARGET', import.meta.url), 'utf8').trim()
const EDITOR_API_TARGET = process.env.EDITOR_API_TARGET || readFileSync(new URL('./env-dir/default/EDITOR_API_TARGET', import.meta.url), 'utf8').trim()
const VOICE_API_TARGET = process.env.VOICE_API_TARGET || 'http://127.0.0.1:6016'
const HARNESS_API_TARGET = process.env.HARNESS_API_TARGET || 'http://127.0.0.1:6000'

export default defineConfig({
  base: '/chat/',
  clearScreen: false,
  plugins: [componentLibrary(), react()],
  server: {
    host: HOST,
    allowedHosts: ['app.home'],
    port: Number(PORT),
    strictPort: true,
    fs: {
      allow: [
        fileURLToPath(new URL('.', import.meta.url)),
        fileURLToPath(new URL('../harness/src/common', import.meta.url)),
        fileURLToPath(new URL('../harness/src/components/Dictate', import.meta.url)),
        fileURLToPath(new URL('../harness/src/components/Sidebar/icons.jsx', import.meta.url)),
        fileURLToPath(new URL('../harness/src/components/WavenetSettings.jsx', import.meta.url)),
        fileURLToPath(new URL('../harness/src/components/WavenetSettings.css', import.meta.url)),
      ],
    },
    proxy: {
      '^/harness/(?:m/|machines\\.json$)': { target: HARNESS_PUBLIC_URL, changeOrigin: true, ws: true, xfwd: true },
      '^/(?:harness/)?api/voice(?:/|$)': {
        rewrite: path => path.replace(/^\/harness(?=\/api\/voice)/, ''),
        target: VOICE_API_TARGET,
        changeOrigin: true,
        timeout: 150000,
        proxyTimeout: 150000,
      },
      '^/harness/api(?:/|$)': {
        target: HARNESS_API_TARGET,
        changeOrigin: true,
        xfwd: true,
        rewrite: (path) => path.replace(/^\/harness(?=\/api(?:\/|$))/, ''),
      },
      '/chat/api': {
        target: API_TARGET,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/chat\/api/, ''),
      },
      '^/api/editor(?:/|$)': {
        target: EDITOR_API_TARGET,
        changeOrigin: true,
      },
    },
  },
})
