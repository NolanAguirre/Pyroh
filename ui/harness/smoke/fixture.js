import { createRequire } from 'node:module'
import { test as base, expect } from '@playwright/test'

// Playwright transpiles the registry's data-only TypeScript in the service's CommonJS package.
const { MODES, PANELS, TOOLS } = createRequire(import.meta.url)('../../../services/harness/src/registry/builtins.ts')
const workspace = { id: 'w_smoke', name: 'Smoke Workspace', cwd: '/tmp/smoke' }
const registry = { modes: MODES, panels: PANELS, tools: TOOLS, pluginErrors: [] }
const model = { id: 'smoke-model', displayName: 'Smoke Model', isDefault: true }
const provider = { id: 'codex', displayName: 'Codex', implemented: true, models: [model] }
const defaults = { provider: provider.id, model: model.id }

// The jobs sidebar creates its own shell on mount, even without a terminal view.
const terminal = { id: 't_smoke', workspaceId: workspace.id, cwd: workspace.cwd, name: 'Smoke Shell' }
const responses = new Map([
  ['GET machines.json', { self: null, machines: [] }],
  ['GET api/workspaces', { workspaces: [workspace] }],
  ['GET api/registry', registry],
  [`GET api/workspaces/${workspace.id}/registry`, registry],
  [`GET api/workspaces/${workspace.id}/sessions`, { sessions: [] }],
  ['GET api/sessions', { sessions: [] }],
  ['GET api/providers', { providers: [provider] }],
  ['GET api/ui', { settings: {} }],
  ['GET api/session-defaults', { harness: defaults, external: defaults }],
  ['GET api/model-settings', { settings: [], values: {} }],
  ['GET api/briefing', { topics: [] }],
  ['GET api/notepad/files', { files: ['notes.md'] }],
  ['GET api/notepad', { text: '' }],
  ['POST api/completion-notifications/speech/claim', { events: [] }],
  ['POST api/terminal', { terminal }],
  ['GET api/terminal', { terminals: [terminal] }],
])

const assets = new Set(['script', 'stylesheet', 'image', 'font', 'manifest'])

const installRoutes = async (context, baseURL) => {
  const root = new URL(baseURL)
  await context.routeWebSocket('**/*', () => {})
  await context.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    const type = request.resourceType()
    if (type === 'eventsource') return route.fulfill({ status: 204 })
    if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) return route.abort()

    const path = url.pathname.slice(root.pathname.length)
    const key = `${request.method()} ${path}`
    if (responses.has(key)) return route.fulfill({ json: responses.get(key) })

    // Only the UI document and Vite assets may reach the server, never its proxies.
    const proxy = /^(api|kanban-api|m)(\/|$)|^machines\.json$/.test(path)
    if (request.method() === 'GET' && !proxy && (assets.has(type) || (type === 'document' && !path))) {
      return route.continue()
    }
    return route.fulfill({ status: 501, json: { error: `Unhandled smoke request ${key}` } })
  })
}

export const test = base.extend({
  serviceWorkers: 'block',
  page: async ({ page, baseURL }, use) => {
    const errors = []
    page.on('pageerror', error => errors.push(error.stack || error.message))
    await installRoutes(page.context(), baseURL)
    await use(page)
    expect(errors, 'Uncaught browser errors').toEqual([])
  },
  openScreen: async ({ page }, use) => {
    await use((view = '', params = {}) => {
      const query = new URLSearchParams(params)
      query.set('workspace', workspace.id)
      if (view) query.set('view', view)
      return page.goto(`./?${query}`)
    })
  },
})

export { expect }
