const { createHash, randomBytes } = require('node:crypto')
const { isIPv4 } = require('node:net')
const { authentic, identity, lanEnabled, protocol, validId } = require('./identity')
const { createLan } = require('./lan')
const { createLanSearch } = require('./lanSearch')
const { listForwards } = require('./forwards')
const remotes = require('../server/remotes')

const INTERVAL = 30000
const report = err => process.stderr.write(`Harness discovery: ${err.message}\n`)

// An existing image behind a user-owned tunnel may predate the discovery
// endpoint. Never use this fallback to accept an unsigned LAN peer.
const legacyForward = async (host, signal) => {
  const response = await fetch(`http://${host}/api/workspaces/w_system`, { redirect: 'error', signal })
  const length = Number(response.headers.get('content-length'))
  if (!response.ok || !length || length > 16384 || response.headers.has('content-encoding')) {
    await response.body?.cancel()
    return null
  }
  const { workspace } = await response.json()
  if (workspace?.id !== 'w_system' || workspace.name !== '_system' || !workspace.builtin ||
    !Number.isSafeInteger(workspace.createdAt) || typeof workspace.cwd !== 'string') return null
  const digest = createHash('sha256').update(JSON.stringify([workspace.createdAt, workspace.cwd])).digest('hex')
  return { id: `legacy-${digest}`, name: `forward-${digest.slice(0, 8)}`, host, source: 'forward' }
}

const identify = async ({ host, source, expected }, signal, timeoutMs = 3000) => {
  const challenge = randomBytes(32).toString('hex')
  const timeout = AbortSignal.timeout(timeoutMs)
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
  const response = await fetch(`http://${host}/api/discovery/identity`, {
    headers: { 'x-harness-discovery-challenge': challenge },
    redirect: 'error',
    signal: deadline,
  })
  if (source === 'forward' && response.status === 404) {
    await response.body?.cancel()
    return legacyForward(host, deadline)
  }
  const length = Number(response.headers.get('content-length'))
  if (!response.ok || !length || length > 1024 || response.headers.has('content-encoding')) {
    await response.body?.cancel()
    return null
  }
  const peer = await response.json()
  if (peer?.protocol !== protocol || peer.challenge !== challenge || !validId(peer.id) ||
    typeof peer.name !== 'string' || !/^[a-z0-9_-]{1,48}$/.test(peer.name)) return null
  const verified = authentic(peer.proof, 'identity', challenge, peer.id, peer.name)
  if (source === 'lan' && (peer.id !== expected || !verified)) return null
  const name = `${peer.name}-${peer.id.slice(0, 8)}`
  if (source === 'manual') return { id: peer.id, name, host, verified }
  return { id: peer.id, name, host, source }
}

// Both search and direct lookup suggest manual entries. Only signed LAN
// announcements can create automatic routes.
const searchLan = createLanSearch((host, signal) => identify({ host, source: 'manual' }, signal, 800))

const lookupLan = async address => {
  const input = typeof address === 'string' ? address.trim() : ''
  const ip = /^(?:http:\/\/)?([\d.]+)(?::6060)?\/?$/i.exec(input)?.[1]
  if (!ip || !isIPv4(ip) || !/^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip)) {
    throw Object.assign(new Error('Enter a private IPv4 address on port 6060.'), { status: 400 })
  }
  const host = `${ip}:6060`
  const peer = await identify({ host, source: 'manual' }).catch(() => null)
  if (!peer) {
    throw Object.assign(new Error(`No Harness identity received from ${host}. Check the address or add the remote manually.`), { status: 502 })
  }
  if (peer.id === identity().id) {
    throw Object.assign(new Error('That address points to this machine.'), { status: 400 })
  }
  return { name: peer.name, host, verified: peer.verified }
}

const startDiscovery = () => {
  const controller = new AbortController()
  const { signal } = controller
  const misses = new Map()
  let timer
  let lan

  const run = async () => {
    const local = identity()
    if (lanEnabled) lan ||= createLan(local.id, report)
    const candidates = []
    const announced = lan?.collect() || new Map()
    for (const [host, expected] of announced) candidates.push({ host, source: 'lan', expected })

    let forwards
    try {
      forwards = new Set(await listForwards())
      for (const host of forwards) candidates.push({ host, source: 'forward' })
    } catch (err) {
      report(err)
    }
    const found = new Map()
    const occupied = new Set()
    const results = await Promise.allSettled(candidates.map(item => identify(item, signal)))
    if (signal.aborted) return
    for (const result of results) {
      if (result.status !== 'fulfilled' || !result.value) continue
      const peer = result.value
      occupied.add(peer.host)
      if (peer.id !== local.id && !found.has(peer.id)) found.set(peer.id, peer)
    }

    // Keep the previous address when more than one interface reaches a peer.
    // A closed tunnel or a port reused by another instance retires immediately.
    const previous = remotes.discovered()
    const next = []
    for (const peer of previous) {
      const live = found.get(peer.id)
      if (live) {
        const same = results.find(result => result.value?.id === peer.id && result.value.host === peer.host && result.value.source === live.source)
        next.push({ ...(same?.value || live), name: peer.name })
        found.delete(peer.id)
        misses.delete(peer.id)
        continue
      }
      const gone = occupied.has(peer.host) || (peer.source === 'lan' ? !lanEnabled : forwards && !forwards.has(peer.host))
      const unknown = peer.source === 'forward' && !forwards
      const count = (misses.get(peer.id) || 0) + (unknown ? 0 : 1)
      if (!gone && count < 5) {
        next.push(peer)
        misses.set(peer.id, count)
      } else {
        misses.delete(peer.id)
      }
    }
    next.push(...found.values())
    await remotes.syncDiscovered(next)
  }

  const tick = async () => {
    try {
      await run()
    } catch (err) {
      report(err)
    } finally {
      if (!signal.aborted) timer = setTimeout(tick, INTERVAL)
    }
  }
  tick()
  return () => {
    controller.abort()
    clearTimeout(timer)
    lan?.close()
  }
}

module.exports = { startDiscovery, lookupLan, searchLan }
