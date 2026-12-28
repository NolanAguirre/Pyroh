const fs = require('fs/promises')
const { existsSync } = require('fs')
const path = require('path')
const { execFile } = require('child_process')
const { isDeepStrictEqual, promisify } = require('util')
const { readSource, validate, renderConf, renderPublic } = require('../../../nginx/render-machines')
const { readSection, updateSection } = require('../store/metadata')
const fileLock = require('../store/fileLock')
const { lanEnabled, validId } = require('../discovery/identity')

const nginxDir = path.resolve(__dirname, '../../../nginx')
const execute = promisify(execFile)
let saving = false

// Keep provenance in the private JSON. A hand-edited row stops belonging to
// discovery as soon as either its name or its address changes.
const snapshot = () => {
  const raw = existsSync(path.join(nginxDir, 'machines.json'))
    ? readSource()
    : readSection('remotes', { legacy: readSource })
  const config = validate(raw)
  const managed = new Map()
  for (const row of raw.discovered || []) {
    const legacy = row?.source === 'forward' && /^legacy-[a-f0-9]{64}$/.test(row.id)
    if (legacy || (validId(row?.id) && ['lan', 'forward'].includes(row.source))) managed.set(row.name, row)
  }
  const discovered = []
  config.machines = config.machines.filter(({ name, host }) => {
    const row = managed.get(name)
    if (name === config.self || row?.host !== host) return true
    discovered.push(row)
    return false
  })
  return { config, discovered }
}

const read = () => snapshot().config
const discovered = () => snapshot().discovered
const settings = ({ config, discovered } = snapshot()) => ({
  config, lanEnabled, discovered: discovered.map(({ name, host, source }) => ({ name, host, source })),
})

const merge = (manual, peers) => {
  const names = new Set(manual.machines.map(row => row.name))
  const hosts = new Set(manual.machines.map(row => row.host.toLowerCase()))
  const machines = [...manual.machines]
  const discovered = []
  for (const peer of peers) {
    const { name, host } = peer
    if (names.has(name) || hosts.has(host.toLowerCase())) continue
    names.add(name)
    hosts.add(host.toLowerCase())
    machines.push({ name, host })
    discovered.push(peer)
  }
  const config = validate({ ...manual, machines })
  if (discovered.length) config.discovered = discovered
  return config
}

const replace = async (name, content) => {
  const destination = path.join(nginxDir, name)
  const temporary = `${destination}.${process.pid}.tmp`
  try {
    await fs.writeFile(temporary, content)
    await fs.rename(temporary, destination)
  } finally {
    await fs.rm(temporary, { force: true })
  }
}

const nginxRunning = async () => {
  let pid
  try {
    pid = Number((await fs.readFile(path.join(nginxDir, 'nginx.pid'), 'utf8')).trim())
  } catch (err) {
    if (err.code === 'ENOENT') return false
    throw err
  }
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    if (err.code === 'ESRCH') return false
    throw err
  }
}

const apply = async (manual, peers) => {
  if (saving) throw Object.assign(new Error('A remote config save is already in progress'), { status: 409 })
  saving = true
  const previous = new Map()
  let lock
  let reloaded = false
  const args = ['-p', nginxDir, '-c', 'nginx.conf']
  try {
    try {
      lock = fileLock.acquire(path.join(nginxDir, 'machines.json.lock'), { nonblock: true })
    } catch (err) {
      if (err.code === 'LOCK_BUSY') err.status = 409
      throw err
    }
    const current = snapshot()
    const editable = manual || current.config
    const config = merge(editable, peers || current.discovered)
    const next = config.discovered || []
    if (!manual && isDeepStrictEqual(next, current.discovered)) return
    readSection('remotes', { legacy: readSource })
    const files = {
      'machines.json': `${JSON.stringify(config, null, 2)}\n`,
      'machines.conf': renderConf(config),
      'machines.public.json': renderPublic(config),
    }
    for (const name of Object.keys(files)) {
      try {
        previous.set(name, await fs.readFile(path.join(nginxDir, name)))
      } catch (err) {
        if (err.code !== 'ENOENT') throw err
        previous.set(name, null)
      }
    }
    try {
      for (const [name, content] of Object.entries(files)) await replace(name, content)
      const running = await nginxRunning()
      if (running) {
        await execute('nginx', [...args, '-t'], { timeout: 10000 })
        await execute('nginx', [...args, '-s', 'reload'], { timeout: 10000 })
        reloaded = true
      }
      // Keep the metadata lock short: nginx work must not block other settings.
      updateSection('remotes', () => config, { legacy: readSource })
      return { ...settings({ config: editable, discovered: next }), applied: running }
    } catch (err) {
      const failures = []
      for (const [name, content] of previous) {
        try {
          if (content === null) await fs.rm(path.join(nginxDir, name), { force: true })
          else await replace(name, content)
        } catch (restoreError) {
          failures.push(`${name}: ${restoreError.message}`)
        }
      }
      if (reloaded) {
        try {
          await execute('nginx', [...args, '-t'], { timeout: 10000 })
          await execute('nginx', [...args, '-s', 'reload'], { timeout: 10000 })
        } catch (restoreError) {
          failures.push(`nginx reload: ${restoreError.message}`)
        }
      }
      throw new Error(`Could not apply remote config: ${err.message}${failures.length ? `. Could not restore ${failures.join('; ')}` : '. Previous config restored.'}`)
    }
  } finally {
    saving = false
    if (lock) lock.release()
  }
}

const save = async body => {
  let config
  try {
    config = validate(body)
  } catch (err) {
    err.status = 400
    throw err
  }
  return apply(config)
}

const syncDiscovered = async peers => {
  const current = snapshot()
  const next = merge(current.config, peers)
  if (!isDeepStrictEqual(next.discovered || [], current.discovered)) await apply(null, peers)
}

// Separate opt-in administrative hooks: legacy nginx remotes never establish
// peer trust, copy credentials into machines.public.json, or export a cwd.
const peerIdentity = options => require('../distributed/identity').createIdentityService(options)
const readPeers = options => peerIdentity(options).publicConfiguration()
const enrollPeer = (request, options) => peerIdentity(options).enrollPeer(request)
const rotatePeerCredential = (request, options) => peerIdentity(options).rotateCredential(request)
const enrollPeerWithCredential = (request, options) =>
  require('../distributed/flag').load('identity')?.createIdentityService(options).enrollPeerWithCredential(request) ?? null
const rotateInboundPeerCredential = (request, options) =>
  require('../distributed/flag').load('identity')?.createIdentityService(options).rotateInboundCredential(request) ?? null
const revokePeer = (peerId, options) => peerIdentity(options).revokePeer(peerId)
const setPeerCredential = (request, options) => peerIdentity(options).setOutboundCredential(request)
const exportWorkspace = (request, options) => {
  require('../store/workspaceStore').ensureDistributedWorkspace(request.mapping.localWorkspaceId, options?.writeDir, options)
  return peerIdentity(options).setWorkspaceMapping(request)
}
const configureTarget = (request, options) => {
  require('../store/workspaceStore').ensureDistributedWorkspace(request.localWorkspaceId, options?.writeDir, options)
  return peerIdentity(options).setTarget(request)
}
const resolvePeerTarget = (request, options) => peerIdentity(options).resolveTarget(request)
const enrollOwnershipSigningKey = (request, options) => peerIdentity(options).enrollOwnershipSigningKey(request)
const rotateOwnershipSigningKey = (request, options) => peerIdentity(options).rotateOwnershipSigningKey(request)
const revokeOwnershipSigningKey = (request, options) => peerIdentity(options).revokeOwnershipSigningKey(request)
const configureOwnershipHandoff = (request, options) => peerIdentity(options).setOwnershipHandoffGrant(request)
const revokeOwnershipHandoffGrant = (grantId, options) => peerIdentity(options).revokeOwnershipHandoffGrant(grantId)

module.exports = { read, save, settings, discovered, syncDiscovered, readPeers, enrollPeer, rotatePeerCredential, revokePeer, setPeerCredential,
  enrollPeerWithCredential, rotateInboundPeerCredential,
  exportWorkspace, configureTarget, resolvePeerTarget, enrollOwnershipSigningKey, rotateOwnershipSigningKey,
  revokeOwnershipSigningKey, configureOwnershipHandoff, revokeOwnershipHandoffGrant }
