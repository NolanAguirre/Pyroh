const path = require('node:path')
const paths = require('../paths')
const { readJson } = require('../jsonFile')
const { RUN, SESSION, matches, names, storagePath } = require('./layout')

// createRun commits a lifecycle event and a delivery receipt before launch.
// Either can survive a failed spawn. The daemon stamps pid at provider start.
const started = run => Boolean(run && (run.pid || run.providerRunId || run.usage || run.status === 'completed'))

// delegationDelivery persists result IDs as "<spawning run>:<child key>".
// All results in an automatic turn must trace to the same spawning turn.
const deliverySource = run => {
  const request = run?.queuedMessage
  if (request?.mcpIncludes?.length && matches(request.mcpSourceRunId, RUN)) return request.mcpSourceRunId
  const receipt = run?.delegationDelivery
  const ids = receipt?.resultIds
  if (!receipt?.batchId || !Array.isArray(ids) || !ids.length ||
      !['results', 'completion'].includes(receipt.returnMode ?? 'results')) return null
  const source = typeof ids[0] === 'string' && ids[0].split(':', 1)[0]
  if (!matches(source, RUN) || !ids.every(id => typeof id === 'string' &&
      id.startsWith(source + ':') && id.length > source.length + 1)) return null
  return source
}

const sessionTurns = (workspaceId, sessionId, writeDir) => {
  if (!matches(sessionId, SESSION)) throw new Error('Invalid member session')
  const file = (...parts) => storagePath(writeDir, path.join(paths.sessionsDir(workspaceId, writeDir), sessionId, ...parts))
  const session = readJson(file('session.json'))
  if (!session || session.id !== sessionId || session.workspaceId !== workspaceId) return []
  const turns = []
  for (const name of names(file('runs'))) {
    if (!name.endsWith('.json') || !RUN.test(name.slice(0, -5))) continue
    const run = readJson(file('runs', name))
    if (!run || run.id !== name.slice(0, -5) || run.sessionId !== sessionId ||
        (run.workspaceId && run.workspaceId !== workspaceId) || run.inherited || run.localCommand || run.workflow) continue
    const events = run.lifecycleEvents || []
    if (events.length && !events.some(({ type, event }) => type === 'started' &&
        event?.sessionId === sessionId && event.runId === run.id &&
        (!event.workspaceId || event.workspaceId === workspaceId) && (!event.mode || event.mode === run.mode))) continue
    turns.push(run)
  }
  return turns
}

// Follow receipt edges, never a suffix of the session. A later user message
// and deliveries from that message cannot extend the original contribution.
const turnChain = (turns, runId) => {
  const root = turns.find(turn => turn.id === runId)
  if (!root) return []
  const children = new Map()
  for (const turn of turns) {
    if (turn.mode !== root.mode || turn.sessionId !== root.sessionId) continue
    const parent = deliverySource(turn)
    if (!parent) continue
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent).push(turn)
  }
  const seen = new Set([runId])
  const chain = [root]
  for (const parent of chain) {
    if (!started(parent)) continue
    for (const child of children.get(parent.id) || []) {
      if (seen.has(child.id)) continue
      seen.add(child.id)
      chain.push(child)
    }
  }
  return chain
}

module.exports = { started, deliverySource, sessionTurns, turnChain }
