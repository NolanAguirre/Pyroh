const { createRequire } = require('node:module')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const start = async ports => {
  const vite = createRequire(path.resolve('package.json')).resolve('vite')
  const { preview } = await import(pathToFileURL(vite))
  const hosts = ['127.0.0.1', 'localhost'].map(host => host + ':' + ports.ui)
  const local = ({ headers }) => hosts.includes(headers.host) &&
    (!headers.origin || headers.origin === 'http://' + headers.host)

  // Vite matches the original URL (including the query) before stripping its base.
  const route = (name, pattern, prefix = /^\/harness\//) => ({
    ['^(?:/harness)?/' + pattern + '(?=/|[?]|$)']: {
      target: 'http://127.0.0.1:' + ports[name],
      ws: name === 'terminal',
      bypass: req => local(req) ? undefined : false,
      rewrite: url => url.replace(prefix, '/'),
    },
  })

  return preview({
    configFile: false,
    base: '/harness/',
    preview: {
      host: '127.0.0.1', port: ports.ui, strictPort: true, cors: false,
      proxy: {
        ...route('terminal', 'api/terminal'),
        ...route('editor', 'api/editor'),
        ...route('git', 'api/git'),
        ...route('kanban', 'kanban-api', /^(?:\/harness)?\/kanban-api\/?/),
        ...route('harness-mcp', 'mcp'),
        ...route('harness', 'api'),
      },
    },
    plugins: [{
      name: 'local-harness',
      configurePreviewServer: server => {
        server.middlewares.use((req, res, next) => {
          if (!local(req)) return res.writeHead(403).end()
          const pathname = req.url.split('?')[0]
          if (pathname === '/' || pathname === '/harness') {
            return res.writeHead(302, { Location: '/harness/' }).end()
          }
          if (/^(?:\/harness)?\/machines\.json$/.test(pathname)) {
            return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"self":null,"machines":[]}')
          }
          if (/^(?:\/harness)?\/(?:m|spellcheck)(?:\/|$)/.test(pathname)) {
            return res.writeHead(404, { 'Content-Type': 'application/json' }).end('{"error":"Unavailable locally"}')
          }
          next()
        })
      },
    }],
  })
}

module.exports = { start }
