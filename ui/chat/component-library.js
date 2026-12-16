import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { transformWithEsbuild } from 'vite'

const source = realpathSync(fileURLToPath(new URL('../../component-library/src', import.meta.url)))

const componentLibrary = () => ({
  name: 'component-library-source',
  enforce: 'pre',
  config: () => ({
    resolve: {
      dedupe: ['react', 'react-dom', 'react-virtuoso'],
      alias: [
        { find: /^component-library$/, replacement: `${source}/index.js` },
        { find: /^component-library\/dist\/component-library\.css$/, replacement: '\0component-library-css' },
      ],
    },
    // The linked source is outside this app; watch and transform it directly.
    server: { fs: { allow: [
      fileURLToPath(new URL('.', import.meta.url)),
      fileURLToPath(new URL('../harness/src/common', import.meta.url)),
      fileURLToPath(new URL('../harness/src/components/Dictate', import.meta.url)),
      fileURLToPath(new URL('../harness/src/components/Sidebar/icons.jsx', import.meta.url)),
      fileURLToPath(new URL('../harness/src/components/WavenetSettings.jsx', import.meta.url)),
      fileURLToPath(new URL('../harness/src/components/WavenetSettings.css', import.meta.url)),
      source,
    ] } },
    optimizeDeps: {
      exclude: ['component-library'],
      esbuildOptions: { loader: { '.js': 'jsx' } },
    },
  }),
  resolveId: (id) => {
    if (id === '\0component-library-css') return id
  },
  load: (id) => {
    // Source components import their own CSS in development and production.
    if (id === '\0component-library-css') return 'export {}'
  },
  transform: (code, id) => {
    const file = id.split('?')[0]
    if (file.startsWith(`${source}/`) && file.endsWith('.js')) {
      return transformWithEsbuild(code, file, {
        loader: 'jsx',
        jsx: 'automatic',
        jsxDev: process.env.NODE_ENV !== 'production',
      })
    }
  },
})

export default componentLibrary
