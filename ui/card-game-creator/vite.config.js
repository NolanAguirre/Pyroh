import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const HOST = process.env.HOST || readFileSync(new URL('./env-dir/default/HOST', import.meta.url), 'utf8').trim()
const PORT = process.env.PORT || readFileSync(new URL('./env-dir/default/PORT', import.meta.url), 'utf8').trim()
const API_TARGET = process.env.API_TARGET || readFileSync(new URL('./env-dir/default/API_TARGET', import.meta.url), 'utf8').trim()

export default defineConfig({
  base: '/card-game-creator/',
  clearScreen: false,
  plugins: [react()],
  server: {
    host: HOST,
    port: Number(PORT),
    strictPort: true,
    allowedHosts: ['app.home'],
    hmr: { path: 'hmr' },
    proxy: {
      '^/card-game-creator/api(?:/|$)': {
        target: API_TARGET,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/card-game-creator\/api(?=\/|$)/, ''),
      },
    },
  },
})
