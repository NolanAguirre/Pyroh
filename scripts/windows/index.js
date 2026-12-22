const { fork, execFileSync } = require('node:child_process')
const { existsSync, mkdirSync } = require('node:fs')
const { createConnection } = require('node:net')
const { homedir } = require('node:os')
const path = require('node:path')
const { componentFiles, profileName, readFile } = require('../../services/harness/src/setup/envFiles')
const { summarize } = require('../../services/harness/src/setup/inheritance')
const { ptyHostSocket } = require('../../services/terminal/src/store/paths')
const { startBroker } = require('./nats')
const { setup } = require('./setup')

const ENV = process.env
const root = path.resolve(__dirname, '../..')
const ui = path.join(root, 'dist/windows/ui/harness')
const services = ['kanban', 'harness', 'harness-mcp', 'editor', 'git', 'terminal']
const origin = port => 'http://127.0.0.1:' + port
const expandHome = value => /^~(?:[\\/]|$)/.test(value) ? path.join(homedir(), value.slice(2)) : value

const environment = async (component, profile) => {
  const files = await componentFiles(component, profile)
  // Windows treats environment keys case-insensitively, including Path.
  const env = Object.create(null)
  for (const [key, value] of Object.entries(ENV)) env[key.toUpperCase()] = value
  const load = async (dir, entries) => {
    for (const [key, entry] of entries) {
      if (!entry.isFile()) continue
      const value = (await readFile(dir, key)).replace(/^\uFEFF/, '').replace(/(?:\r?\n)+$/, '')
      env[key.toUpperCase()] = expandHome(value)
    }
  }
  await load(files.defaultsDir, files.defaults)
  // The preview replaces nginx on its public port. Disable absent integrations
  // before applying personal overrides, which may point at external services.
  if (component === 'ui/harness') env.PORT = '6060'
  for (const key of ['ANALYTICS', 'CATEGORIZER', 'DEVID_MCP', 'MEMORY', 'MEMORY_MCP', 'SPELLCHECK']) {
    const variable = 'HARNESS_' + key + '_URL'
    if (files.defaults.has(variable)) env[variable] = ENV[variable] || ''
  }
  if (profile === 'default') files.overrides.clear()
  await load(files.profileDir, files.overrides)
  env.HOST = '127.0.0.1'
  env.ENV_USER = profile
  return { env, overrides: files.overrides }
}

const kanbanDatabase = async profile => {
  const { env } = await environment('db/kanban', profile)
  const { PGHOST, PGPORT, PGUSER, PGDATABASE } = env
  if (!PGUSER || !PGDATABASE || !PGHOST || !/^[\w.-]+$|^[a-f\d:]*:[a-f\d:]+$/i.test(PGHOST) ||
      !/^\d+$/.test(PGPORT) || Number(PGPORT) < 1 || Number(PGPORT) > 65535) {
    throw new Error('Set a TCP PGHOST, PGPORT, PGUSER and PGDATABASE in db/kanban/env-dir.')
  }
  const host = PGHOST.includes(':') ? '[' + PGHOST + ']' : PGHOST
  const target = encodeURIComponent(PGUSER) + '@' + host + ':' + PGPORT + '/' + encodeURIComponent(PGDATABASE)
  return { env, target }
}

const configure = async (profile, kanban) => {
  const apps = {}
  const ports = {}
  for (const name of ['ui', ...services, 'nats']) {
    if (name === 'nats' && apps.harness.env.HARNESS_NATS_URL) continue
    const component = name === 'ui' ? 'ui/harness' : 'services/' + name
    const { env, overrides } = await environment(component, profile)
    const port = Number(env.PORT)
    if (!Number.isInteger(port) || port < 1 || port > 65535 || Object.values(ports).includes(port)) {
      throw new Error('Invalid or duplicate PORT for ' + component)
    }
    ports[name] = port
    apps[name] = { env, overrides, cwd: name === 'ui' ? ui : path.join(root, component) }
  }
  const link = (name, key, target) => {
    if (!apps[name].overrides.has(key)) apps[name].env[key] = origin(ports[target])
  }
  link('harness', 'HARNESS_PUBLIC_URL', 'ui')
  link('harness', 'HARNESS_MCP_URL', 'harness-mcp')
  link('harness', 'HARNESS_KANBAN_URL', 'kanban')
  link('harness-mcp', 'HARNESS_KANBAN_URL', 'kanban')
  link('harness-mcp', 'HARNESS_TERMINAL_URL', 'terminal')
  link('terminal', 'HARNESS_PUBLIC_URL', 'terminal')
  // The shared service default (also copied by Setup) uses a Unix socket.
  const api = apps.kanban.env
  if (!api.DATABASE_URL || api.DATABASE_URL === 'postgres:///kanban?host=/var/run/postgresql') {
    api.DATABASE_URL = 'postgres://' + kanban.target
    for (const key of ['PGPASSWORD', 'PGPASSFILE']) {
      if (kanban.env[key] && !apps.kanban.overrides.has(key)) api[key] = kanban.env[key]
    }
  }
  const { env, cwd } = apps.harness
  const database = path.resolve(cwd, expandHome(env.HARNESS_DB_PATH || '../../db/harness/harness.sqlite'))
  if (!existsSync(database)) {
    if (env.HARNESS_DB_PATH) throw new Error('HARNESS_DB_PATH needs a Sqitch-deployed database at ' + database)
    throw new Error('Missing Harness database. Run node scripts/windows setup first.')
  }
  if (apps.nats) env.HARNESS_NATS_URL = 'nats://127.0.0.1:' + ports.nats
  env.HARNESS_FAL_MCP_URL ??= ''
  // Detached CLI processes already inherit the merged settings. Reloading
  // env-dir/default would restore unavailable integrations and stale URLs.
  if (!env.HARNESS_ENV_DIR) {
    env.HARNESS_ENV_DIR = path.join(root, 'dist/windows/cli-env')
    mkdirSync(env.HARNESS_ENV_DIR, { recursive: true })
  }
  env.HARNESS_SETUP_INHERITED_ENV = JSON.stringify(summarize(ENV))
  const mcp = apps['harness-mcp']
  for (const [key, value] of Object.entries(env)) {
    if (key === 'HOST' || key === 'PORT' || key === 'ENV_USER') continue
    if (mcp.overrides.has(key) || mcp.env[key] !== undefined) continue
    mcp.env[key] = key === 'HARNESS_WRITE_DIR' ? path.resolve(cwd, expandHome(value))
      : key === 'HARNESS_DB_PATH' ? database : value
  }
  if (!mcp.overrides.has('HARNESS_DB_PATH')) mcp.env.HARNESS_DB_PATH = database
  return { apps, ports }
}

// The API reuses an existing host even when its own HTTP port is different.
// Only take responsibility for shells when this write directory has no host.
const requireFreeHost = ({ cwd, env }) => new Promise((resolve, reject) => {
  const directory = path.resolve(cwd, env.HARNESS_WRITE_DIR || path.join(homedir(), '.harness'))
  const socket = createConnection(ptyHostSocket(directory))
  socket.once('connect', () => {
    socket.destroy()
    reject(new Error('A terminal host already owns this HARNESS_WRITE_DIR.'))
  })
  socket.once('error', error => {
    if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED') resolve()
    else reject(error)
  })
})

const start = async (profile, kanban) => {
  if (!existsSync(path.join(ui, 'dist/index.html'))) throw new Error('Run node scripts/windows setup first.')
  const { apps, ports } = await configure(profile, kanban)
  const children = new Set()
  let stopping = false
  const stop = error => {
    if (stopping) return
    stopping = true
    if (error) {
      console.error(error.message)
      process.exitCode = 1
    }
    for (const child of children) {
      if (child.connected) child.disconnect()
      setTimeout(() => {
        if (children.has(child)) child.kill()
      }, 6000).unref()
    }
  }
  for (const signal of ['SIGINT', 'SIGBREAK', 'SIGHUP', 'SIGTERM']) process.on(signal, () => stop())

  // Bind the front door first. A second launch must never stop the first one's shells.
  for (const name of ['ui', 'nats', ...services]) {
    if (stopping) break
    if (!apps[name]) continue
    const { cwd, env } = apps[name]
    try {
      if (name === 'terminal') await requireFreeHost(apps.terminal)
      if (stopping) break
      const child = name === 'nats'
        ? startBroker(root, apps.nats)
        : fork(path.join(__dirname, 'child.js'), [name, JSON.stringify(ports)], {
          cwd, env, windowsHide: true,
        })
      children.add(child)
      child.on('error', error => {
        if (name === 'nats' && error.code === 'ENOENT') {
          stop(new Error('Install nats-server.exe on PATH or set HARNESS_NATS_URL to a JetStream broker.'))
        } else stop(error)
      })
      await new Promise(resolve => {
        child.once(name === 'nats' ? 'spawn' : 'message', resolve)
        child.once('close', code => {
          children.delete(child)
          stop(new Error(name + ' exited (' + code + ')'))
          if (name === 'terminal' && child.pid) {
            try {
              execFileSync(process.execPath, ['src/ptyHost/stop.js'], { cwd, env, stdio: 'inherit' })
            } catch {
              console.error('Could not stop the terminal host.')
              process.exitCode = 1
            }
          }
          resolve()
        })
      })
    } catch (error) {
      stop(error)
    }
  }
  if (!stopping) console.log('Open ' + origin(ports.ui) + '/harness/  (Ctrl+C stops the stack and shells)')
}

const main = async () => {
  if (process.platform !== 'win32') throw new Error('This launcher requires native Windows Node.js.')
  const command = process.argv[2] || 'start'
  if (!['setup', 'start'].includes(command)) throw new Error('Usage: node scripts/windows [setup|start]')
  const profile = ENV.ENV_USER === 'default' ? 'default' : profileName()
  const kanban = await kanbanDatabase(profile)
  if (command === 'setup') return setup(root, services, ui, kanban)
  return start(profile, kanban)
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
