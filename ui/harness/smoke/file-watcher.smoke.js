import { test, expect } from './fixture.js'

const local = '/harness/api/file-watcher/watches'
const remote = '/harness/m/build/api/file-watcher/watches'
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const watch = {
  id: 'demo', name: 'Build log', path: `/tmp/${'logs/'.repeat(40)}build.log`,
  program: '/opt/bin/process', args: ['{file}'], enabled: true, debounceMs: 500,
  lastRunAt: '2026-01-01T00:00:00Z', lastExitCode: 3, lastError: 'Process failed',
}

const mockWatches = async (page, handle) => {
  await page.route('**/file-watcher/watches**', route => {
    const request = route.request()
    const { pathname, searchParams } = new URL(request.url())
    if (request.headers()['x-harness-file-watcher'] !== '1') {
      return route.fulfill({ status: 403, json: { error: 'Missing watcher header' } })
    }
    const response = handle(request.method(), pathname, searchParams, request.postDataJSON())
    return route.fulfill(response || { status: 400, json: { error: `Unexpected request to ${pathname}` } })
  })
}

test('More opens File Watcher and manages a local watch with literal arguments', async ({ page, openScreen }) => {
  await page.route('./api/workspaces', route => route.fulfill({ json: { workspaces: [] } }))
  let item
  const writes = []
  await mockWatches(page, (method, path, query, body) => {
    if (path !== local && path !== `${local}/one`) return
    if (method === 'GET') {
      if (path !== local) return { json: item }
      return { json: { items: item ? [item] : [], next: null } }
    }
    writes.push({ method, path, body })
    if (method === 'DELETE') {
      item = null
      return { json: { ok: true } }
    }
    item = { id: 'one', ...item, ...body }
    return { json: item }
  })
  await openScreen()
  await button(page, 'More').click()
  await button(page, 'File Watcher').click()
  await expect(page.getByText('No watches on this machine')).toBeVisible()
  await button(page, 'New watch').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Local machine')).toBeVisible()
  await page.reload()
  await dialog.getByLabel('File path').fill('/tmp/report file')
  await dialog.getByLabel('Program').fill('python3')
  const args = ['a b', '--input={file}', ' "$X" ', '', 'two\nlines']
  for (const [index, arg] of args.entries()) {
    await button(dialog, 'Add argument').click()
    await dialog.getByLabel(`Argument ${index + 1}`, { exact: true }).fill(arg)
  }
  await button(dialog, 'Create watch').click()
  await expect(page.getByText('Never run')).toBeVisible()
  expect(writes[0]).toEqual({ method: 'POST', path: local, body: { path: '/tmp/report file', program: 'python3', args, debounceMs: 500, enabled: true } })
  await button(page, 'Disable').click()
  await button(page, 'Enable').click()
  await expect(button(page, 'Disable')).toBeEnabled()
  expect(writes.slice(1).map(write => write.body)).toEqual([{ enabled: false }, { enabled: true }])
  await button(page, 'Edit').click()
  await dialog.getByLabel('Name (optional)').fill('Report')
  await dialog.getByLabel('Debounce (ms)').fill('0')
  await button(dialog, 'Remove argument 4').click()
  await button(dialog, 'Save changes').click()
  await expect(page.getByRole('heading', { name: 'Report' })).toBeVisible()
  expect(writes.at(-1)).toMatchObject({ method: 'PATCH', path: `${local}/one`, body: { debounceMs: 0, args: args.filter((_, index) => index !== 3) } })
  await button(page, 'Delete').click()
  await button(dialog, 'Cancel').click()
  expect(writes).toHaveLength(4)
  await button(page, 'Delete').click()
  await button(dialog, 'Delete watch').click()
  await expect(page.getByText('No watches on this machine')).toBeVisible()
  expect(writes.at(-1)).toMatchObject({ method: 'DELETE', path: `${local}/one` })
  await button(page, 'Back').click()
  await expect(page).not.toHaveURL(/watchMachine|file-watcher/)
})

test('machine selection routes config, status, file grep and updates to the remote across history', async ({ page, openScreen }) => {
  await page.route('./machines.json', route => route.fulfill({ json: { self: null, machines: ['build'] } }))
  await page.route('./m/build/api/workspaces', route => route.fulfill({ json: { workspaces: [] } }))
  const session = { id: 's_smoke', workspaceId: 'w_smoke', name: 'Smoke chat', provider: 'codex', mode: 'agent', status: 'idle' }
  await page.route('**/api/workspaces/w_smoke/sessions**', route => route.fulfill({ json: { sessions: [session] } }))
  const filter = '^build & logs$'
  const pattern = 'error|a+b'
  const writes = []
  let item = watch
  await mockWatches(page, (method, path, query, body) => {
    if (method === 'PATCH') {
      writes.push({ path, body })
      item = { ...item, ...body }
      return { json: item }
    }
    if (path === local) return { json: { items: [], next: null } }
    if (path === remote && query.get('limit') === '100') {
      if (query.get('grep') === '[') return { status: 400, json: { error: 'Invalid expression' } }
      if (query.get('grep') === filter) return { json: { items: [item], next: null } }
      if (query.get('offset') === '0') return { json: { items: [{ ...item, id: 'two', name: 'Second', running: true }], next: 1 } }
      if (query.get('offset') === '1') return { json: { items: [item], next: null } }
    }
    if (path === `${remote}/demo`) return { json: item }
    if (path === `${remote}/demo/grep` && query.get('q') === pattern && query.get('limit') === '100') {
      if (query.get('offset') === '0') return { json: { items: [{ line: 8, text: 'error one' }], next: 1 } }
      if (query.get('offset') === '1') return { json: { items: [{ line: 17, text: 'error two' }], next: null } }
    }
  })
  await page.setViewportSize({ width: 375, height: 760 })
  await openScreen('file-watcher', { session: session.id })
  await expect(page.getByText('No watches on this machine')).toBeVisible()
  const machine = page.getByRole('combobox', { name: 'Machine' })
  await machine.selectOption('build')
  await expect(page.getByText('Running', { exact: true })).toBeVisible()
  await expect(page.getByText('Exit 3', { exact: true })).toHaveCount(1)
  expect(await page.locator('.file-watcher').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  const search = page.getByRole('textbox', { name: 'Grep config' })
  await search.fill('[')
  await button(page, 'Grep config').click()
  await expect(page.getByRole('alert')).toContainText('Invalid expression')
  await search.fill(filter)
  await button(page, 'Grep config').click()
  await expect(page.getByText('Process failed')).toBeVisible()
  await button(page, 'Grep file').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Remote · build')).toBeVisible()
  await dialog.getByRole('textbox', { name: 'Search file' }).fill(pattern)
  await button(dialog, 'Search file').click()
  await expect(dialog.getByText('error one')).toBeVisible()
  await button(dialog, 'Next matches').click()
  await expect(dialog.getByText('error two')).toBeVisible()
  await page.reload()
  await expect(dialog.getByText('error two')).toBeVisible()
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject({
    workspace: session.workspaceId, session: session.id, watchMachine: 'build', watchAction: 'grep', watchId: 'demo', watchQuery: pattern,
  })
  await page.goBack()
  await expect(dialog.getByText('error one')).toBeVisible()
  await page.goBack()
  await expect(dialog.getByRole('textbox')).toHaveValue('')
  await page.goBack()
  await expect(dialog).toHaveCount(0)
  await expect(search).toHaveValue(filter)
  await button(page, 'Disable').click()
  await expect(button(page, 'Enable')).toBeVisible()
  expect(writes).toEqual([{ path: `${remote}/demo`, body: { enabled: false } }])
  await page.goBack()
  await page.goBack()
  await page.goBack()
  await expect(machine).toHaveValue('~local')
  await expect(page).toHaveURL(/session=s_smoke/)
  await expect(page.getByText('No watches on this machine')).toBeVisible()
})

test('unavailable machine links never fall back to local', async ({ page, openScreen }) => {
  const calls = []
  await mockWatches(page, (method, path) => {
    calls.push(path)
    return { json: { items: [], next: null } }
  })
  await openScreen('file-watcher', { watchMachine: 'gone', watchAction: 'new' })
  await expect(page.getByRole('alert')).toContainText('unavailable')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(calls).toEqual([])
})
