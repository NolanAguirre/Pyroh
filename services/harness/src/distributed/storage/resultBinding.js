const { demand, same, keyOf } = require('./state')

// Completion is a child event. Its acknowledgement is a parent event,
// so the original spawn runs in the opposite direction on both peers.
const resultCommand = (state, event, issuer, direction) => {
  const { child, parent, resultId } = event.payload
  const ack = event.type === 'parent_delivery'
  const sending = direction === 'inbound'
  const expected = ack ? (sending ? 'outbound' : 'inbound') : direction
  demand(parent && (ack ? child.peerId : parent.peerId) === issuer &&
    (sending ? event.owner.peerId === state.peerId : event.owner.peerId !== state.peerId),
    'Invalid parent routing', 'wrong_owner')
  const entry = Object.values(state.commands).find(item => item.direction === expected && item.command.type === 'spawn' &&
    item.command.target.sessionId === child.sessionId && same(item.command.issuer, parent))
  const command = entry?.command
  demand(command && command.owner.peerId === child.peerId && command.owner.epoch === 1 &&
    command.target.workspaceId === child.workspaceId && same(command.ancestry.parent, parent) &&
    same(event.issuer, ack ? parent : child), 'Result assignment changed', 'wrong_owner')
  if (ack) {
    const result = state.results[resultId]
    const completion = sending ? state.inbox[event.causationId]?.event :
      state.outbox['event:' + child.peerId + ':' + event.causationId]?.envelope
    demand(child.peerId === issuer && completion?.type === 'completion' && completion.payload.resultId === resultId &&
      same(completion.payload.child, child) && same(completion.payload.parent, parent) &&
      result && same(result.result, completion.payload) && event.correlationId === command.correlationId &&
      same(event.ancestry.root, command.ancestry.root) &&
      same(event.ancestry.ancestors, command.ancestry.ancestors.slice(0, -1)),
    'Acknowledgement does not match completion', 'id_conflict')
  } else {
    demand(keyOf(event) === keyOf(command) && event.target.workspaceAlias === command.target.workspaceAlias &&
      same(event.ancestry, command.ancestry) && event.payload.dontReturn === command.payload.dontReturn &&
      event.causationId === command.id && event.correlationId === command.correlationId &&
      event.payload.content?.sourcePeerId === child.peerId && event.payload.content.visibility === 'private' &&
      (!event.syncBoundary || same(event.syncBoundary.manifest, event.payload.content)),
    'Completion does not match spawn', 'id_conflict')
    const run = command.payload.runId === child.runId ? entry : Object.values(state.commands).find(item =>
      item.direction === direction && item.command.type === 'follow_up' && keyOf(item.command) === keyOf(command) &&
      item.command.payload.runId === child.runId && same(item.command.issuer, parent))
    demand(run?.receipt.outcome === 'applied' && run.receipt.effectRunId === child.runId &&
      entry.receipt.outcome === 'applied' && entry.receipt.effectRunId === command.payload.runId,
    'Unknown result run', 'id_conflict')
    const previous = state.results[resultId]
    demand(!previous || same(previous.result, event.payload), 'Conflicting result identity', 'id_conflict')
  }
  return entry
}

module.exports = { resultCommand }
