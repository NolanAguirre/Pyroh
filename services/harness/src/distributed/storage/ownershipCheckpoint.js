const { HANDOFF_PROTOCOL, TERMINAL_OUTCOMES, OUTCOME_TRANSITIONS, contentDigest, validateContract,
  commandKey, resultDeliveryKey, ownershipRecordKey } = require('../contracts')
const { demand, copy, same, keyOf, cursorOf, cursorKey } = require('./state')

const select = (records, predicate) => Object.fromEntries(Object.entries(records || {}).filter(([key, value]) => predicate(value, key)))
const checkpointTables = (state, sessionId) => {
  const belongs = envelope => envelope.target.sessionId === sessionId || envelope.issuer?.sessionId === sessionId
  const aggregates = select(state.aggregates, item => item.target.sessionId === sessionId)
  const events = select(state.events, item => item.target.sessionId === sessionId)
  const cursors = select(state.cursors, item => item.sessionId === sessionId)
  const snapshots = select(state.snapshots, item => item.ref.cursor.sessionId === sessionId)
  const keys = new Set([...Object.keys(aggregates), ...Object.keys(events), ...Object.keys(cursors),
    ...Object.values(snapshots).map(item => cursorKey(item.ref.cursor))])
  const commands = select(state.commands, item => belongs(item.command))
  const commandTombstones = select(state.commandTombstones, item => item.sessionId === sessionId || item.issuerSessionId === sessionId)
  const deliveries = select(state.deliveries, item => item.result.parent?.sessionId === sessionId || item.result.child.sessionId === sessionId)
  const logicalKeys = new Set([...Object.keys(commands), ...Object.keys(commandTombstones), ...Object.keys(deliveries)])
  const locations = Object.values(aggregates).map(item => item.target)
  return {
    aggregates, commands, commandTombstones, events, cursors, snapshots, deliveries,
    inbox: select(state.inbox, item => belongs(item.event)),
    outbox: select(state.outbox, item => belongs(item.envelope)),
    floors: select(state.floors, (item, key) => keys.has(key)),
    commandFloors: select(state.commandFloors, item => locations.some(location =>
      location.peerId === item.ownerPeerId && location.workspaceId === item.workspaceId)),
    cancellations: select(state.cancellations, item => item.intent.target.sessionId === sessionId),
    results: select(state.results, item => item.result.child.sessionId === sessionId || item.result.parent?.sessionId === sessionId),
    nativeEvents: select(state.nativeEvents, item => keys.has(item.aggregate)),
    reservations: select(state.reservations, (value, key) => logicalKeys.has(value) || key.startsWith(`run:${sessionId}:`)),
  }
}

const assertDrained = (state, sessionId) => {
  demand(!Object.values(state.aggregates).some(item => item.target.sessionId === sessionId && item.activeEffect),
    'Handoff has a reserved or unresolved native effect', 'execution_uncertain')
  demand(!Object.values(state.commands).some(item => item.command.target.sessionId === sessionId &&
    item.effectIntent && !['completed', 'cancelled'].includes(item.effectIntent.state)),
  'Reconcile every recorded native effect before release', 'execution_uncertain')
}

const makeOwnershipCheckpoint = (state, ownership) => {
  demand(ownership?.phase === 'quiescing', 'Checkpoint requires quiescing ownership', 'owner_busy')
  assertDrained(state, ownership.sessionId)
  const target = { peerId: ownership.current.peerId, workspaceId: ownership.current.workspaceId, sessionId: ownership.sessionId }
  const owner = { peerId: ownership.current.peerId, epoch: ownership.current.epoch }
  const key = keyOf({ target, owner })
  demand(state.aggregates[key], 'Canonical owner has no application aggregate', 'stale_state')
  const history = Object.values(state.ownershipHandoffs).filter(item => item.release?.statement.sessionId === ownership.sessionId && item.acceptance)
    .sort((a, b) => a.release.statement.from.epoch - b.release.statement.from.epoch)
    .map(item => ({ release: item.release, acceptance: item.acceptance }))
  return copy({ version: 1, kind: 'ownership_checkpoint', ownership,
    cursor: cursorOf({ target, owner }, state.events[key]?.sequence || '0'), history,
    tables: checkpointTables(state, ownership.sessionId) })
}

const validateOwnershipCheckpoint = (payload, release) => {
  const source = release.statement
  demand(payload?.version === 1 && payload.kind === 'ownership_checkpoint', 'Invalid ownership checkpoint', 'content_invalid')
  validateContract('ownershipState', payload.ownership)
  const ownership = payload.ownership
  demand(ownership.phase === 'quiescing' && ownership.sessionId === source.sessionId &&
    ownership.revision === source.expectedRevision && same(ownership.current, source.from) &&
    same(ownership.origin, source.origin) && same(ownership.ancestry, source.ancestry) &&
    ownership.predecessorReleaseSha256 === source.predecessorReleaseSha256 &&
    ownership.handoff.handoffId === source.handoffId && same(payload.cursor, source.finalCursor),
  'Checkpoint does not match the signed release', 'id_conflict')
  demand(payload.tables && same(checkpointTables(payload.tables, source.sessionId), payload.tables),
    'Checkpoint contains unrelated or missing storage tables', 'content_invalid')
  assertDrained(payload.tables, source.sessionId)
  const aggregate = payload.tables.aggregates[cursorKey(source.finalCursor)]
  demand(aggregate && same(aggregate.owner, { peerId: source.from.peerId, epoch: source.from.epoch }) &&
    aggregate.target.workspaceId === source.from.workspaceId && same(aggregate.ancestry, source.ancestry),
  'Checkpoint application aggregate is missing or changed', 'content_invalid')
  demand((payload.tables.events[cursorKey(source.finalCursor)]?.sequence || '0') === source.finalCursor.sequence,
    'Checkpoint final cursor is not its journal head', 'sequence_gap')
  for (const [key, entry] of Object.entries(payload.tables.commands)) {
    validateContract('command', entry.command)
    validateContract('receipt', entry.receipt)
    demand(key === commandKey(entry.command) && entry.receipt.commandSha256 === contentDigest(entry.command), 'Checkpoint command changed', 'id_conflict')
  }
  for (const [key, item] of Object.entries(payload.tables.deliveries)) {
    validateContract('result', item.result)
    demand([resultDeliveryKey(item.result), resultDeliveryKey(item.result, HANDOFF_PROTOCOL)].includes(key) &&
      item.resultSha256 === contentDigest(item.result), 'Checkpoint delivery changed', 'id_conflict')
  }
  return payload
}

const mergeReceipt = (previous, incoming) => {
  demand(previous.commandSha256 === incoming.commandSha256 && same(previous.owner, incoming.owner) && same(previous.target, incoming.target),
    'Imported command receipt identity changed', 'id_conflict')
  if (TERMINAL_OUTCOMES.includes(previous.outcome)) {
    demand(same(previous, incoming), 'Imported receipt conflicts with a terminal receipt', 'id_conflict')
    return copy(previous)
  }
  demand(previous.outcome === incoming.outcome || OUTCOME_TRANSITIONS[previous.outcome].includes(incoming.outcome) ||
    TERMINAL_OUTCOMES.includes(incoming.outcome), 'Imported receipt moved backwards', 'stale_state')
  return copy(incoming)
}

// Merge transport progress without weakening accepted effects. Divergent
// execution evidence still requires explicit reconciliation before activation.
const mergeOwnershipCheckpoint = (state, payload) => {
  for (const [table, records] of Object.entries(payload.tables)) {
    state[table] ||= {}
    for (const [key, record] of Object.entries(records)) {
      demand(!['__proto__', 'constructor', 'prototype'].includes(key), 'Invalid checkpoint key', 'content_invalid')
      const previous = state[table][key]
      if (!previous) {
        const tombstone = table === 'commands' && state.commandTombstones[key]
        if (tombstone) mergeReceipt(tombstone.receipt, record.receipt)
        else state[table][key] = copy(record)
      } else if (same(previous, record)) continue
      else if (table === 'commandFloors' || table === 'floors' || table === 'cursors') {
        const field = table === 'floors' ? 'sequence' : 'issuedThrough'
        const sequenceField = table === 'cursors' ? 'sequence' : field
        if (BigInt(record[sequenceField]) > BigInt(previous[sequenceField])) state[table][key] = copy(record)
      } else if (table === 'aggregates' && key === cursorKey(payload.cursor) && record.owner.peerId !== state.peerId) {
        demand(same(previous.owner, record.owner) && same(previous.ancestry, record.ancestry) &&
          previous.target.workspaceId === record.target.workspaceId && !previous.activeEffect &&
          BigInt(state.cursors[key]?.sequence || '0') <= BigInt(payload.cursor.sequence),
        'Imported application state conflicts with local authority', 'id_conflict')
        state.aggregates[key] = copy(record)
      } else if (table === 'commands') {
        demand(same(previous.command, record.command) && (!previous.effectIntent || same(previous.effectIntent, record.effectIntent)),
          'Imported command conflicts with a local effect', 'id_conflict')
        const receipt = mergeReceipt(previous.receipt, record.receipt)
        // Local outbound tickets/recipients remain local. Imported old-owner
        // tickets can never dispatch because their ownership epoch is fenced.
        state.commands[key] = { ...copy(record), ...previous, receipt,
          effectIntent: copy(previous.effectIntent || record.effectIntent),
          terminalAt: record.terminalAt || previous.terminalAt,
          acknowledgedBy: [...new Set([...previous.acknowledgedBy, ...record.acknowledgedBy])] }
      } else if (table === 'commandTombstones') {
        mergeReceipt(previous.receipt, record.receipt)
      } else if (table === 'cancellations') {
        demand(same(previous.intent, record.intent) && (!previous.clearedBy || !record.clearedBy || previous.clearedBy === record.clearedBy),
          'Imported cancellation conflicts with a local gate', 'id_conflict')
        previous.clearedBy ||= record.clearedBy
      } else if (table === 'outbox') {
        demand(same(previous.envelope, record.envelope) && same(previous.recipients, record.recipients), 'Imported outbox identity conflict', 'id_conflict')
        previous.transportReceipts = { ...copy(record.transportReceipts), ...previous.transportReceipts }
        previous.applicationReceipts = { ...copy(record.applicationReceipts), ...previous.applicationReceipts }
      } else if (table === 'events') {
        demand(same(previous.target, record.target) && same(previous.owner, record.owner) &&
          same(previous.ancestry, record.ancestry) && previous.sequence === record.sequence,
        'Imported journal changed a retained stream', 'id_conflict')
        for (const incoming of record.records) {
          const retained = previous.records.find(item => item.event.sequence === incoming.event.sequence)
          if (retained) {
            demand(retained.sha256 === incoming.sha256 && same(retained.event, incoming.event) &&
              same(retained.recipients, incoming.recipients), 'Imported journal sequence conflict', 'id_conflict')
            retained.acknowledgedBy = [...new Set([...retained.acknowledgedBy, ...incoming.acknowledgedBy])]
          } else previous.records.push(copy(incoming))
        }
        previous.records.sort((a, b) => BigInt(a.event.sequence) < BigInt(b.event.sequence) ? -1 : 1)
      } else if (table === 'inbox') {
        demand(previous.sha256 === record.sha256 && same(previous.event, record.event), 'Imported inbox identity conflict', 'id_conflict')
        previous.appliedAt ||= record.appliedAt
      } else if (table === 'snapshots') {
        demand(previous.sha256 === record.sha256 && same(previous.ref, record.ref), 'Imported snapshot identity conflict', 'id_conflict')
      } else if (table === 'results') {
        demand(previous.sha256 === record.sha256 && same(previous.result, record.result), 'Imported terminal result conflict', 'id_conflict')
      } else if (table === 'deliveries') {
        demand(previous.resultSha256 === record.resultSha256 && previous.continuationRunId === record.continuationRunId &&
          (previous.state === 'pending' || previous.state === record.state) &&
          (!previous.effectKey || !record.effectKey || previous.effectKey === record.effectKey),
        'Imported result delivery conflicts with a continuation', 'id_conflict')
        state.deliveries[key] = copy(record)
      } else {
        demand(false, `Checkpoint conflicts with retained ${table}`, 'id_conflict')
      }
    }
  }
  for (const item of payload.history) {
    const key = ownershipRecordKey(item.release.statement)
    const previous = state.ownershipHandoffs[key]
    demand(!previous?.release || same(previous.release, item.release), 'Historical release conflict', 'id_conflict')
    demand(!previous?.acceptance || same(previous.acceptance, item.acceptance), 'Historical acceptance conflict', 'id_conflict')
    state.ownershipHandoffs[key] = { ...previous, ...copy(item) }
  }
}

module.exports = { assertDrained, makeOwnershipCheckpoint, validateOwnershipCheckpoint, mergeOwnershipCheckpoint }
