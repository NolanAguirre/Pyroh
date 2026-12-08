const fs = require('fs/promises')
const path = require('path')
const { execFile } = require('child_process')
const { promisify } = require('util')
const { readSource, validate, renderConf, renderPublic } = require('../../../nginx/render-machines')
const { readSection, updateSection } = require('../store/metadata')
const fileLock = require('../store/fileLock')

const nginxDir = path.resolve(__dirname, '../../../nginx')
const execute = promisify(execFile)
let saving = false

const read = () => readSection('remotes', { legacy: readSource })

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

const save = async (body) => {
  if (saving) throw Object.assign(new Error('A remote config save is already in progress'), { status: 409 })
  let config
  try {
    config = validate(body)
  } catch (err) {
    err.status = 400
    throw err
  }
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
    // Migrate before changing derived files and reject unreadable metadata up front.
    read()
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
      return { config, applied: running }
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

// Separate opt-in administrative hooks: legacy nginx remotes never establish
// peer trust, copy credentials into machines.public.json, or export a cwd.
const peerIdentity = options => require('../distributed/identity').createIdentityService(options)
const readPeers = options => peerIdentity(options).publicConfiguration()
const enrollPeer = (request, options) => peerIdentity(options).enrollPeer(request)
const rotatePeerCredential = (request, options) => peerIdentity(options).rotateCredential(request)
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

module.exports = { read, save, readPeers, enrollPeer, rotatePeerCredential, revokePeer, setPeerCredential,
  exportWorkspace, configureTarget, resolvePeerTarget, enrollOwnershipSigningKey, rotateOwnershipSigningKey,
  revokeOwnershipSigningKey, configureOwnershipHandoff, revokeOwnershipHandoffGrant }
