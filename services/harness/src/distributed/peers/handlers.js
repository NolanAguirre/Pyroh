const { COMMAND_TYPES, EVENT_TYPES, TERMINAL_OUTCOMES, contentDigest } = require('../contracts')
const { expect } = require('./protocol')

const handlers = new Map()
const verifiers = new Map()

// "answer" exists in both namespaces. A kind-qualified registration takes
// precedence over a handler shared by command and event.
const registerHandler = (type, handler) => {
  expect(typeof handler === 'function' && (COMMAND_TYPES.includes(type) || EVENT_TYPES.includes(type) ||
    COMMAND_TYPES.some(name => type === `command:${name}`) || EVENT_TYPES.some(name => type === `event:${name}`)))
  handlers.set(type, handler)
}
const handlerFor = envelope => handlers.get(`${envelope.kind}:${envelope.type}`) || handlers.get(envelope.type)

// Control adapters own their native receipt formats. Readers run under the
// lifecycle lock, must verify the reserved IDs and operation against the
// native store, and return the matching durable record or null.
const registerNativeReceipt = (type, read) => {
  expect(COMMAND_TYPES.includes(type) && typeof read === 'function' && read.constructor.name !== 'AsyncFunction')
  verifiers.set(type, read)
}
const verifyNativeProof = (proof, intent, command) => {
  const read = verifiers.get(command.type)
  if (!read || intent.state !== 'dispatching' || intent.native.requestId !== proof.nativeRequestId ||
      intent.native.runId !== proof.nativeRunId) return false
  const record = read({ proof, intent, command })
  return Boolean(record && !record.then && contentDigest(record) === proof.sha256)
}

const report = () => process.stderr.write('distributed peer handler deferred\n')

// An ordinary handler return is never a command receipt. Native handlers use
// ownership.applyOnce, retaining the native session lock where required.
// Event handlers must durably deduplicate external writes by event/result ID
// before returning, since a crash can precede the metadata cursor commit.
const dispatch = async (runtime, remote) => {
  const { storage } = runtime
  const { commands, events } = storage.peerWork(remote)
  const waiting = new Set()
  for (const entry of commands) {
    const { command } = entry
    const sessionId = command.target.sessionId
    const control = ['stop', 'cancel'].includes(command.type)
    if (!control && waiting.has(sessionId)) continue
    const handler = handlerFor(command)
    const key = { issuerPeerId: remote, commandId: command.id, sessionId }
    try {
      if (handler && storage.preparePeerCommand(entry)) await handler(command, key)
      if (!control && !TERMINAL_OUTCOMES.includes(storage.getReceipt(key)?.outcome)) waiting.add(sessionId)
    } catch {
      waiting.add(sessionId)
      report()
    }
  }
  for (const { event } of events) {
    const handler = handlerFor(event)
    if (!handler) continue
    try {
      storage.preparePeerEvent(event)
      const result = await handler(event, { ownerPeerId: remote, eventId: event.id, sessionId: event.target.sessionId })
      if (result !== false) storage.applyPeerEvent(event, result?.data)
    } catch {
      report()
    }
  }
}

module.exports = { registerHandler, registerNativeReceipt, verifyNativeProof, dispatch }
