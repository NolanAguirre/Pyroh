const { randomUUID } = require('node:crypto')
const { networkInterfaces } = require('node:os')

const tickets = new Map()

const localRecorder = req => {
  const address = req.get('X-Real-IP')
  if (!address || req.get('X-Forwarded-For') !== address) return false
  return Object.values(networkInterfaces()).flat().some(entry => entry.address === address)
}

const recorder = (req, res) => {
  res.set('Cache-Control', 'no-store')
  const origin = req.get('Origin')
  if (!localRecorder(req) || !URL.canParse(origin)) return res.sendStatus(403)
  const source = new URL(origin)
  if (source.protocol !== 'http:' || source.origin !== origin || source.hostname !== req.hostname) {
    return res.sendStatus(403)
  }

  const ticket = req.get('X-Recorder-Ticket')
  if (source.hostname === 'localhost') {
    const destination = tickets.get(ticket)
    if (!destination || new URL(destination).port !== source.port) return res.sendStatus(403)
    tickets.delete(ticket)
    return res.json({ destination })
  }

  if (ticket || req.get('X-Recorder-Request') !== 'start') return res.sendStatus(403)
  if (tickets.size >= 256) return res.sendStatus(429)
  const id = randomUUID()
  tickets.set(id, origin)
  setTimeout(() => tickets.delete(id), 15000).unref()
  return res.json({ ticket: id })
}

module.exports = { localRecorder, recorder }
