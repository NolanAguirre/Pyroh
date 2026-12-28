const { DEFAULTS, PROTOCOL, createHello: contractHello, validateHelloTime, negotiate, requireNegotiatedProtocol,
  validateContract, validateSequence, contentDigest, contractError } = require('../contracts')

const expect = (ok, code = 'invalid_contract') => {
  if (!ok) throw contractError('Invalid peer exchange', code)
}

const createHello = (peerId, issuedAt) => contractHello(peerId, issuedAt)

const checkHello = (hello, local, remote) => {
  validateHelloTime(hello, Date.now())
  expect(hello.peerId === remote, 'untrusted_peer')
  const result = negotiate(local, hello)
  requireNegotiatedProtocol(PROTOCOL, result)
  return result
}

const weight = item => 1 + Number(Boolean(item.receipt || item.intent))

// Companions are the original contracts, never replacements for their source
// command or outcome event. Count both against the replay page limits.
const validateDelivery = (item, source, recipient, negotiated) => {
  const { envelope, intent, receipt } = item
  const command = envelope.kind === 'command'
  validateContract(command ? 'command' : 'event', envelope)
  requireNegotiatedProtocol(envelope.protocol, negotiated)
  expect(envelope.issuer.peerId === source && envelope.owner.epoch === 1 &&
    envelope.owner.peerId === (command ? recipient : source), 'wrong_owner')
  const cancellation = command && ['stop', 'cancel'].includes(envelope.type)
  expect(Object.keys(item).every(key => key === 'envelope' || key === 'intent' && cancellation ||
    key === 'receipt' && envelope.type === 'command_outcome'))
  if (cancellation) {
    validateContract('cancellationIntent', intent)
    requireNegotiatedProtocol(intent.protocol, negotiated)
    const scope = envelope.type === 'stop' ? { kind: 'run', runId: envelope.payload.runId } : envelope.payload.scope
    expect(intent.commandSha256 === contentDigest(envelope) && intent.commandId === envelope.id &&
      intent.issuedAt === envelope.issuedAt && intent.commandExpiresAt === envelope.expiresAt &&
      contentDigest(scope) === contentDigest(intent.scope) &&
      ['issuer', 'owner', 'target'].every(key => contentDigest(intent[key]) === contentDigest(envelope[key])), 'id_conflict')
  }
  if (receipt !== undefined) {
    validateContract('receipt', receipt)
    requireNegotiatedProtocol(receipt.protocol, negotiated)
    expect(receipt.issuerPeerId === recipient && receipt.owner.peerId === source && receipt.owner.epoch === 1 &&
      contentDigest(receipt.target) === contentDigest(envelope.target) &&
      Object.entries(envelope.payload).every(([key, value]) => receipt[key] === value), 'id_conflict')
  }
}

const validatePage = (page, hello, peerId, after) => {
  const negotiated = checkHello(page.hello, hello, peerId)
  expect(page.recipient === hello.peerId && page.after === after && typeof page.more === 'boolean')
  validateSequence(page.through)
  expect(Array.isArray(page.items) && page.items.length <= DEFAULTS.maxReplayPageItems &&
    BigInt(after) + BigInt(page.items.length) === BigInt(page.through) && (!page.more || page.items.length))
  expect(page.items.reduce((count, item) => count + weight(item), 0) <= DEFAULTS.maxReplayPageItems)
  for (const item of page.items) validateDelivery(item, peerId, hello.peerId, negotiated)
}

const acknowledgement = ({ after, through, items }) => ({ after, through, digest: contentDigest(items) })

module.exports = { checkHello, createHello, weight, validateDelivery, validatePage, acknowledgement, expect }
