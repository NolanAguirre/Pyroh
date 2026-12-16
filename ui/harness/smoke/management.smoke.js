import { test, expect } from './fixture.js'

const mockPanelReads = async (page, responses) => {
  await page.route('**/harness/api/**', route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (request.method() !== 'GET' || !Object.hasOwn(responses, path)) return route.fallback()
    return route.fulfill({ json: responses[path] })
  })
}

test('analytics shows an empty tool-call range', async ({ page, openScreen }) => {
  await mockPanelReads(page, {
    '/harness/api/analytics/checkpoints': { checkpoints: [] },
    '/harness/api/analytics/tool-calls': { stats: { totals: { calls: 0 }, byTool: [] } },
  })
  await openScreen('analytics')

  await expect(page.getByText('Tool-call analytics', { exact: true })).toBeVisible()
  await expect(page.getByText('No tool calls in this range.', { exact: true })).toBeVisible()
  await expect(page.locator('.analytics').getByRole('alert')).toHaveCount(0)
})

test('usage shows empty subscriptions and API spending', async ({ page, openScreen }) => {
  await mockPanelReads(page, {
    '/harness/api/usage': { subscriptions: [], api: [], generatedAt: '2026-01-01T00:00:00Z' },
  })
  await openScreen('usage')

  await expect(page.getByText('No subscription usage reported for this machine.', { exact: true })).toBeVisible()
  await expect(page.getByText('No API spending reported for this machine.', { exact: true })).toBeVisible()
})

test('scheduler shows the polling interval and empty job list', async ({ page, openScreen }) => {
  await mockPanelReads(page, {
    '/harness/api/scheduler/jobs': { jobs: [], pollMinutes: 5, checkedAt: null },
  })
  await openScreen('scheduler')

  await expect(page.getByText('Checks every 5 minutes', { exact: true })).toBeVisible()
  await expect(page.getByText('No scheduled jobs configured on this machine.', { exact: true })).toBeVisible()
})

test('memories shows an empty list and memory controls', async ({ page, openScreen }) => {
  await mockPanelReads(page, {
    '/harness/api/memory/memories': { memories: [] },
  })
  await openScreen('memories')

  await expect(page.getByText('No memories yet.', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add memory', exact: true })).toBeEnabled()
})

test('registry loads the workspace overview and each management tab', async ({ page, openScreen }) => {
  await mockPanelReads(page, {
    '/harness/api/workspaces/w_smoke/registry/explain': {
      workspace: { name: 'Smoke Workspace', cwd: '/tmp/smoke' },
      sources: [],
      rules: [],
      policies: [],
      modes: [],
      tools: [],
      panels: [],
      flags: [{ id: 'smoke', label: 'Smoke flag', description: 'A workspace flag', modes: [] }],
    },
    '/harness/api/prompts': { prompts: [], models: [], modes: [], triggerOptions: [] },
    '/harness/api/prompt-automations': { rules: [], events: [], argumentTypes: [] },
    '/harness/api/prompt-automations/executions': { executions: [] },
    '/harness/api/workspaces/w_smoke/registry/mcp': {
      services: [],
      sources: [],
      scopes: [{ scope: 'workspace', revision: 'smoke' }],
    },
  })
  await openScreen('registry')

  const registry = page.locator('.registry')
  const selectTab = name => registry.getByRole('tab', { name, exact: true }).click()
  await expect(registry.getByText('No tools registered.', { exact: true })).toBeVisible()

  await selectTab('Flags')
  await expect(registry.getByText('Smoke flag', { exact: true })).toBeVisible()

  await selectTab('Prompts')
  await expect(registry.getByText(/^0 logical prompts/)).toBeVisible()

  await selectTab('Automation')
  await expect(registry.getByText(/^No automations configured\./)).toBeVisible()
  await expect(registry.getByRole('alert')).toHaveCount(0)

  await selectTab('MCPs')
  await expect(registry.getByText('No MCP services registered.', { exact: true })).toBeVisible()
})
