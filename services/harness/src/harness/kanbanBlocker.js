const pluginRuntime = require('./pluginRuntime')

// The caller owns the ticket, the continuation and any user interaction.
const deliberate = async ({ sessionId, runId, workspaceId, signal, prompt }) => {
  try {
    signal.throwIfAborted()
    const result = await pluginRuntime.invokeInWorkspace(workspaceId, 'council', 'deliberateKanbanBlocker', {
      sourceSessionId: sessionId, sourceRunId: runId, signal, prompt,
    })
    signal.throwIfAborted()
    if (result.decision === 'hold') {
      return { decision: 'hold', councilId: result.councilId, reason: 'The council could not agree on a valid proposal.' }
    }
    const { councilId, ...proposal } = result
    const decision = require('../plugins/council/epicBlocker').parseDecision(JSON.stringify(proposal))
    return { councilId, ...decision }
  } catch {
    // Provider and runtime errors can contain information unsuitable for a card.
    if (signal?.aborted) return { decision: 'hold', reason: 'Blocker review was interrupted.' }
    return { decision: 'hold', reason: 'Council review failed or was unavailable. User input is needed.' }
  }
}

module.exports = { deliberate }
