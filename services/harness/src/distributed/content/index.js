const { enabled } = require('../flag')
const { fail } = require('./manifest')

// Public entry points are inert unless explicitly opted in, including direct
// callers that bypass flag.load. Routes are mounted only by distributed/http.
const guarded = (module, name) => (...args) => {
  if (!enabled()) fail('distributed_disabled', 'Distributed content is disabled', 503)
  return require(module)[name](...args)
}

module.exports = {
  pull: guarded('./client', 'pull'),
  exportResultContent: guarded('./results', 'exportResultContent'),
  pullResultContent: guarded('./results', 'pullResultContent'),
  withResultContent: guarded('./results', 'withResultContent'),
  push: guarded('./client', 'push'),
  exportCommandContent: guarded('./commands', 'exportCommandContent'),
  pullCommandContent: guarded('./commands', 'pullCommandContent'),
  readCommandContent: guarded('./commands', 'readCommandContent'),
  materialize: guarded('./materialize', 'materialize'),
  create: guarded('./transfers', 'create'),
  readManifest: guarded('./transfers', 'readManifest'),
  status: guarded('./transfers', 'status'),
  putChunk: guarded('./transfers', 'putChunk'),
  getChunk: guarded('./transfers', 'getChunk'),
  finalize: guarded('./transfers', 'finalize'),
}
