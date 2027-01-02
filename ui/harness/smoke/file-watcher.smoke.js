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
    const response = handle(request.method(), pathname, searchParams, request.postDataJSON(), request.headers()['if-match'])
    return route.fulfill(response || { status: 400, json: { error: `Unexpected request to ${pathname}` } })
  })
}

test('More opens File Watcher and manages a local watch with literal arguments', async ({ page, openScreen }) => {
  const keyWarnings = []
  page.on('console', message => {
    if (/unique "key" prop/.test(message.text())) keyWarnings.push(message.text())
  })
  await page.route('./api/workspaces', route => route.fulfill({ json: { workspaces: [] } }))
  let item
  const writes = []
  await mockWatches(page, (method, path, query, body, ifMatch) => {
    if (path !== local && path !== `${local}/one`) return
    if (method === 'GET') {
      if (path !== local) return { json: item }
      return { json: { items: item ? [item] : [], next: null } }
    }
    writes.push({ method, path, body, ifMatch })
    if (method === 'DELETE') {
      item = null
      return { json: { ok: true } }
    }
    item = { id: 'one', ...item, ...body, revision: (item?.revision ?? 0) + 1 }
    if (method === 'POST' || 'cwd' in body) item.cwdDefault = !body.cwd
    if (item.cwdDefault) item.cwd = item.path.slice(0, item.path.lastIndexOf('/')) || '/'
    return { json: item }
  })
  await openScreen()
  await button(page, 'More').click()
  await button(page, 'File Watcher').click()
  expect(keyWarnings).toEqual([])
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
  const directory = dialog.getByLabel('Working directory')
  await expect(directory).toHaveValue('')
  await expect(directory).toHaveAttribute('placeholder', '/tmp')
  await dialog.getByLabel('File path').fill('/logs/report file')
  await expect(directory).toHaveAttribute('placeholder', '/logs')
  await dialog.getByLabel('Name (optional)').fill('Report')
  await dialog.getByLabel('Debounce (ms)').fill('0')
  await button(dialog, 'Remove argument 4').click()
  await button(dialog, 'Save changes').click()
  await expect(page.getByRole('heading', { name: 'Report' })).toBeVisible()
  expect(writes.at(-1)).toMatchObject({ method: 'PATCH', path: `${local}/one`, body: { path: '/logs/report file', cwd: '', debounceMs: 0, args: args.filter((_, index) => index !== 3) } })
  await expect(page.getByText('/logs', { exact: true })).toBeVisible()
  await button(page, 'Delete').click()
  await button(dialog, 'Cancel').click()
  expect(writes).toHaveLength(4)
  await button(page, 'Delete').click()
  await button(dialog, 'Delete watch').click()
  await expect(page.getByText('No watches on this machine')).toBeVisible()
  expect(writes.at(-1)).toMatchObject({ method: 'DELETE', path: `${local}/one` })
  expect(writes.map(write => write.ifMatch)).toEqual([undefined, '"1"', '"2"', '"3"', '"4"'])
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
  const searches = []
  let item = { ...watch, revision: 12 }
  await mockWatches(page, (method, path, query, body, ifMatch) => {
    if (method === 'PATCH') {
      writes.push({ path, body, ifMatch })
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
      searches.push(ifMatch)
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
  expect(searches.length).toBeGreaterThanOrEqual(4)
  expect(new Set(searches)).toEqual(new Set(['"12"']))
  await button(page, 'Disable').click()
  await expect(button(page, 'Enable')).toBeVisible()
  expect(writes).toEqual([{ path: `${remote}/demo`, body: { enabled: false }, ifMatch: '"12"' }])
  await page.goBack()
  await page.goBack()
  await page.goBack()
  await expect(machine).toHaveValue('~local')
  await expect(page).toHaveURL(/session=s_smoke/)
  await expect(page.getByText('No watches on this machine')).toBeVisible()
})

test('stale actions reload the watch and require a new decision before retrying', async ({ page, openScreen }) => {
  let item = { ...watch, path: '/tmp/demo', cwd: '/fixed', cwdDefault: false, revision: 1 }
  const actions = []
  const changeElsewhere = () => {
    const revision = item.revision + 1
    item = { ...item, path: `/logs/demo-${revision}`, revision }
  }
  await mockWatches(page, (method, path, query, body, ifMatch) => {
    if (path === local) return { json: { items: [item], next: null } }
    if (path === `${local}/demo` && method === 'GET') return { json: item }
    actions.push([method, ifMatch])
    if (ifMatch !== `"${item.revision}"`) return { status: 412, json: { error: 'Stale revision' } }
    if (path === `${local}/demo/grep`) return { json: { items: [], next: null } }
    return { status: 400, json: { error: 'Unexpected write' } }
  })
  await openScreen('file-watcher')
  const dialog = page.getByRole('dialog')
  await button(page, 'Edit').click()
  await dialog.getByLabel('File path').fill('/other/draft')
  await expect(dialog.getByLabel('Working directory')).toHaveValue('/fixed')
  changeElsewhere()
  await button(dialog, 'Save changes').click()
  await expect(dialog.getByRole('alert')).toContainText('not saved')
  await expect(dialog.getByLabel('File path')).toHaveValue('/logs/demo-2')
  await button(dialog, 'Cancel').click()
  await expect(page.getByText('/logs/demo-2')).toBeVisible()
  changeElsewhere()
  await button(page, 'Disable').click()
  await expect(page.getByRole('alert')).toContainText('changed')
  await expect(page.getByText('/logs/demo-3')).toBeVisible()
  await button(page, 'Delete').click()
  await expect(dialog.getByText('/logs/demo-3')).toBeVisible()
  changeElsewhere()
  await button(dialog, 'Delete watch').click()
  await expect(dialog.getByRole('alert')).toContainText('changed')
  await expect(dialog.getByText('/logs/demo-4')).toBeVisible()
  await button(dialog, 'Cancel').click()
  await button(page, 'Grep file').click()
  await dialog.getByRole('textbox', { name: 'Search file' }).fill('hello')
  await button(dialog, 'Search file').click()
  await expect(dialog.getByText('No matching lines.')).toBeVisible()
  const beforeChange = actions.length
  changeElsewhere()
  await button(dialog, 'Search again').click()
  await expect(dialog.getByRole('alert')).toContainText('changed')
  await expect(dialog.getByText('/logs/demo-5')).toBeVisible()
  expect(actions.slice(0, 3)).toEqual([['PATCH', '"1"'], ['PATCH', '"2"'], ['DELETE', '"3"']])
  expect(actions.slice(beforeChange)).toEqual([['GET', '"4"']])
  await button(dialog, 'Search file').click()
  await expect(dialog.getByText('No matching lines.')).toBeVisible()
  expect(actions.at(-1)).toEqual(['GET', '"5"'])
})

test('a watch without a revision can still be toggled without If-Match', async ({ page, openScreen }) => {
  let item = watch
  const headers = []
  await mockWatches(page, (method, path, query, body, ifMatch) => {
    if (path === local) return { json: { items: [item], next: null } }
    if (method === 'PATCH') {
      headers.push(ifMatch)
      item = { ...item, ...body }
      return { json: item }
    }
  })
  await openScreen('file-watcher')
  await button(page, 'Disable').click()
  await expect(button(page, 'Enable')).toBeVisible()
  expect(headers).toEqual([undefined])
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
