const config = require('../../config')
const { createLifecycleStorage } = require('../storage')
const { load } = require('../flag')
const { withAuthorizedReplica } = require('../identity/delivery')
const { verifyNativeProof } = require('../peers/handlers')

const steps = new Map()
let cachedServices = null

const services = () => {
  if (!cachedServices) {
    const storage = createLifecycleStorage({ writeDir: config.writeDir,
      withAuthorizedReplica, verifySnapshot: () => false, verifyNativeProof })
    const identities = storage.identities
    const peerId = identities.installation().peerId
    cachedServices = { storage, identities, peerId, peerStatus: storage.peerStatus }
  }
  return cachedServices
}

const register = (name, step) => {
  steps.set(name, step)
}

const tick = async () => {
  for (const [name, step] of steps) {
    try {
      await step()
    } catch (err) {
      process.stderr.write(`distributed step ${name}: ${err?.message || String(err)}\n`)
    }
  }
}

module.exports = { services, register, tick }

const peers = load('peers')
if (peers) {
  load('spawn')?.register(peers)
  register('peers', peers.step)
}
