const crypto = require('crypto')

const MAX_AGE = 24 * 60 * 60 * 1000

const capture = (previous, next) => {
  const now = Date.now()
  const events = (previous?.pushIdleEvents || []).filter(event => event.at > now - MAX_AGE)
  const lastRunId = previous?.pushIdleRunId || null
  const completion = next.pushCompletionRunId
  const eligible = previous && ['running', 'awaiting_input', 'subagent'].includes(previous.status) &&
    next.status === 'idle' && completion && completion !== lastRunId && !next.internalRole
  if (eligible) {
    events.push({
      id: crypto.createHash('sha256').update(`${next.id}:${completion}`).digest('hex'),
      at: now,
      sessionId: next.id,
      workspaceId: next.workspaceId,
      name: String(next.name || 'Harness agent').slice(0, 120),
    })
  }
  return {
    ...next,
    // A new run, failure, or stop cannot reuse an earlier successful completion.
    pushCompletionRunId: ['idle', 'subagent'].includes(next.status) ? completion || null : null,
    pushIdleRunId: eligible ? completion : lastRunId,
    pushIdleEvents: events.slice(-256),
  }
}

module.exports = { capture, MAX_AGE }
