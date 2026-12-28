const path = require('node:path')
const fs = require('node:fs')
const { validateContract } = require('../contracts')
const { readJson, writeJson } = require('../../store/jsonFile')
const { syncDirectorySync } = require('../../store/storageFs')

const peerFiles = ({ writeDir, peerId }, remote) => {
  validateContract('uuid', peerId)
  validateContract('uuid', remote)
  const dir = path.join(writeDir, 'distributed', 'peers')
  const file = name => path.join(dir, `${peerId}.${remote}.${name}.json`)
  const write = (name, value) => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    syncDirectorySync(path.dirname(dir))
    return writeJson(file(name), value)
  }
  return {
    readIndex: () => readJson(file('outbox'), []),
    writeIndex: index => write('outbox', index),
    readProgress: () => readJson(file('progress'), { cursor: '0', lastContactAt: null, reason: null, more: false }),
    writeProgress: progress => write('progress', progress),
  }
}

module.exports = { peerFiles }
