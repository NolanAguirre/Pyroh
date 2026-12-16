const { networkInterfaces } = require('node:os')
const { identity } = require('./identity')

const ipv4Number = address => address.split('.').reduce((value, octet) => value * 256 + Number(octet), 0)
const ipv4String = value => [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join('.')

const localRanges = () => {
  const interfaces = networkInterfaces()
  const local = new Set(Object.values(interfaces).flat().map(item => item.address))
  const ranges = []
  for (const [name, entries] of Object.entries(interfaces)) {
    if (/^(?:docker|br-|veth|virbr|vmnet|vboxnet|utun|tun|tap|wg|tailscale|zt|awdl|llw|bridge|vEthernet|VPN)/i.test(name)) continue
    for (const { address, netmask, family, internal } of entries) {
      if (internal || family !== 'IPv4') continue
      const ip = ipv4Number(address)
      const mask = ipv4Number(netmask)
      const first = (ip & mask) >>> 0
      const last = first + (0xffffffff - mask)
      // Keep the entire interface range inside one private IPv4 block.
      const bits = address.startsWith('10.') ? 8 : address.startsWith('192.168.') ? 16
        : /^172\.(?:1[6-9]|2\d|3[01])\./.test(address) ? 12 : 0
      if (!bits || last - first >= 2 ** (32 - bits) || first === last) continue
      const reserved = last - first === 1 ? 0 : 1
      ranges.push({ first, last, start: first + reserved, end: last - reserved, ip })
    }
  }

  // Visit nearby addresses first and advance each interface in turn.
  // Overlapping CIDR blocks are nested. Keep only the widest copy.
  ranges.sort((a, b) => a.first - b.first || b.last - a.last)
  const pending = []
  let covered = -1
  for (const { first, last, start, end, ip } of ranges) {
    if (first <= covered) continue
    covered = last
    const size = end - start + 1
    const offset = Math.max(0, (ip - ip % 256) - start)
    pending.push({ start, size, offset, remaining: size })
  }
  let cursor = 0
  const nextHost = () => {
    while (pending.length) {
      cursor %= pending.length
      const range = pending[cursor]
      const address = ipv4String(range.start + range.offset)
      range.offset = (range.offset + 1) % range.size
      range.remaining -= 1
      if (!range.remaining) pending.splice(cursor, 1)
      else cursor += 1
      if (!local.has(address)) return `${address}:6060`
    }
    return null
  }
  return { nextHost, available: ranges.length > 0 }
}

// Open Remotes panels share one search. Closing the last panel cancels it.
const createLanSearch = identify => {
  let active

  const run = async search => {
    const { nextHost, available } = localRanges()
    const self = identity().id
    const { signal } = search.controller
    const worker = async () => {
      while (!signal.aborted) {
        const host = nextHost()
        if (!host) return
        const peer = await identify(host, signal).catch(() => null)
        if (!peer || signal.aborted || peer.id === self || search.matches.has(peer.id)) continue
        const { name, verified } = peer
        const match = { name, host, verified }
        search.matches.set(peer.id, match)
        for (const send of search.listeners) send({ match })
      }
    }
    await Promise.all(Array.from({ length: 12 }, worker))
    return { done: true, available }
  }

  return send => {
    if (!active) {
      const search = { controller: new AbortController(), listeners: new Set(), matches: new Map() }
      active = search
      run(search).catch(() => ({ error: 'Could not search the local network.' })).then(result => {
        if (active === search) active = null
        for (const listener of search.listeners) listener(result)
      })
    }
    const current = active
    current.listeners.add(send)
    for (const match of current.matches.values()) send({ match })
    return () => {
      current.listeners.delete(send)
      if (current.listeners.size || current !== active) return
      active = null
      current.controller.abort()
    }
  }
}

module.exports = { createLanSearch }
