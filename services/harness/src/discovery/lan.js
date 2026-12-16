const { createSocket } = require('node:dgram')
const { networkInterfaces } = require('node:os')
const { authentic, sign, validId } = require('./identity')

const GROUP = '239.255.60.60'
const PORT = 46060

const addresses = () => Object.values(networkInterfaces()).flat()
  .filter(item => item.family === 'IPv4' && !item.internal)
  .map(item => item.address).sort()

// Keep listening between rounds so the two machines' clocks and timers need
// not line up. A signed announcement only nominates its own source address.
const createLan = (id, report) => {
  let socket
  let joined = []
  const candidates = new Map()

  const receive = (packet, remote) => {
    if (packet.length > 512 || remote.port !== PORT || joined.includes(remote.address)) return
    let beacon
    try {
      beacon = JSON.parse(packet.toString())
    } catch {
      return
    }
    if (!validId(beacon?.id) || beacon.id === id || !Number.isSafeInteger(beacon.time)) return
    if (Math.abs(Date.now() - beacon.time) > 90000) return
    if (!authentic(beacon.mac, 'announce', beacon.id, remote.address, beacon.time)) return
    candidates.set(remote.address + ':6060', beacon.id)
  }

  const close = () => {
    if (socket) socket.close()
    socket = null
    joined = []
    candidates.clear()
  }

  const announce = () => {
    const current = addresses()
    if (current.join() !== joined.join()) close()
    if (!current.length) return
    if (socket) return broadcast()
    const listener = createSocket({ type: 'udp4', reuseAddr: true })
    socket = listener
    listener.on('message', receive)
    listener.on('error', err => {
      report(err)
      if (socket === listener) close()
    })
    listener.bind(PORT, () => {
      if (socket !== listener) return
      try {
        listener.setMulticastTTL(1)
        for (const address of current) {
          try {
            listener.addMembership(GROUP, address)
          } catch (err) {
            report(err)
          }
        }
        joined = current
        broadcast()
      } catch (err) {
        report(err)
        close()
      }
    })
  }

  const broadcast = async () => {
    const sender = socket
    for (const address of joined) {
      if (socket !== sender) return
      const time = Date.now()
      const mac = sign('announce', id, address, time)
      try {
        sender.setMulticastInterface(address)
        await new Promise((resolve, reject) => {
          sender.send(JSON.stringify({ id, time, mac }), PORT, GROUP, err => err ? reject(err) : resolve())
        })
      } catch (err) {
        report(err)
      }
    }
  }

  const collect = () => {
    announce()
    const peers = new Map(candidates)
    candidates.clear()
    return peers
  }

  return { collect, close }
}

module.exports = { createLan }
