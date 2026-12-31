const { UUID, validate } = require('./epicPlan')
const { commentsFor } = require('./epicBoard')
const kanban = require('./kanban')
const { deliberate, reviewPrompt, reviewText, commentBody } = require('./kanbanBlocker')

const fields = new Set(['id', 'workspaceId', 'disposition', 'reason', 'dependencies', 'ownedPaths', 'excludedPaths',
  'exclusive', 'acceptanceCriteria', 'requiresVerification', 'constraints', 'handoff', 'blockedReason', 'retryResolution', 'refreshCard'])

const preparationIndex = async ({ epic, tickets, priorPlan }) => {
  const previous = priorPlan && {
    scope: priorPlan.scope, constraints: priorPlan.constraints, exclusions: priorPlan.exclusions,
    maxConcurrency: priorPlan.maxConcurrency, pauseBefore: priorPlan.pauseBefore, pauseAfter: priorPlan.pauseAfter,
  }
  // Do not send old READY or TICKETS payloads back through the model on a continuation.
  const comments = (await commentsFor(epic.id)).filter(item =>
    !/^EPIC (PREPARATION (READY|TICKETS|PART)|PLAN|WORKER|DONE)(\s|$)/.test(item.body))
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
    if (ticket.blockedReason === null || ticket.disposition !== 'included') delete ticket.blockedReason
    if (ticket.disposition !== 'included') delete ticket.retryResolution
    byId.set(id, ticket)
  }
  const { scope, exclusions, constraints, maxConcurrency, pauseBefore, pauseAfter } = draft
  return { version: 1, boardId: epic.boardId, epicId: epic.id, preparationSessionId: session.id,
    scope, exclusions, constraints, maxConcurrency, pauseBefore, pauseAfter, unresolvedQuestions: [],
    blockerResolutions: draft.blockerResolutions, tickets: [...byId.values()] }
}

// A draft from a read-only batch can contain a hold without an MCP write.
// Review it before READY, while the coordinator can still change the plan.
const reviewHolds = async (plan, options, { reviews, save }, signal, reconsider) => {
  const { session, run } = options
  const replies = []
  const reviewed = new Set(reviews.flatMap(review => review.ids))
  for (const ticket of plan.tickets) {
    if (!ticket.blockedReason || reviewed.has(ticket.id)) continue
    signal.throwIfAborted()
    const comments = await commentsFor(ticket.id)
    if (comments.some(comment => comment.isBlocker && (!comment.blockerResolved || Date.parse(comment.createdAt) >= run.startedAt))) continue
    if (reconsider) {
      replies.push({ id: ticket.id, blocker: ticket.blockedReason.slice(0, 1000) })
      continue
    }
    const item = await kanban.getItem({ itemId: ticket.id })
    if (item.parentId !== plan.epicId || item.boardId !== plan.boardId || item.archivedAt ||
        item.description !== ticket.description || item.title !== ticket.title) throw new Error('Held ticket changed before review')
    const result = await deliberate({
      sessionId: session.id, runId: run.id, workspaceId: session.workspaceId, signal,
      prompt: reviewPrompt(item, JSON.stringify({ blocker: ticket.blockedReason, scope: plan.scope,
        exclusions: plan.exclusions, constraints: [...plan.constraints, ...ticket.constraints], ownedPaths: ticket.ownedPaths })),
    })
    signal.throwIfAborted()
    reviews.push({ epicId: plan.epicId, ids: [item.id], blocker: ticket.blockedReason, ...result })
    save()
    if (result.decision === 'resolve') {
      replies.push({ id: item.id, steps: result.recommendation, reason: result.reason })
    } else {
      const note = reviewText(result)
      await kanban.addItemComment({ itemId: item.id, isBlocker: true,
        body: commentBody(ticket.blockedReason, note), blockerReason: ticket.blockedReason + '\n\n' + note })
    }
  }
  if (!replies.length) return
  const instruction = reconsider
    ? 'Before referring these draft holds, inspect the relevant contracts, callers, handoffs and saved decisions. Apply a narrow in-scope planning fix yourself when the evidence settles it. Do not guess, override a hold or assume a prerequisite landed. Leave unresolved holds for Council.'
    : 'Council reviewed these holds. Reconcile the suggested steps within scope. Leave any remaining uncertainty blocked. Do not repeat the review.'
  return instruction + ' Return the complete epic_plan again. Use blockedReason:null and include a blockerResolutions entry for each cleared hold. Preserve all earlier decisions.\n' + JSON.stringify(replies)
}

const prepare = async options => {
  const { session, run, signal } = options
  const batches = await require('./epicBatches').prepareBatches(options)
  const index = await preparationIndex(batches)
  const holds = new Set(batches.tickets.filter(ticket => ticket.blockedReason).map(ticket => ticket.id))
  let reconsider = true
  let requestedRecord = false
  let accepted
  const reviewPlan = async (raw, interrupt, blockers) => {
    accepted = null
    let draft
    try { draft = JSON.parse(raw) } catch { return }
    if (draft?.status !== 'epic_plan') return
    const plan = await mergePlan(batches, session, draft)
    validate(plan, { boardId: batches.epic.boardId, epicId: batches.epic.id, preparationSessionId: session.id })
    for (const id of blockers.candidates) holds.add(id)
    for (const review of blockers.reviews) {
      for (const id of review.ids) {
        holds.add(id)
        if (['resolve', 'answered'].includes(review.decision)) continue
        const ticket = plan.tickets.find(item => item.id === id)
        if (!ticket || (ticket.disposition === 'included' && !ticket.blockedReason)) {
          throw new Error('Unresolved blocker must stay on hold: ' + id)
        }
      }
    }
    for (const ticket of plan.tickets) {
      if (ticket.blockedReason) holds.add(ticket.id)
    }
    const recorded = new Set(plan.blockerResolutions?.map(entry => entry.id))
    const missing = plan.tickets.filter(ticket => ticket.disposition === 'included' && !ticket.blockedReason &&
      (holds.has(ticket.id) || ticket.retryResolution) && !recorded.has(ticket.id)).map(ticket => ticket.id)
    if (holds.has(plan.epicId) && !recorded.has(plan.epicId)) missing.push(plan.epicId)
    if (missing.length) {
      if (requestedRecord) throw new Error('Missing epic blocker decisions: ' + missing.join(', '))
      requestedRecord = true
      return 'Return the complete epic_plan with blockerResolutions [{id,blocker,decision,evidence}] for these cleared holds or retries. Record what changed and why, not just advice. Keep unresolved work blocked: ' + missing.join(', ')
    }
    try {
      const reply = await reviewHolds(plan, options, blockers, AbortSignal.any([signal, interrupt]), reconsider)
      reconsider = false
      if (!reply && !interrupt.aborted && !signal.aborted) accepted = { raw, plan }
      return reply
    } catch (error) {
      if (!interrupt.aborted && !signal.aborted) throw error
    }
  }
  const finish = async raw => {
    if (!accepted || raw !== accepted.raw) {
      let draft
      try { draft = JSON.parse(raw) } catch { return raw }
      if (['epic_prepared', 'epic_plan'].includes(draft?.status)) throw new Error('Missing reviewed preparation plan')
      return raw
    }
    signal.throwIfAborted()
    const ready = await require('./epicReady').saveReady({ session, run, signal, epic: batches.epic, plan: accepted.plan })
    return JSON.stringify(ready)
  }
  return { index, reviewPlan, finish }
}

module.exports = { prepare }
