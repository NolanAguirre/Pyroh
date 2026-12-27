const { UUID } = require('./epicPlan')
const { commentsFor } = require('./epicBoard')
const kanban = require('./kanban')

const fields = new Set(['id', 'workspaceId', 'disposition', 'reason', 'dependencies', 'ownedPaths', 'excludedPaths',
  'exclusive', 'acceptanceCriteria', 'requiresVerification', 'constraints', 'handoff', 'blockedReason', 'retryResolution', 'refreshCard'])

const preparationIndex = async ({ epic, tickets, priorPlan }) => {
  const previous = priorPlan && {
    scope: priorPlan.scope, constraints: priorPlan.constraints, exclusions: priorPlan.exclusions,
    maxConcurrency: priorPlan.maxConcurrency, pauseBefore: priorPlan.pauseBefore, pauseAfter: priorPlan.pauseAfter,
  }
  // Do not send old READY or TICKETS payloads back through the model on a continuation.
  const comments = (await commentsFor(epic.id)).filter(item =>
    !/^EPIC (PREPARATION (READY|TICKETS)|PLAN|WORKER|DONE)(\s|$)/.test(item.body))
  const decisions = []
  let remaining = 12000
  for (const comment of comments.reverse()) {
    if (remaining < 1) break
    decisions.unshift({ id: comment.id, body: comment.body.slice(0, remaining) })
    remaining -= comment.body.length
  }
  const index = tickets.map(ticket => ({
    id: ticket.id, title: ticket.title.slice(0, 120), disposition: ticket.disposition,
    archived: ticket.archived || undefined, external: ticket.external || undefined,
    workspaceId: ticket.workspaceId, dependencies: ticket.dependencies.length ? ticket.dependencies : undefined,
    blockedReason: ticket.blockedReason?.slice(0, 400), exclusive: ticket.exclusive || undefined,
  }))
  return JSON.stringify({ epicId: epic.id, boardId: epic.boardId, previous, decisions,
    commentsTruncated: remaining < 0 || decisions.length < comments.length, tickets: index })
}

const mergePlan = async ({ epic, tickets }, session, draft) => {
  if (draft.epicId !== epic.id || !Array.isArray(draft.changes) || draft.changes.length > 500) {
    throw new Error('Expected changes for the launch epic only')
  }
  const byId = new Map(tickets.map(ticket => [ticket.id, ticket]))
  const seen = new Set()
  for (const change of draft.changes) {
    if (typeof change?.id !== 'string' || !UUID.test(change.id) || change.id === epic.id || seen.has(change.id) ||
        Object.keys(change).some(key => !fields.has(key))) throw new Error('Invalid or repeated epic ticket change')
    const { id, refreshCard, ...updates } = change
    seen.add(id)
    const original = byId.get(id)
    const ticket = { ...original, id, ...updates }
    if (!original || refreshCard === true) {
      const item = await kanban.getItem({ itemId: id })
      const external = item.boardId !== epic.boardId || item.parentId !== epic.id
      if (original && original.external !== external) throw new Error('Prepared ticket changed scope: ' + id)
      Object.assign(ticket, { title: item.title, description: item.description || '', archived: Boolean(item.archivedAt), external })
    }
    if (ticket.blockedReason === null || ticket.retryResolution || ticket.disposition !== 'included') delete ticket.blockedReason
    if (ticket.disposition !== 'included') delete ticket.retryResolution
    byId.set(id, ticket)
  }
  const { scope, exclusions, constraints, maxConcurrency, pauseBefore, pauseAfter } = draft
  return { version: 1, boardId: epic.boardId, epicId: epic.id, preparationSessionId: session.id,
    scope, exclusions, constraints, maxConcurrency, pauseBefore, pauseAfter, unresolvedQuestions: [], tickets: [...byId.values()] }
}

module.exports = { preparationIndex, mergePlan }
