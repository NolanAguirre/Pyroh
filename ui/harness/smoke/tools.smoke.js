import { test, expect } from './fixture.js'

const workspaceId = 'w_smoke'
const root = '/tmp/smoke'
const workspaceQuery = { workspace: workspaceId }

const mockGet = async (page, path, json, query = {}) => {
  await page.route(url => url.pathname === `/harness/api/${path}`, route => {
    const request = route.request()
    const { searchParams } = new URL(request.url())
    if (request.method() !== 'GET' || Object.entries(query).some(([key, value]) => searchParams.get(key) !== value)) {
      return route.fallback()
    }
    return route.fulfill({ json })
  })
}

const mockProviders = page => mockGet(page, 'providers', {
  providers: [{
    id: 'codex',
    displayName: 'Codex',
    implemented: true,
    models: [{ id: 'smoke-model', displayName: 'Smoke Model', isDefault: true }],
  }],
})

test('editor shows workspace files with no open tabs', async ({ page, openScreen }) => {
  await mockGet(page, 'editor/list', {
    root,
    entries: [{ name: 'smoke.js', path: 'smoke.js', type: 'file' }],
  }, { ...workspaceQuery, path: '' })

  await openScreen('editor')

  await expect(page.getByText('smoke.js', { exact: true })).toBeVisible()
  await expect(page.getByText('Open a file from the explorer', { exact: true })).toBeVisible()
})

test('terminal selects the existing workspace tab', async ({ page, openScreen }) => {
  // An empty workspace terminal list triggers automatic creation.
  const terminal = { id: 't_smoke', name: 'Smoke terminal', workspaceId, cwd: root }
  await mockGet(page, 'terminal', { terminals: [terminal] }, { all: '1' })
  await mockGet(page, 'terminal/groups', { groups: [] }, { all: '1' })

  await openScreen('terminal', { term: terminal.id })

  await expect(page.getByRole('tab', { name: /Smoke terminal/, selected: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'New terminal', exact: true })).toBeVisible()
})

test('git shows a clean workspace on main', async ({ page, openScreen }) => {
  await mockGet(page, 'git/status', {
    root, branch: 'main', detached: false, upstream: null, ahead: 0, behind: 0, remotes: [], files: [],
  }, workspaceQuery)
  await mockGet(page, 'git/branches', {
    current: 'main', local: [{ name: 'main' }], remote: [],
  }, workspaceQuery)
  await mockGet(page, 'git/log', { commits: [] }, workspaceQuery)

  await openScreen('git')

  await expect(page.getByText('Working tree clean.', { exact: true })).toBeVisible()
  await expect(page.getByPlaceholder(/commit on "main"/)).toBeVisible()
})

test('council loads workspace settings and the prompt', async ({ page, openScreen }) => {
  await mockProviders(page)
  await mockGet(page, 'council/config', {
    config: { members: [], maxRounds: 3 },
  })
  await mockGet(page, 'council/runs', { runs: [] }, { workspaceId })

  await openScreen('council')

  await expect(page.getByRole('spinbutton', { name: 'Maximum rounds' })).toHaveValue('3')
  await expect(page.getByRole('textbox', { name: 'Council prompt' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Start council' })).toBeDisabled()
})

test('vision can start with a vision document and no changelog', async ({ page, openScreen }) => {
  await mockProviders(page)
  await mockGet(page, 'vision-mode/settings', {
    settings: { implementer: { provider: 'codex', model: 'smoke-model' }, cycleCount: 2 },
  })
  await mockGet(page, 'vision-mode/runs', {
    runs: [],
    documents: [
      { document: 'vision', exists: true, revision: 'v1' },
      { document: 'changelog', exists: false },
    ],
  }, { workspaceId })

  await openScreen('vision')

  await expect(page.getByRole('combobox', { name: 'Implementer model' })).toHaveValue('smoke-model')
  await expect(page.getByText('Vision: found (revision v1) · Changelog: missing')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Start Vision mode' })).toBeEnabled()
})

test('vision shows the changelog summary in its own session after implementation', async ({ page, openScreen }) => {
  const implementer = { provider: 'codex', model: 'smoke-model' }
  const run = { id: '11111111-1111-4111-8111-111111111111', workspaceId, status: 'completed', cycle: 1, cycleCount: 1 }
  const cycle = {
    number: 1,
    attempt: 1,
    implementation: { ...implementer, sessionId: 's_implementation', status: 'completed' },
    changelog: {
      provider: 'codex', model: 'summary-model', sessionId: 's_changelog', runId: 'r_changelog',
      status: 'completed', updated: true, visionChanged: false, result: 'Recorded the new search filters.',
    },
  }
  await mockProviders(page)
  await mockGet(page, 'vision-mode/settings', { settings: { implementer, cycleCount: 1 } })
  await mockGet(page, 'vision-mode/runs', {
    runs: [run],
    documents: [
      { document: 'vision', exists: true, revision: 'v1' },
      { document: 'changelog', exists: true, revision: 'c1' },
    ],
  }, { workspaceId })
  await mockGet(page, `vision-mode/runs/${run.id}`, { run: { ...run, cycles: [cycle] } })

  await openScreen('vision')

  await expect(page.getByText('Changelog: found (revision c1)')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open session s_implementation' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open session s_changelog' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open changelog transcript' })).toHaveAttribute('href', /#inspector=s_changelog&turn=r_changelog$/)
  await expect(page.getByText('Recorded the new search filters.')).toBeVisible()
})

test('code stats finishes scanning an empty workspace', async ({ page, openScreen }) => {
  await mockGet(page, 'analytics/code-stats', {
    stats: { root, files: [], languages: {}, skipped: { binary: 0, large: 0 } },
  }, workspaceQuery)

  await openScreen('code-stats')

  await expect(page.getByText('No text files match the current filters.', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Rescan', exact: true })).toBeEnabled()
})
