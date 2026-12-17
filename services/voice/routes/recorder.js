const { randomUUID } = require('node:crypto')
const { networkInterfaces } = require('node:os')
const { recorderPort } = require('../config')

const tickets = new Map()
const ticketLifetimeMs = 15000

const localRecorder = req => {
  const address = req.get('X-Real-IP')
  if (!address || req.get('X-Forwarded-For') !== address) return false
  return Object.values(networkInterfaces()).flat().some(entry => entry.address === address)
}

const recorderOrigin = source => {
  const port = recorderPort ?? (source.port ? 6443 : 443)
  return new URL(`https://${source.hostname}:${port}`).origin
}

const recorder = (req, res) => {
  res.set('Cache-Control', 'no-store')
  const origin = req.get('Origin')
  if (!URL.canParse(origin)) return res.sendStatus(403)
  const source = new URL(origin)
  const protocol = req.get('X-Forwarded-Proto') ?? req.protocol
  if (source.origin !== origin || source.hostname !== req.hostname || source.protocol !== `${protocol}:`) {
    return res.sendStatus(403)
  }

  const ticket = req.get('X-Recorder-Ticket')
  const request = req.get('X-Recorder-Request')
  if (ticket !== undefined) {
    const entry = tickets.get(ticket)
    if (request !== undefined || !entry || Date.now() >= entry.expiresAt) return res.sendStatus(403)
    const localBridge = origin === entry.localOrigin && localRecorder(req)
    if (origin !== entry.secureOrigin && !localBridge) return res.sendStatus(403)
    tickets.delete(ticket)
    return res.json({ destination: entry.destination })
  }

  if (protocol !== 'http' || request !== 'start') return res.sendStatus(403)
  if (tickets.size >= 256) return res.sendStatus(429)
  const id = randomUUID()
  tickets.set(id, {
    destination: origin,
    secureOrigin: recorderOrigin(source),
    localOrigin: localRecorder(req) ? `http://localhost${source.port ? `:${source.port}` : ''}` : undefined,
    expiresAt: Date.now() + ticketLifetimeMs,
  })
  setTimeout(() => tickets.delete(id), ticketLifetimeMs).unref()
  return res.json({ ticket: id })
}

module.exports = { localRecorder, recorder }
