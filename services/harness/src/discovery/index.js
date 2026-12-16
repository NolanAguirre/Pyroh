const { createHash, randomBytes } = require('node:crypto')
const { authentic, identity, lanEnabled, protocol, validId } = require('./identity')
const { createLan } = require('./lan')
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

const identify = async ({ host, source, expected }, signal) => {
  const challenge = randomBytes(32).toString('hex')
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(3000)])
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
  if (source === 'lan' && (peer.id !== expected || !authentic(peer.proof, 'identity', challenge, peer.id, peer.name))) return null
  return { id: peer.id, name: `${peer.name}-${peer.id.slice(0, 8)}`, host, source }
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
      if (peer.id !== local.id) found.set(peer.id, peer)
    }

    // Keep the previous address when more than one interface reaches a peer.
    // A closed tunnel or a port reused by another instance retires immediately.
    const previous = remotes.discovered()
    const next = []
    for (const peer of previous) {
      const live = found.get(peer.id)
      if (live) {
        const same = results.find(result => result.value?.id === peer.id && result.value.host === peer.host)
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

module.exports = { startDiscovery }
