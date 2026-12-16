import { test, expect } from './fixture.js'

const mockGet = (page, path, json) => page.route(`./api/${path}`, route =>
  route.request().method() === 'GET' ? route.fulfill({ json }) : route.fallback()
)

test('standalone microphone connects to its opener with fake audio', async ({ page, openScreen }) => {
  const context = page.context()
  await context.addInitScript(() => {
    if (location.pathname !== '/harness/microphone.html') return
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: async () => ({ getTracks: () => [] }) },
    })
    window.MediaRecorder = new Proxy(MediaRecorder, {
      construct: () => ({ start: () => {} }),
    })
  })
  await openScreen()
  const destination = new URL(page.url()).origin
  const recorder = new URL('./microphone.html', page.url())
  recorder.hostname = 'localhost'

  // The popup's first navigation is routed by its context. Allow only the recorder document.
  await context.route(url => url.origin === recorder.origin && url.pathname === recorder.pathname, route => {
    const request = route.request()
    if (request.method() !== 'GET' || request.resourceType() !== 'document') return route.fallback()
    return route.continue()
  })
  await context.route(new URL('./api/voice/recorder', recorder).href, route => {
    const request = route.request()
    if (request.method() !== 'POST' || request.headers()['x-recorder-ticket'] !== 'smoke') return route.fallback()
    return route.fulfill({ json: { destination } })
  })

  const opened = page.waitForEvent('popup')
  await page.evaluate(url => {
    const popup = window.open(url, '_blank')
    window.addEventListener('message', event => {
      if (event.source !== popup || event.origin !== new URL(url).origin || event.data?.type !== 'mic-ready') return
      popup.postMessage({ type: 'mic-connect', ticket: 'smoke' }, event.origin)
    })
  }, `${recorder.href}#${destination}`)
  const popup = await opened
  await expect(popup.getByRole('heading', { name: 'Harness microphone' })).toBeVisible()
  await expect(popup.getByText(destination, { exact: true })).toBeVisible()
  await expect(popup.getByRole('status')).toHaveText('Recording…')
  await expect(popup.getByRole('button', { name: 'Stop and transcribe' })).toBeEnabled()
  await popup.close()
})

const openSidebarButton = async (page, openScreen, name) => {
  await openScreen()
  await page.getByRole('button', { name, exact: true }).click()
}

test('Notepad opens the selected note in the editor', async ({ page, openScreen }) => {
  await openSidebarButton(page, openScreen, 'Notepad')
  const files = page.getByRole('tablist', { name: 'Note files' })
  await expect(files.getByRole('tab', { name: 'notes.md', selected: true })).toBeVisible()
  const editor = page.getByRole('tabpanel', { name: 'notes.md' }).getByRole('textbox')
  await expect(editor).toBeVisible()
  await expect(editor).toBeEditable()
})

test('Briefing opens with no unread task updates', async ({ page, openScreen }) => {
  await openSidebarButton(page, openScreen, 'Briefing')
  const briefing = page.getByRole('dialog', { name: 'Briefing', exact: true })
  await expect(briefing.getByText('Requested task updates · 0 unread briefs')).toBeVisible()
  await expect(briefing.getByText('No unread briefs.')).toBeVisible()
})

test('New session opens the form with workspace defaults', async ({ page, openScreen }) => {
  await openSidebarButton(page, openScreen, 'New session')
  await expect(page.getByRole('heading', { name: 'New Session', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Smoke Model', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Create Session', exact: true })).toBeEnabled()
})

test('Dictate opens the note editor and empty notes from the sidebar', async ({ page, openScreen }) => {
  await mockGet(page, 'dictation', { revision: 0, notes: [], summary: null })
  await mockGet(page, 'voice/config', { localRecorder: false })
  await openSidebarButton(page, openScreen, 'Dictate')
  const modes = page.getByRole('navigation', { name: 'Speech window mode' })
  await expect(modes.getByRole('button', { name: 'Dictate' })).toHaveAttribute('aria-pressed', 'true')
  const notes = page.getByRole('region', { name: 'Dictate', exact: true })
  await expect(notes.getByPlaceholder('Dictate or type a note')).toBeVisible()
  await expect(notes.getByText('No notes yet.', { exact: true })).toBeVisible()
})

const openMenuItem = async (page, openScreen, name, role = 'button') => {
  await openSidebarButton(page, openScreen, 'More')
  await page.getByRole(role, { name, exact: true }).click()
}

test('Setup shows the active profile and its configured field', async ({ page, openScreen }) => {
  await mockGet(page, 'setup', {
    profile: 'smoke',
    components: [{
      id: 'services/harness',
      fields: [{ key: 'LOG_LEVEL', kind: 'string', configured: true, source: 'profile', value: 'info' }],
    }],
  })
  await openMenuItem(page, openScreen, 'Setup')
  await expect(page.getByRole('heading', { name: 'Environment profile smoke' })).toBeVisible()
  const level = page.getByRole('textbox', { name: 'LOG_LEVEL' })
  await expect(level).toBeVisible()
  await expect(level).toHaveValue('info')
})

test('Remotes shows empty manual and discovered machine lists', async ({ page, openScreen }) => {
  await mockGet(page, 'remotes', { config: { machines: [] }, discovered: [], lanEnabled: false })
  await page.route('./api/discovery/lan/search', route => {
    if (route.request().resourceType() !== 'eventsource') return route.fallback()
    return route.fulfill({ contentType: 'text/event-stream', body: 'data: {"done":true,"available":true}\n\n' })
  })
  await openMenuItem(page, openScreen, 'Remotes')
  await expect(page.getByText('No manual remotes configured.')).toBeVisible()
  await expect(page.getByText('No other Pyroh machines found.')).toBeVisible()
})

test('General settings loads local voice options', async ({ page, openScreen }) => {
  await page.addInitScript(() => { delete window.PushManager })
  await mockGet(page, 'config', { spellcheck: true, sessionNaming: true })
  await mockGet(page, 'voice/config', { wavenetAvailable: false })
  await mockGet(page, 'voice/voices', {
    available: true,
    defaultVoice: 'local',
    voices: [{ id: 'local', label: 'Local', speakers: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] }],
  })
  await openMenuItem(page, openScreen, 'General settings')
  await expect(page.getByRole('heading', { name: 'General settings' })).toBeVisible()
  await expect(page.getByText('Narrator', { exact: true })).toBeVisible()
})

const menuScreens = [
  { name: 'Hotkeys', text: ['Global key bindings', 'Non-input-focused key bindings'] },
  { name: 'Modes and nodes', text: ['No model settings are registered.'] },
  { name: 'New session defaults', text: ['New sessions in Harness', 'New sessions from API'] },
  {
    name: 'Dictionary', role: 'tab', text: ['No custom words or phrases yet.'],
    mock: ['ui', { settings: { spellcheckDictionary: [] } }],
  },
  {
    name: 'New workspace', text: ['Workspace Name', 'No subdirectories in this path.'],
    mock: ['workdir', { path: '/tmp/smoke', parent: null, entries: [] }],
  },
]

for (const { name, role, text, mock } of menuScreens) {
  test(`More opens ${name}`, async ({ page, openScreen }) => {
    if (mock) await mockGet(page, ...mock)
    await openMenuItem(page, openScreen, name, role)
    for (const label of text) await expect(page.getByText(label, { exact: true })).toBeVisible()
  })
}
