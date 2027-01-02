const { test, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { once } = require('node:events')

const dir = fs.mkdtempSync(path.join(__dirname, '.mcp-watcher-'))
const cwd = path.join(dir, 'workspace')
const socket = path.join(dir, 'api.sock')
Object.assign(process.env, {
  FILE_WATCHER_SOCKET: socket,
  HARNESS_WRITE_DIR: path.join(dir, 'state'),
  HARNESS_DB_PATH: path.join(dir, 'test.sqlite'),
  HARNESS_IDENTITY_ANCHOR_DIR: path.join(dir, 'anchors'),
  HARNESS_DISTRIBUTED: '0',
  HARNESS_MCP_URL: 'http://127.0.0.1:0',
})

const paths = require('../src/store/paths')
const { writeJson } = require('../src/store/jsonFile')
const delegation = require('../src/harness/delegation')
const { createBackend } = require('../../harness-mcp/lib/backend')
const { settings } = require('../src/distributed/spawn/input')
const { canonicalJson, createHello, negotiate, CAPABILITIES, REQUIRED_CAPABILITIES } = require('../src/distributed/contracts')
const backend = createBackend()
const workspaceId = 'w_test'
const session = { id: 's_test', workspaceId, provider: 'codex', status: 'running', mode: 'agent', depth: 0 }
const run = { id: 'r_test', sessionId: session.id, status: 'running', mode: 'agent' }
const target = { mode: 'agent', provider: 'codex' }
const id = 'sample'
const watch = { id, path: path.join(cwd, 'log'), cwd, cwdDefault: true, revision: 25, enabled: false }
const calls = []
let saved
let change
const stub = http.createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  const match = req.headers['if-match']
  calls.push({ method: req.method, url: req.url, match, raw })
  const reply = (body, status = 200) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  if (req.method === 'GET' && req.url === '/watches/sample') {
    reply(saved)
    change?.(req.url)
    return
  }
  if (match !== '"' + saved.revision + '"') return reply({ error: 'Watch changed' }, 412)
  if (req.method === 'DELETE') return reply({ ok: true })
  if (req.method === 'PATCH') return reply({ ...saved, ...JSON.parse(raw), revision: saved.revision + 1 })
  change?.(req.url)
  return reply({ items: [], next: null })
})

const save = extra => writeJson(paths.sessionFile(session.id, undefined, workspaceId), { ...session, ...extra })
const authenticate = extra => {
  save(extra)
  const token = delegation.open({ ...session, ...extra }, run.id, run.mode).url.split('/').at(-1)
  return (action, args) => backend.request(token, 'agent', action === 'authenticate' ? action : 'file_watcher_' + action, args)
}

before(async () => {
  fs.mkdirSync(cwd)
  writeJson(paths.workspaceFile(workspaceId), { id: workspaceId, name: 'test', cwd })
  save()
  writeJson(paths.runFile(session.id, run.id), run)
  writeJson(paths.daemonPid(session.id), { pid: process.pid, runId: run.id })
  stub.listen(socket)
  await once(stub, 'listening')
})
after(async () => {
  await new Promise(resolve => stub.close(resolve))
  fs.rmSync(dir, { recursive: true, force: true })
})
beforeEach(() => {
  calls.length = 0
  saved = watch
  change = null
})

const actions = [
  ['update', { id, enabled: true }],
  ['delete', { id }],
  ['grep', { id, q: 'error' }],
]

test('MCP sends the scoped revision only on the conditional request', async () => {
  const call = authenticate()
  for (const [action, args] of actions) await call(action, args)
  const read = { method: 'GET', url: '/watches/sample', match: undefined, raw: '' }
  assert.deepEqual(calls, [
    read, { method: 'PATCH', url: read.url, match: '"25"', raw: '{"enabled":true}' },
    read, { method: 'DELETE', url: read.url, match: '"25"', raw: '' },
    read, { method: 'GET', url: read.url + '/grep?q=error', match: '"25"', raw: '' }, read,
  ])
  for (const extra of [{ revision: 26 }, { headers: { 'If-Match': '"26"' } }]) {
    await assert.rejects(call('delete', { id, ...extra }), { status: 400 })
  }
  assert.equal(calls.length, 7)
})

test('a watch moved out of scope after validation cannot be edited, deleted or searched', async () => {
  const call = authenticate()
  change = () => { saved = { ...watch, path: path.join(dir, 'outside'), revision: 26 } }
  for (const [action, args] of actions) {
    saved = watch
    await assert.rejects(call(action, args), { status: 412 })
    assert.equal(calls.at(-1).match, '"25"')
  }
  assert.equal(calls.length, 6)
})

test('MCP checks scope and fails closed on missing or invalid revisions before dispatch', async () => {
  const call = authenticate()
  for (const [action, args] of actions) {
    for (const revision of [undefined, null, '25', 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      saved = { ...watch, revision }
      await assert.rejects(call(action, args), { status: 502 })
    }
    saved = { ...watch, cwd: dir, revision: undefined }
    await assert.rejects(call(action, args), { status: 403 })
  }
  assert.ok(calls.every(entry => entry.method === 'GET' && entry.url === '/watches/sample'))
})

test('grep discards a concurrent config edit even when the path is unchanged', async () => {
  const call = authenticate()
  change = url => {
    if (url.includes('/grep')) saved = { ...watch, revision: 26 }
  }
  await assert.rejects(call('grep', { id, q: 'error' }), { status: 409 })
})

test('remote spawn preserves watcher limits through default provider settings and further delegation', async t => {
  let bytes
  t.mock.method(require('../src/distributed/flag'), 'load', name => {
    assert.equal(name, 'spawn')
    return { readInput: () => bytes }
  })
  const { readSettings } = require('../src/distributed/spawn/validation')
  const parse = selection => {
    bytes = Buffer.from(canonicalJson({ task: 'work', ...selection }))
    return readSettings({ ancestry: { depth: 1 }, payload: { execution: { mode: 'run' } } })
  }
  for (const extra of [
    { codex: { sandbox: 'read-only' } },
    { codex: { sandbox: 'workspace-write' } },
    { codex: { approvalPolicy: 'on-request' } },
    { provider: 'claude', claude: { permissionMode: 'default' } },
    { fork: { sourceConfiguration: { tools: { restrictedChild: true } } } },
  ]) {
    const parent = { ...session, ...extra }
    const selected = { ...target, provider: parent.provider, model: 'test', explorationEffort: 'low' }
    const input = await parse(settings(parent, selected, CAPABILITIES))
    assert.equal(input.explorationEffort, 'low')
    assert.equal(input.fileWatcherAccess, 'read')
    const remote = { provider: selected.provider, remoteParent: {}, fileWatcherAccess: input.fileWatcherAccess }
    const call = authenticate(remote)
    const { operations } = await call('authenticate')
    assert.deepEqual(operations.filter(name => name.startsWith('file_watcher_')).sort(),
      ['file_watcher_get', 'file_watcher_grep', 'file_watcher_list'])
    await assert.rejects(call('delete', { id }), { status: 403 })
    assert.equal(settings({ ...session, ...remote }, selected, CAPABILITIES).fileWatcherAccess, 'read')
  }
  assert.equal(calls.length, 0)
  const allowed = await parse(settings(session, target, CAPABILITIES))
  assert.equal(allowed.fileWatcherAccess, 'write')
  const remote = { remoteParent: {}, fileWatcherAccess: allowed.fileWatcherAccess }
  const call = authenticate(remote)
  assert.deepEqual(await call('delete', { id }), { ok: true })
  save({ ...remote, codex: { approvalPolicy: 'on-request' } })
  await assert.rejects(call('delete', { id }), { status: 403 })
  for (const patch of [{ fileWatcherAccess: 'admin' }, { fileWatcherAccess: true }, { mode: 'ask' }]) {
    await assert.rejects(parse({ ...allowed, ...patch }), { code: 'content_invalid' })
  }
})

test('legacy peers keep compatible spawns without silently widening watcher access', async () => {
  const local = createHello('00000000-0000-4000-8000-000000000001', Date.now())
  const legacy = { ...local, peerId: '00000000-0000-4000-8000-000000000002', capabilities: REQUIRED_CAPABILITIES }
  const { capabilities } = negotiate(local, legacy)
  const restricted = { ...session, codex: { approvalPolicy: 'on-request' } }
  assert.throws(() => settings(restricted, target, capabilities), { code: 'missing_capability' })
  assert.deepEqual(settings(session, target, capabilities), { provider: 'codex', mode: 'agent', model: null, depth: 1 })
  assert.equal(settings(restricted, { ...target, mode: 'ask' }, capabilities).mode, 'ask')
  const call = authenticate({ remoteParent: {} })
  await assert.rejects(call('delete', { id }), { status: 403 })
  assert.equal(calls.length, 0)
})

test('a remote session cannot regain watcher writes by creating a local child', async t => {
  const Harness = require('../src/harness/Harness')
  const store = require('../src/store/sessionStore')
  t.mock.method(require('../src/store/sessionIndex'), 'upsert', () => {})
  const launch = t.mock.method(Harness, 'spawnRun', (_id, _action, options) => options.onPrepared({ id: 'r_child' }))
  const parent = { ...session, fileWatcherAccess: 'read', remoteParent: { peerId: 'peer' } }
  save(parent)
  const token = delegation.open(parent, run.id, run.mode, { delegationAllowed: true }).url.split('/').at(-1)
  for (const topLevel of [false, true]) {
    const result = await backend.request(token, 'agent', 'spawn', {
      topLevel, agents: [{ task: 'test', retryKey: 'test-' + topLevel }],
    })
    const [child] = result.agents
    assert.equal(child.error, null)
    assert.equal(store.loadSession(child.sessionId).fileWatcherAccess, 'read')
  }
  assert.equal(launch.mock.callCount(), 2)
})
