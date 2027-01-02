const { test, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { once } = require('node:events')
const express = require('express')

const dir = fs.mkdtempSync(path.join(__dirname, '.watcher-'))
const cwd = path.join(dir, 'workspace')
const socket = path.join(dir, 'api.sock')
Object.assign(process.env, {
  FILE_WATCHER_SOCKET: socket,
  HARNESS_WRITE_DIR: path.join(dir, 'state'),
  HARNESS_DB_PATH: path.join(dir, 'test.sqlite'),
  HARNESS_DISTRIBUTED: '0',
  HARNESS_MCP_URL: 'http://localhost:6020',
})

const paths = require('../src/store/paths')
const { writeJson } = require('../src/store/jsonFile')
const delegation = require('../src/harness/delegation')
const { validateOperation } = require('../src/harness/operationValidation')
const { createBackend } = require('../../harness-mcp/lib/backend')
const { createMcp } = require('../../harness-mcp/lib/mcp')
const { availableTools } = require('../../harness-mcp/lib/tools')
const backend = createBackend()
const mcp = createMcp(backend)
const calls = []
const watch = { id: 'watch_1', revision: 1, path: path.join(cwd, 'sample'), cwd, cwdDefault: false,
  program: 'example', args: ['{file}'], enabled: false }
const outside = { ...watch, id: 'outside', path: path.join(dir, 'private') }
const matches = { items: [{ line: 2, text: 'log+error' }], next: 4 }
let onRead
const stub = http.createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  const body = raw && JSON.parse(raw)
  const url = new URL(req.url, 'http://localhost')
  calls.push({ method: req.method, url, body, headers: req.headers })
  const send = (value, status = 200) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(value))
  }
  if (url.pathname === '/health') return send({ ok: true })
  if (url.pathname === '/watches/missing') return send({ error: 'Missing watch' }, 404)
  if (url.pathname === '/watches/outside') return send(outside)
  if (url.pathname === '/watches/broken') return res.end('bad response')
  if (url.pathname === '/watches/redirect') {
    res.writeHead(302, { Location: 'http://example.invalid/' })
    return res.end('{}')
  }
  if (req.method === 'POST') return send({ ...watch, ...body }, 201)
  if (req.method === 'PATCH') return send({ ...watch, ...body })
  if (req.method === 'DELETE') return send({ ok: true })
  if (url.pathname === '/watches') return send({ items: [watch, outside], next: 2 })
  if (url.pathname === '/watches/watch_1/grep') return send(matches)
  if (url.pathname === '/watches/watch_1') {
    return send(onRead?.() || watch)
  }
  send({ error: 'Unknown route' }, 404)
})

const api = express()
api.use(express.json())
api.use('/api', require('../src/server/routes'))
api.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }))
let server
let base
const marker = { 'X-Harness-File-Watcher': '1' }
const ui = (suffix, method = 'GET', body, headers = marker) => new Promise((resolve, reject) => {
  const payload = JSON.stringify(body)
  const request = http.request(base + suffix, {
    method, headers: { ...headers, 'Content-Type': 'application/json',
      ...(payload && { 'Content-Length': Buffer.byteLength(payload) }) },
  }, response => {
    let data = ''
    response.setEncoding('utf8')
    response.on('data', chunk => { data += chunk })
    response.on('error', reject)
    response.on('end', () => {
      try { resolve({ status: response.statusCode, body: JSON.parse(data) }) }
      catch { reject(new Error(data)) }
    })
  })
  request.on('error', reject)
  request.end(payload)
})

const workspaceId = 'w_sample'
const authenticate = async (mode = 'agent', extra = {}) => {
  const session = { id: 's_test', provider: 'codex', depth: 0, workspaceId, status: 'running', mode, ...extra }
  const run = { id: 'r_test', sessionId: session.id, status: 'running', mode }
  const save = patch => writeJson(paths.sessionFile(session.id, undefined, workspaceId), { ...session, ...patch })
  save({})
  writeJson(paths.runFile(session.id, run.id), run)
  writeJson(paths.daemonPid(session.id), { pid: process.pid, runId: run.id })
  const token = delegation.open(session, run.id, mode).url.split('/').at(-1)
  const context = await backend.request(token, 'agent', 'authenticate')
  const tools = availableTools('agent', context).filter(tool => tool.name.startsWith('file_watcher_'))
  const call = async (action, args = {}) => {
    const message = { id: 1, jsonrpc: '2.0', method: 'tools/call', params: { name: 'file_watcher_' + action, arguments: args } }
    const { result } = await mcp.handleMessage(message, token, 'agent', context)
    if (result.isError) throw new Error(result.content[0].text)
    assert.deepEqual(result.structuredContent, JSON.parse(result.content[0].text))
    return result.structuredContent
  }
  return { tools, call, save, token }
}

before(async () => {
  fs.mkdirSync(cwd)
  fs.symlinkSync(dir, path.join(cwd, 'escape'))
  writeJson(paths.workspaceFile(workspaceId), { id: workspaceId, name: 'test', cwd })
  stub.listen(socket)
  await once(stub, 'listening')
  server = api.listen(0, '127.0.0.1')
  await once(server, 'listening')
  base = 'http://127.0.0.1:' + server.address().port + '/api/file-watcher'
})
beforeEach(() => {
  calls.length = 0
  onRead = null
})
after(async () => {
  await Promise.all([server, stub].filter(Boolean).map(item => new Promise(resolve => item.close(resolve))))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('UI routes relay only the allowed socket methods, paths, query and JSON', async () => {
  assert.deepEqual((await ui('/health')).body, { ok: true })
  const headers = { ...marker, Origin: 'https://localhost:6060', Host: 'localhost', 'X-Forwarded-Proto': 'https',
    'X-Forwarded-For': '::1, 127.0.0.1', 'X-Real-IP': '127.0.0.1',
    'Sec-Fetch-Site': 'same-origin', Cookie: 'private=1' }
  const body = { path: watch.path, program: '/bin/example', args: ['{file}', 'a b'], debounceMs: 0, enabled: false }
  const created = await ui('/watches', 'POST', body, headers)
  assert.equal(created.status, 201)
  assert.equal(created.body.id, watch.id)
  assert.deepEqual(calls.at(-1).body, body)
  assert.equal(calls.at(-1).headers.cookie, undefined)
  assert.equal(calls.at(-1).headers.host, 'localhost')
  assert.equal((await ui('/watches?grep=foo%26bar&offset=2&limit=20')).body.next, 2)
  assert.deepEqual(Object.fromEntries(calls.at(-1).url.searchParams), { grep: 'foo&bar', offset: '2', limit: '20' })
  assert.deepEqual((await ui('/watches/watch_1')).body, watch)
  assert.equal((await ui('/watches/watch_1', 'PATCH', { enabled: true })).body.enabled, true)
  assert.deepEqual(calls.at(-1).body, { enabled: true })
  assert.deepEqual((await ui('/watches/watch_1/grep?q=log%5C%2Berror')).body, matches)
  assert.equal(calls.at(-1).url.searchParams.get('q'), 'log\\+error')
  assert.deepEqual((await ui('/watches/watch_1', 'DELETE')).body, { ok: true })
  assert.deepEqual(calls.map(entry => entry.method + ' ' + entry.url.pathname), [
    'GET /health', 'POST /watches', 'GET /watches', 'GET /watches/watch_1',
    'PATCH /watches/watch_1', 'GET /watches/watch_1/grep', 'DELETE /watches/watch_1',
  ])
})

test('UI rejects a network socket even with a forged local proxy chain and same-origin headers', () => {
  const { protect } = require('../src/server/fileWatcher')
  const headers = { ...marker, Host: 'localhost', Origin: 'http://localhost:6060', 'Sec-Fetch-Site': 'same-origin',
    'X-Real-IP': '127.0.0.1', 'X-Forwarded-For': '::1, 127.0.0.1', 'X-Forwarded-Proto': 'http' }
  const req = { method: 'POST', ip: '127.0.0.1', get: key => headers[key], socket: {} }
  for (const remoteAddress of ['192.0.2.8', '::ffff:192.0.2.8', '2001:db8::1', undefined]) {
    req.socket.remoteAddress = remoteAddress
    assert.throws(() => protect(req, { set: () => {} }, assert.fail), { status: 403 })
  }
})

test('UI accepts a private Unix listener for the machine smoke fixture', async t => {
  const socketPath = path.join(dir, 'harness.sock')
  const bridge = api.listen(socketPath)
  await once(bridge, 'listening')
  t.after(() => new Promise(resolve => bridge.close(resolve)))
  const request = http.get({ socketPath, path: '/api/file-watcher/health', agent: false,
    headers: { ...marker, Host: '127.0.0.1:6001', Origin: 'http://127.0.0.1:6001', 'Sec-Fetch-Site': 'same-origin' } })
  const [response] = await once(request, 'response')
  response.resume()
  assert.equal(response.statusCode, 200)
})

test('UI rejects network hops, ambiguous forwarding and DNS rebinding before socket dispatch', async () => {
  const proxy = { ...marker, Host: 'localhost', Origin: 'http://localhost:6060', 'Sec-Fetch-Site': 'same-origin',
    'X-Real-IP': '127.0.0.1', 'X-Forwarded-For': '127.0.0.1', 'X-Forwarded-Proto': 'http' }
  assert.equal((await ui('/health', 'GET', undefined, proxy)).status, 200)
  const vite = { ...proxy, Host: '127.0.0.1', 'X-Forwarded-Host': 'localhost:6001',
    Origin: 'http://localhost:6001', 'X-Forwarded-For': '::1, 127.0.0.1' }
  assert.equal((await ui('/health', 'GET', undefined, vite)).status, 200)
  calls.length = 0
  for (const partial of [{ 'X-Real-IP': '127.0.0.1' }, { 'X-Forwarded-Proto': 'https' }]) {
    assert.equal((await ui('/health', 'GET', undefined, { ...marker, ...partial })).status, 403)
  }
  for (const patch of [
    { 'X-Real-IP': '192.0.2.8' },
    { 'X-Forwarded-For': '127.0.0.1, 192.0.2.8' },
    { 'X-Forwarded-For': '127.0.0.1, 192.0.2.8, 127.0.0.1' },
    { 'X-Forwarded-For': '::ffff:192.0.2.8, ::1' },
    { 'X-Forwarded-For': 'unknown, 127.0.0.1' },
    { 'X-Forwarded-For': ', 127.0.0.1' },
    { Forwarded: 'for=192.0.2.8' },
    { Host: 'untrusted.example', Origin: 'http://untrusted.example' },
    { 'X-Forwarded-Host': 'untrusted.example', Origin: 'http://untrusted.example' },
  ]) {
    const headers = { ...proxy, ...patch }
    assert.equal((await ui('/health', 'GET', undefined, headers)).status, 403)
    assert.equal((await ui('/watches', 'POST', { path: watch.path, program: 'example' }, headers)).status, 403)
  }
  assert.equal(calls.length, 0)
})

test('UI passes only If-Match on conditional operations, including malformed values for Go to reject', async () => {
  for (const value of ['"1"', '"99"', 'bad', '']) {
    const headers = { ...marker, 'If-Match': value, 'X-Other': 'private', Cookie: 'private=1' }
    await ui('/watches/watch_1', 'PATCH', { enabled: false }, headers)
    await ui('/watches/watch_1/grep?q=error', 'GET', undefined, headers)
    await ui('/watches/watch_1', 'DELETE', undefined, headers)
    assert.equal(calls.length, 3)
    for (const { headers } of calls.splice(0)) {
      assert.equal(headers['if-match'], value)
      assert.equal(headers['x-other'], undefined)
      assert.equal(headers.cookie, undefined)
    }
  }
  await ui('/watches/watch_1', 'GET', undefined, { ...marker, 'If-Match': '"1"' })
  assert.equal(calls.at(-1).headers['if-match'], undefined)
})

test('UI denies cross-origin, missing marker, peer credentials and malformed inputs before dispatch', async () => {
  for (const headers of [{}, { ...marker, Origin: 'null' }, { ...marker, Origin: 'https://evil.example' },
    { ...marker, 'Sec-Fetch-Site': 'same-site' }, { ...marker, 'Sec-Fetch-Site': 'cross-site' },
    { ...marker, 'X-Harness-Peer-Id': 'peer' }, { ...marker, Authorization: 'Bearer test' }]) {
    assert.equal((await ui('/watches/watch_1', 'DELETE', undefined, headers)).status, 403)
  }
  assert.equal((await ui('/watches', 'GET', undefined, {})).status, 403)
  for (const query of ['?host=bad', '?offset=-1', '?limit=1&limit=2', '?limit=0', '?target=x', '/a%2Fb', '/a/grep', '/a/grep?id=b&q=x']) {
    assert.equal((await ui('/watches' + query)).status, 400, query)
  }
  for (const body of [{}, [], { id: 'b', enabled: true }, { running: true }, { enabled: 1 }, { args: [1] }]) {
    assert.equal((await ui('/watches/a', 'PATCH', body)).status, 400)
  }
  assert.equal((await ui('/watches/a', 'DELETE', {})).status, 400)
  assert.equal((await ui('/watches?target=x', 'POST', { path: watch.path, program: 'echo' })).status, 400)
  assert.equal(calls.length, 0)
})

test('socket failures retain service errors and reject redirects and invalid JSON', async () => {
  assert.deepEqual(await ui('/watches/missing'), { status: 404, body: { error: 'Missing watch' } })
  for (const id of ['broken', 'redirect']) assert.equal((await ui('/watches/' + id)).status, 502)
})

test('agent schema rejects invalid commands, paths, pagination, empty edits and forwarding options', () => {
  const valid = { program: 'example', path: watch.path }
  for (const patch of [{ path: 'relative' }, { program: './executable' }, { program: ' ' }, { cwd: 'here' },
    { debounceMs: 3600001 }, { enabled: 'true' }, { args: ['a\0b'] }, { target: 'other' }, { socketPath: '/tmp/a' }]) {
    assert.throws(() => validateOperation('file_watcher_create', { ...valid, ...patch }), { status: 400 })
  }
  assert.throws(() => validateOperation('file_watcher_update', { id: watch.id }), { status: 400 })
  assert.throws(() => validateOperation('file_watcher_list', { limit: 501 }), { status: 400 })
  assert.throws(() => validateOperation('file_watcher_grep', { id: '../health', q: 'x' }), { status: 400 })
})

test('authenticated MCP discovery and CRUD, list and grep use the session machine', async () => {
  const { tools, call } = await authenticate()
  assert.equal(tools.length, 6)
  assert.ok(tools.every(tool => tool.description.includes('spawn') && !tool.inputSchema.additionalProperties))
  const { id } = watch
  assert.equal((await call('create', { path: watch.path, program: watch.program, enabled: false })).id, id)
  assert.deepEqual(await call('list', { grep: 'foo|bar', offset: 0 }), { items: [watch], next: 2 })
  assert.equal(calls.at(-1).url.searchParams.get('grep'), 'foo|bar')
  assert.deepEqual(await call('get', { id }), watch)
  assert.equal((await call('update', { id, name: 'renamed' })).name, 'renamed')
  assert.deepEqual(calls.at(-1).body, { name: 'renamed' })
  assert.deepEqual(await call('grep', { id, q: 'a&b', limit: 2, offset: 3 }), matches)
  const grep = calls.find(entry => entry.url.pathname === '/watches/watch_1/grep')
  assert.deepEqual(Object.fromEntries(grep.url.searchParams), { q: 'a&b', limit: '2', offset: '3' })
  assert.deepEqual(await call('delete', { id }), { ok: true })
  await assert.rejects(call('list', { target: 'example.invalid' }), /Unknown argument/)
})

test('MCP checks scope, live mode, provider restrictions and revocation even with cached discovery', async () => {
  await assert.rejects(backend.request('bad', 'agent', 'authenticate'), /credential/)
  for (const mode of ['ask', 'plan']) {
    const { tools, call } = await authenticate(mode)
    assert.deepEqual(tools.map(tool => tool.name).sort(), ['file_watcher_get', 'file_watcher_grep', 'file_watcher_list'])
    await assert.rejects(call('delete', { id: watch.id }), /unavailable/)
  }
  for (const options of [{ internalRole: 'kanban-assistant' }, { internalReadOnly: true }, { councilMember: true }]) {
    assert.equal((await authenticate('agent', options)).tools.length, 0)
  }
  const { call, save } = await authenticate()
  save({ codex: { sandbox: 'workspace-write' } })
  await assert.rejects(call('update', { id: watch.id, enabled: true }), /unavailable/)
  save({ codex: { sandbox: 'read-only' } })
  await assert.rejects(call('delete', { id: watch.id }), /unavailable/)
  save({ provider: 'claude', claude: { permissionMode: 'plan' } })
  await assert.rejects(call('create', { path: watch.path, program: 'a' }), /unavailable/)
  save({ status: 'stopped' })
  await assert.rejects(call('list'), /no longer active/)
  assert.equal(calls.length, 0)
})

test('MCP rejects paths and existing watches outside the workspace, including symlink parents', async () => {
  const { call } = await authenticate()
  for (const action of ['get', 'grep', 'delete', 'update']) {
    await assert.rejects(call(action, { id: outside.id, ...action === 'grep' && { q: 'error' },
      ...action === 'update' && { enabled: true } }), /workspace/)
  }
  await assert.rejects(call('create', { path: path.join(cwd, 'escape', 'private'), program: 'a' }), /workspace/)
  await assert.rejects(call('update', { id: watch.id, cwd: dir }), /workspace/)
  assert.ok(calls.every(entry => entry.method === 'GET' && !entry.url.pathname.endsWith('/grep')))
})

test('MCP rechecks permission after loading an existing watch and before changing it', async () => {
  const { call, save } = await authenticate()
  onRead = () => { save({ codex: { sandbox: 'read-only' } }) }
  await assert.rejects(call('delete', { id: watch.id }), /access changed|unavailable/)
  assert.deepEqual(calls.map(entry => entry.method), ['GET'])
})

test('MCP discards grep results if a concurrent edit moved the watch', async () => {
  const { call } = await authenticate()
  let reads = 0
  onRead = () => ++reads === 1 ? watch : { ...watch, path: path.join(cwd, 'other') }
  await assert.rejects(call('grep', { id: watch.id, q: 'log' }), /changed during the search/)
  assert.equal(reads, 2)
})

test('an unavailable socket fails closed without exposing the host path', async () => {
  const moved = socket + '.offline'
  fs.renameSync(socket, moved)
  try {
    assert.deepEqual(await ui('/watches'), { status: 503, body: { error: 'File watcher unavailable' } })
  } finally {
    fs.renameSync(moved, socket)
  }
})
