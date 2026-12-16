const { createHmac, randomUUID, timingSafeEqual } = require('node:crypto')
const { hostname } = require('node:os')
const { readSection } = require('../store/metadata')

const HARNESS_DISCOVERY_KEY = process.env.HARNESS_DISCOVERY_KEY?.trim()
const lanEnabled = Boolean(HARNESS_DISCOVERY_KEY && HARNESS_DISCOVERY_KEY.length >= 32)
const protocol = 'harness.discovery/1'
const validId = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)

let instance
const identity = () => {
  if (!instance) {
    const { id } = readSection('discovery', { legacy: () => ({ id: randomUUID() }) })
    if (!validId(id)) throw new Error('Invalid Harness discovery identity')
    const name = hostname().split('.')[0].toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 48)
    instance = { protocol, id, name: name || 'harness' }
  }
  return instance
}

const sign = (...parts) => createHmac('sha256', HARNESS_DISCOVERY_KEY)
  .update(JSON.stringify([protocol, ...parts])).digest('hex')

const authentic = (signature, ...parts) => lanEnabled && typeof signature === 'string' &&
  /^[a-f0-9]{64}$/.test(signature) &&
  timingSafeEqual(Buffer.from(signature), Buffer.from(sign(...parts)))

module.exports = { identity, validId, lanEnabled, sign, authentic, protocol }
