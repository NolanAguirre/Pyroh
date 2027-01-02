const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync, spawn } = require('node:child_process')
const { once } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const express = require('express')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-watch-'))
after(() => fs.rmSync(dir, { recursive: true, force: true }))

const startWatcher = async (t, dir, socket) => {
  // Run the binary directly so teardown signals the watcher itself.
  const binary = path.join(dir, 'file-watcher')
  execFileSync('go', ['build', '-mod=readonly', '-buildvcs=false', '-o', binary, '.'], {
    cwd: path.resolve(__dirname, '../../file-watcher'),
    env: { ...process.env, GOPROXY: 'off', GOTOOLCHAIN: 'local', GOWORK: 'off' },
    timeout: 120000,
  })
  const child = spawn(binary, [], {
    cwd: dir,
    env: { FILE_WATCHER_DATA_DIR: path.join(dir, 'watcher'), FILE_WATCHER_SOCKET: socket },
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  await once(child, 'spawn')
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return
    const closed = once(child, 'close')
    child.kill('SIGTERM')
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
    try {
      const [code, signal] = await closed
      assert.equal(code, 0, 'Watcher shutdown failed: ' + (signal || code))
    } finally {
      clearTimeout(timer)
    }
  })
  const deadline = Date.now() + 5000
  while (!fs.existsSync(socket)) {
    assert.equal(child.exitCode ?? child.signalCode, null, 'Watcher exited before binding its socket')
    assert.ok(Date.now() < deadline, 'Watcher socket did not appear')
    await delay(20)
  }
}

const startApi = async t => {
  const api = express()
  api.use(express.json())
  api.use('/api', require('../src/server/routes'))
  api.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }))
  const server = api.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = 'http://127.0.0.1:' + server.address().port + '/api/file-watcher'
  return async (suffix, method = 'GET', body, status = 200, ifMatch) => {
    const response = await fetch(base + suffix, {
      method, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { 'X-Harness-File-Watcher': '1', 'Content-Type': 'application/json',
        ...(ifMatch !== undefined && { 'If-Match': ifMatch }) },
    })
    const data = await response.json()
    assert.equal(response.status, status, method + ' ' + suffix + ' ' + JSON.stringify(data))
    return data
  }
}

const authenticate = async cwd => {
  const paths = require('../src/store/paths')
  const { writeJson } = require('../src/store/jsonFile')
  const delegation = require('../src/harness/delegation')
  const { createBackend } = require('../../harness-mcp/lib/backend')
  const { createMcp } = require('../../harness-mcp/lib/mcp')
  const workspaceId = 'w_integration'
  const session = { id: 's_test', workspaceId, provider: 'codex', depth: 0, status: 'running', mode: 'agent' }
  const run = { id: 'r_test', sessionId: session.id, status: 'running', mode: 'agent' }
  writeJson(paths.workspaceFile(workspaceId), { id: workspaceId, name: 'test', cwd })
  writeJson(paths.sessionFile(session.id, undefined, workspaceId), session)
  writeJson(paths.runFile(session.id, run.id), run)
  writeJson(paths.daemonPid(session.id), { pid: process.pid, runId: run.id })
  const token = delegation.open(session, run.id, run.mode).url.split('/').at(-1)
  const backend = createBackend()
  const context = await backend.request(token, 'agent', 'authenticate')
  const mcp = createMcp(backend)
  return async (action, args = {}) => {
    const params = { name: 'file_watcher_' + action, arguments: args }
    const message = { id: 1, jsonrpc: '2.0', method: 'tools/call', params }
    const { result } = await mcp.handleMessage(message, token, 'agent', context)
    if (result.isError) throw new Error(result.content[0].text)
    return result.structuredContent
  }
}

test('file watcher MCP and browser routes share a real file-triggered command', {
  skip: process.platform !== 'linux' && 'The watcher requires Linux inotify',
}, async t => {
  const cwd = path.join(dir, 'workspace')
  const socket = path.join(dir, 'api.sock')
  const source = path.join(cwd, 'source file')
  const destination = path.join(cwd, 'copied file')
  const outside = path.join(dir, 'outside')
  Object.assign(process.env, {
    FILE_WATCHER_SOCKET: socket,
    FILE_WATCHER_DATA_DIR: path.join(dir, 'watcher'),
    HARNESS_WRITE_DIR: path.join(dir, 'state'),
    HARNESS_DB_PATH: path.join(dir, 'test.sqlite'),
    HARNESS_DISTRIBUTED: '0',
    HARNESS_MCP_URL: 'http://127.0.0.1:0',
  })
  fs.mkdirSync(cwd)
  fs.writeFileSync(source, 'before\n')
  fs.writeFileSync(outside, 'private\n')
  fs.symlinkSync(dir, path.join(cwd, 'escape'))
  await startWatcher(t, dir, socket)
  const ui = await startApi(t)
  const call = await authenticate(cwd)
  assert.deepEqual(await ui('/health'), { ok: true })
  const info = fs.statSync(socket)
  assert.ok(info.isSocket())
  assert.equal(info.mode & 0o777, 0o600)
  const rule = { path: source, program: '/bin/cp', args: ['{file}', destination], debounceMs: 25 }
  const created = await call('create', rule)
  const { id } = created
  const route = '/watches/' + id
  assert.equal(created.enabled, true)
  assert.equal(created.revision, 1)
  assert.equal(created.cwdDefault, true)
  assert.equal(created.lastExitCode, null)
  assert.deepEqual(await ui('/watches'), { items: [created], next: null })
  assert.equal(fs.existsSync(destination), false)

  const content = 'changed\ncopy+one\nignored\ncopy+two\n'
  fs.writeFileSync(source, content)
  const deadline = Date.now() + 5000
  let status = await ui(route)
  while (!status.lastRunAt || status.running) {
    assert.ok(Date.now() < deadline, 'Copy did not finish: ' + JSON.stringify(status))
    await delay(25)
    status = await ui(route)
  }
  assert.equal(status.lastExitCode, 0, status.lastError)
  assert.equal(status.revision, 1)
  assert.equal(fs.readFileSync(destination, 'utf8'), content)
  assert.deepEqual(await call('get', { id }), status)

  const q = '^copy\\+'
  const first = { line: 2, text: 'copy+one' }
  const second = { line: 4, text: 'copy+two' }
  const page = await call('grep', { id, q, limit: 1 })
  assert.deepEqual(page, { items: [first], next: 1 })
  assert.deepEqual(await call('grep', { id, q, offset: page.next }), { items: [second], next: null })
  assert.deepEqual(await ui(route + '/grep?q=' + encodeURIComponent(q)), { items: [first, second], next: null })

  const edited = await call('update', { id, enabled: false, name: 'paused' })
  assert.deepEqual(await ui(route), { ...status, enabled: false, name: 'paused', revision: 2 })
  for (const [tag, code] of [['"1"', 412], ['2', 400]]) {
    await ui(route, 'PATCH', { name: 'stale' }, code, tag)
    await ui(route + '/grep?q=copy', 'GET', undefined, code, tag)
    await ui(route, 'DELETE', undefined, code, tag)
  }
  assert.deepEqual(await ui(route), edited)
  const renamed = await ui(route, 'PATCH', { name: 'renamed' }, 200, '"2"')
  assert.deepEqual(await call('get', { id }), { ...edited, name: 'renamed', revision: 3 })

  const foreign = await ui('/watches', 'POST', { ...rule, path: outside, enabled: false }, 201)
  assert.deepEqual(await call('list'), { items: [renamed], next: null })
  await assert.rejects(call('create', { ...rule, path: path.join(cwd, 'escape', 'outside') }), /workspace/)
  await assert.rejects(call('update', { id, cwd: dir }), /workspace/)
  await assert.rejects(call('get', { id: foreign.id }), /workspace/)
  await assert.rejects(call('grep', { id: foreign.id, q: 'private' }), /workspace/)
  await assert.rejects(call('update', { id: foreign.id, name: 'blocked' }), /workspace/)
  await assert.rejects(call('delete', { id: foreign.id }), /workspace/)
  assert.deepEqual(await ui('/watches/' + foreign.id), foreign)
  assert.deepEqual(await ui('/watches/' + foreign.id, 'DELETE'), { ok: true })
  assert.deepEqual(await call('delete', { id }), { ok: true })
  await ui(route, 'GET', undefined, 404)
  assert.deepEqual(await ui('/watches'), { items: [], next: null })
  assert.equal(fs.readFileSync(source, 'utf8'), content)
})
