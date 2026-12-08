const { validateContract } = require('../contracts/protocol')
const { copy } = require('./state')

// This allowlist is the public lifecycle/audit projection. Do not spread native
// session/run records or attach command payloads, prompts, answers or errors.
const publicLifecycleMetadata = envelope => {
  validateContract(envelope.kind === 'command' ? 'command' : 'event', envelope)
  return copy({ protocol: envelope.protocol, kind: envelope.kind, id: envelope.id, type: envelope.type,
    correlationId: envelope.correlationId, causationId: envelope.causationId, issuer: envelope.issuer,
    target: envelope.target, owner: envelope.owner, ancestry: envelope.ancestry,
    ...(envelope.protocol.minor === 1 ? { origin: envelope.origin } : {}),
    ...(envelope.kind === 'command' ? { issuedAt: envelope.issuedAt, expiresAt: envelope.expiresAt }
      : { sequence: envelope.sequence, occurredAt: envelope.occurredAt }) })
}

module.exports = { publicLifecycleMetadata }
