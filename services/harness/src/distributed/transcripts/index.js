const { enabled } = require('../flag')

// Loaded by distributed/flag.load('transcripts'). Keep direct imports inert too.
const createTranscriptStore = options => {
  if (!enabled()) throw Object.assign(new Error('Distributed transcripts are disabled'), { code: 'distributed_disabled' })
  return require('./store').createTranscriptStore(options)
}
let store
const defaultStore = () => {
  store ||= createTranscriptStore()
  return store
}
const readFromSeq = (sessionId, afterSeq, options) => defaultStore().readFromSeq(sessionId, afterSeq, options)
const checkpoint = (sessionId, options) => defaultStore().checkpoint(sessionId, options)
const buildExport = options => defaultStore().buildExport(options)

module.exports = { createTranscriptStore, readFromSeq, checkpoint, buildExport }
