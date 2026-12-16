import { test, expect } from './fixture.js'

const session = {
  id: 's_smoke',
  workspaceId: 'w_smoke',
  name: 'Smoke chat',
  cwd: '/tmp/smoke',
  provider: 'codex',
  mode: 'agent',
  status: 'idle',
  createdAt: 1735689600000,
  updatedAt: 1735689600000,
}

const mockSession = async page => {
  await page.route('**/api/**', route => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    const path = `${request.method()} ${pathname.slice(pathname.lastIndexOf('/api/'))}`

    switch (path) {
      case `GET /api/workspaces/${session.workspaceId}/sessions`:
        return route.fulfill({ json: { sessions: [session] } })
      case `GET /api/sessions/${session.id}/events`:
        return route.fulfill({
          contentType: 'text/event-stream',
          body: `event: session\ndata: ${JSON.stringify(session)}\n\nevent: ready\ndata: {}\n\n`,
        })
      case `GET /api/sessions/${session.id}/completion-notification`:
        return route.fulfill({ json: { request: null, latest: null } })
      case `POST /api/sessions/${session.id}/prompt-evaluation`:
        return route.fulfill({ json: { highlights: [], triggered: [] } })
      default:
        return route.fallback()
    }
  })
}

test('the default shell shows the active workspace and quick actions', async ({ page, openScreen }) => {
  await openScreen()

  const hero = page.locator('.app__placeholder-hero')
  await expect(hero.getByRole('heading', { name: 'Multi-Agent Development Environment' })).toBeVisible()
  await expect(hero.getByText('Active Workspace: Smoke Workspace', { exact: true })).toBeVisible()
  await expect(hero.getByText('/tmp/smoke', { exact: true })).toBeVisible()
  await expect(hero.getByRole('button', { name: '+ Start Session', exact: true })).toBeVisible()
})

test('the session query opens the selected chat and composer', async ({ page, openScreen }) => {
  await mockSession(page)
  await openScreen('', { session: session.id })

  const chat = page.locator('.session-view')
  await expect(chat.locator('.session-view__header')).toContainText(session.name)
  await expect(chat.getByRole('heading', { name: 'No activity in this session yet' })).toBeVisible()
  const prompt = chat.locator('textarea.composer__input')
  await expect(prompt).toBeVisible()
  await expect(prompt).toBeEditable()
})

test('mobile navigation switches between Sessions, Chat and Jobs', async ({ page, openScreen }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openScreen()

  const sessions = page.getByText('No sessions in this workspace yet.', { exact: true })
  const chat = page.getByText('Active Workspace: Smoke Workspace', { exact: true })
  const jobs = page.getByText('No recent jobs.', { exact: true })
  await expect(sessions).toBeVisible()
  await page.getByRole('tab', { name: 'Chat', exact: true }).click()
  await expect(chat).toBeVisible()
  await expect(sessions).toBeHidden()
  await page.getByRole('tab', { name: 'Jobs', exact: true }).click()
  await expect(jobs).toBeVisible()
  await expect(chat).toBeHidden()
  await page.getByRole('tab', { name: 'Sessions', exact: true }).click()
  await expect(sessions).toBeVisible()
  await expect(jobs).toBeHidden()
})
