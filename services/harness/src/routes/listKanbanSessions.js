const executions = require('../harness/epicExecutionStore')
const sessionIndex = require('../store/sessionIndex')

// New launches carry their own links. Only read the older mode records once
// per server process and retain just the session and card IDs.
const historicalLinks = () => {
  const links = new Map()
  const add = (sessionId, cardId) => {
    if (!sessionId || !cardId) return
    if (!links.has(sessionId)) links.set(sessionId, [])
    links.get(sessionId).push(cardId)
  }
  for (const receipt of executions.preparations()) {
    if (receipt) add(receipt.sessionId, receipt.epicId)
  }
  for (const execution of executions.list()) {
    add(execution.sourceSessionId || execution.ready?.preparationSessionId, execution.ready?.epicId)
    for (const [ticketId, job] of Object.entries(execution.jobs || {})) {
      for (const attempt of job.attempts || []) add(attempt.sessionId, ticketId)
    }
  }
  return links
}

let historical
const listKanbanSessions = async (_req, res) => {
  await sessionIndex.whenReady()
  historical ??= historicalLinks()
  res.set('Cache-Control', 'no-store').json({ sessions: sessionIndex.kanbanSessions(historical) })
}

module.exports = listKanbanSessions
