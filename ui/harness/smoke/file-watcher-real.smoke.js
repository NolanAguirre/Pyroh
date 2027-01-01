import { fork, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { test, expect } from './fixture.js'

const HARNESS_WATCHER_E2E = process.env.HARNESS_WATCHER_E2E
const CHROMIUM_PATH = process.env.CHROMIUM_PATH
const HOME = process.env.HOME
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const contents = path => readFile(path, 'utf8')

test.skip(HARNESS_WATCHER_E2E !== '1', 'Opt in with HARNESS_WATCHER_E2E=1 on Linux with Go and cp')
test.setTimeout(90000)

test.use({
  actionTimeout: 12000,
  navigationTimeout: 25000,
  launchOptions: { executablePath: CHROMIUM_PATH },
  baseURL: async ({}, use) => {
    const { createServer } = await import('vite')
    const { default: config } = await import('../vite.config.js')
    const cacheDir = await mkdtemp(join(tmpdir(), 'watch-vite-'))
    let vite
    try {
      vite = await createServer({
        ...config, configFile: false, cacheDir, root: fileURLToPath(new URL('../', import.meta.url)),
        server: { ...config.server, proxy: undefined, host: '127.0.0.1', port: 0, hmr: false },
      })
      await vite.listen()
      // A cold cache can invalidate dependency URLs mid-load with HMR disabled.
      await vite.warmupRequest('/src/main.jsx')
      await vite.waitForRequestsIdle()
      await use(`http://127.0.0.1:${vite.httpServer.address().port}/harness/`)
    } finally {
      await vite?.close()
      await rm(cacheDir, { recursive: true, force: true })
    }
  },
})

// Preserve browser headers and JSON through the actual Harness router. Only strip
// the gateway prefix, and never send watcher traffic over TCP.
const relay = async (route, socketPath, prefix) => {
  const req = route.request()
  const url = new URL(req.url())
  const headers = await req.allHeaders()
  const client = http.request({
    socketPath, agent: false, method: req.method(), path: url.pathname.slice(prefix.length) + url.search,
    headers: { ...headers, host: url.host },
  })
  const response = once(client, 'response')
  client.end(req.postDataBuffer())
  const [res] = await response
  let body = ''
  res.setEncoding('utf8')
  for await (const chunk of res) body += chunk
  if (res.statusCode >= 400) console.error(req.method(), url.pathname, res.statusCode, body)
  await route.fulfill({ status: res.statusCode, contentType: 'application/json', body })
}

const host = async (page, dir, prefix, children) => {
  await mkdir(dir)
  const socket = join(dir, 'go.sock')
  const bridge = join(dir, 'harness.sock')
  const env = {
    ...process.env, HOME: dir, GOTMPDIR: dir, FILE_WATCHER_SOCKET: socket,
    FILE_WATCHER_DATA_DIR: join(dir, 'watcher'), HARNESS_DISTRIBUTED: '0',
    HARNESS_WRITE_DIR: join(dir, 'state'), HARNESS_DB_PATH: join(dir, 'test.sqlite'),
  }
  const watcher = spawn('go', ['run', '-mod=readonly', '.'], {
    cwd: new URL('../../../services/file-watcher/', import.meta.url), detached: true,
    env: { ...env, HOME, GOPROXY: 'off', GOTOOLCHAIN: 'local' }, stdio: 'inherit',
  })
  children.push(watcher)
  const api = fork(new URL('./file-watcher-host.js', import.meta.url), [], { cwd: dir, env, detached: true })
  children.push(api)
  await expect.poll(() => existsSync(socket) && existsSync(bridge), { timeout: 30000 }).toBe(true)
  await page.route(`${prefix}/api/file-watcher/**`, route => relay(route, bridge, prefix))
}

const exerciseWatch = async (page, root, { target, other, label, prefix }) => {
  const machine = page.getByRole('combobox', { name: 'Machine' })
  const empty = page.getByText('No watches on this machine')
  await machine.selectOption(target)
  await expect(empty).toBeVisible()
  const source = join(root, 'input log')
  const first = join(root, 'first copy')
  const second = join(root, 'edited copy')
  await writeFile(source, 'initial\n')
  await button(page, 'New watch').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText(label)).toBeVisible()
  await dialog.getByLabel('File path').fill(source)
  await dialog.getByLabel('Program').fill('/usr/bin/cp')
  await dialog.getByLabel('Debounce (ms)').fill('800')
  for (const [index, value] of ['--backup=numbered', '{file}', first].entries()) {
    await button(dialog, 'Add argument').click()
    await dialog.getByLabel(`Argument ${index + 1}`, { exact: true }).fill(value)
  }
  const created = page.waitForResponse(response => response.request().method() === 'POST' &&
    new URL(response.url()).pathname === prefix + '/api/file-watcher/watches')
  await button(dialog, 'Create watch').click()
  expect((await created).status()).toBe(201)
  await expect(page.getByText('Never run')).toBeVisible()
  await machine.selectOption(other)
  await expect(empty).toBeVisible()
  await machine.selectOption(target)
  await expect(page.getByText('800 ms', { exact: true })).toBeVisible()

  await writeFile(source, 'intermediate\n')
  await delay(350)
  const final = 'final version\n'
  await writeFile(source, final)
  await expect.poll(() => contents(first).catch(() => null)).toBe(final)
  expect((await stat(first)).mtimeMs - (await stat(source)).mtimeMs).toBeGreaterThanOrEqual(750)
  await button(page, 'Refresh').click()
  await expect(page.getByText('Exit 0', { exact: true })).toBeVisible()
  await button(page, 'Edit').click()
  await dialog.getByLabel('Name (optional)').fill('Edited & copied')
  await dialog.getByLabel('Argument 3', { exact: true }).fill(second)
  await dialog.getByLabel('Debounce (ms)').fill('200')
  await button(dialog, 'Save changes').click()
  await expect(page.getByRole('heading', { name: 'Edited & copied' })).toBeVisible()
  const log = 'ignore\nerror + detail\n'
  await writeFile(source, log)
  await expect.poll(() => contents(second).catch(() => null)).toBe(log)
  expect(await contents(first)).toBe(final)
  // A second cp would leave a numbered backup even if the contents were identical.
  expect(existsSync(first + '.~1~')).toBe(false)

  const filter = page.getByRole('textbox', { name: 'Grep config' })
  await filter.fill('^missing$')
  await button(page, 'Grep config').click()
  await expect(page.getByText('No matching watches')).toBeVisible()
  await filter.fill('^Edited & copied$')
  await button(page, 'Grep config').click()
  await button(page, 'Grep file').click()
  await dialog.getByRole('textbox', { name: 'Search file' }).fill('^error \\+ detail$')
  await button(dialog, 'Search file').click()
  await expect(dialog.getByText('error + detail', { exact: true })).toBeVisible()
  await expect(dialog.getByText('ignore', { exact: true })).toHaveCount(0)
  await page.reload()
  await expect(dialog.getByText('error + detail', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await button(page, 'Clear').click()
  await button(page, 'Delete').click()
  await button(dialog, 'Delete watch').click()
  await expect(empty).toBeVisible()
  await writeFile(source, 'after delete\n')
  await delay(500)
  expect(await contents(second)).toBe(log)
}

test('More runs debounced copies through Harness on both machines', async ({ page, openScreen }) => {
  const root = await mkdtemp(join(tmpdir(), 'watch-ui-'))
  const children = []
  const errors = []
  page.on('console', message => {
    if (message.type() !== 'error') return
    const text = message.text()
    if (text.includes('unique "key"') && text.includes('TabList') && text.includes('MoreMenu')) {
      console.warn(text)
    } else errors.push(text)
  })
  page.on('response', response => {
    if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`)
  })
  try {
    await host(page, join(root, 'local'), '/harness', children)
    await host(page, join(root, 'build'), '/harness/m/build', children)
    await page.route('./machines.json', route => route.fulfill({ json: { self: null, machines: ['build'] } }))
    await page.route('**/api/workspaces', route => route.fulfill({ json: { workspaces: [] } }))
    await page.route('./m/build/api/sessions**', route => route.fulfill({ json: { sessions: [] } }))
    await page.route('./api/voice/config', route => route.fulfill({ json: { available: false } }))
    await openScreen()
    await button(page, 'More').click()
    await button(page, 'File Watcher').click()
    await expect(page.getByText('No watches on this machine')).toBeVisible()
    await test.step('Remote', () => exerciseWatch(page, join(root, 'build'), {
      target: 'build', other: '~local', label: 'Remote · build', prefix: '/harness/m/build',
    }))
    await test.step('Local', () => exerciseWatch(page, join(root, 'local'), {
      target: '~local', other: 'build', label: 'Local machine', prefix: '/harness',
    }))
    expect(errors).toEqual([])
  } finally {
    if (errors.length) console.error(errors)
    await Promise.all(children.map(async child => {
      if (!child.pid || child.exitCode !== null || child.signalCode) return
      const stopped = once(child, 'exit')
      process.kill(-child.pid, 'SIGTERM')
      await stopped
    }))
    await rm(root, { recursive: true, force: true })
  }
})
