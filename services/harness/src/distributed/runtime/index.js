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
    const spawnLedger = require('./spawnLedger').createSpawnLedger({ peerId, identities, writeDir: config.writeDir })
    const controlLedger = require('./controlLedger').createControlLedger({ peerId, identities, writeDir: config.writeDir })
    const reserveEffect = storage.reserveEffect
    storage.reserveEffect = request => request.kind === 'remote_spawn'
      ? spawnLedger.reserve(request) : reserveEffect(request)
    cachedServices = { storage, identities, peerId, spawnLedger, controlLedger, peerStatus: storage.peerStatus }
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
  const spawn = load('spawn')
  spawn?.register(peers)
  if (spawn) register('remote-spawn', spawn.step)
  const results = spawn && load('results')
  if (results) {
    results.register(peers)
    register('remote-results', results.step)
  }
  const controls = spawn && load('controls')
  if (controls) {
    controls.register(peers)
    register('remote-controls', controls.step)
    register('remote-questions', controls.questionStep)
  }
  register('peers', peers.step)
}
