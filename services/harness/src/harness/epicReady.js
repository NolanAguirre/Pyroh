const { randomUUID } = require('node:crypto')
const kanban = require('./kanban')
const board = require('./epicBoard')
const plans = require('./epicPlan')
const { competing, done, historyFor } = require('./epicContinuation')

const fail = message => { throw Object.assign(new Error(`Epic preparation: ${message}`), { status: 409 }) }

const compactTicket = (ticket, item) => {
  if (!item || ticket.id !== item.id || ticket.title !== item.title || ticket.description !== (item.description || '') ||
      ticket.archived !== Boolean(item.archivedAt)) fail(`prepared card changed: ${ticket.id}`)
  const { id, workspaceId, archived, disposition, reason, dependencies, ownedPaths, excludedPaths, exclusive,
    acceptanceCriteria, requiresVerification, constraints, handoff, external, blockedReason, retryResolution } = ticket
  return { id, contentDigest: plans.cardDigest(item), workspaceId, archived, disposition, reason, dependencies,
    ownedPaths, excludedPaths, exclusive, acceptanceCriteria, requiresVerification, constraints, handoff,
    external, blockedReason, retryResolution }
}

const compactPlan = async (session, epic, plan, signal) => {
  const { boardId, epicId, preparationSessionId, scope, exclusions, constraints, maxConcurrency, pauseBefore,
    pauseAfter, unresolvedQuestions } = plan
  const selected = await kanban.getBoard({ boardId })
  if (selected.externalId && selected.externalId !== session.workspaceId) fail('board belongs to another workspace')
  const current = await kanban.getEpic({ epicId, boardId })
  if (current.id !== epicId || current.boardId !== boardId || !current.epic || current.parentId || current.archivedAt ||
      plans.cardDigest(current) !== plans.cardDigest(epic) || done((await board.columnFor(current)).title)) fail('prepared epic changed or is no longer active')
  const children = new Map(current.tasks.map(item => [item.id, item]))
  if (children.size !== current.tasks.length || children.size !== plan.tickets.filter(ticket => !ticket.external).length) {
    fail('preparation must account for every active and archived child')
  }
  const tickets = []
  for (const ticket of plan.tickets) {
    signal?.throwIfAborted()
    const child = children.get(ticket.id)
    if (ticket.external === Boolean(child) || (child && (child.boardId !== boardId || child.parentId !== epicId))) {
      fail(`prepared card membership changed: ${ticket.id}`)
    }
    const item = child || await kanban.getItem({ itemId: ticket.id })
    tickets.push(compactTicket(ticket, item))
  }
  return { version: 2, boardId, epicId, preparationSessionId, epicDigest: plans.cardDigest(current),
    scope, exclusions, constraints, maxConcurrency, pauseBefore, pauseAfter, unresolvedQuestions,
    blockerResolutions: plan.blockerResolutions, tickets }
}

// Partition the serialized compact plan so even one long handoff or pause list
// can span comments. Measure the escaped JSON including its envelope.
const encode = plan => {
  const payload = JSON.stringify(plan)
  if (plans.PREFIX.length + payload.length <= plans.COMMENT_LIMIT) return { parts: [], body: plans.PREFIX + payload }
  const { version, boardId, epicId, preparationSessionId } = plan
  const identity = { version, boardId, epicId, preparationSessionId }
  const parts = []
  let start = 0
  while (start < payload.length) {
    if (parts.length >= plans.MAX_PARTS) fail('compact plan exceeds the comment budget')
    const wrap = data => plans.PART_PREFIX + JSON.stringify({ ...identity, index: parts.length, data })
    let end = Math.min(start + plans.COMMENT_LIMIT - wrap('').length, payload.length)
    let body
    while (end > start) {
      if (/[\uD800-\uDBFF]/.test(payload[end - 1])) end--
      body = wrap(payload.slice(start, end))
      if (body.length <= plans.COMMENT_LIMIT) break
      end -= Math.min(body.length - plans.COMMENT_LIMIT, Math.ceil((end - start) / 2))
    }
    if (end <= start) fail('oversized plan identity')
    parts.push({ commentId: randomUUID(), body })
    start = end
  }
  const body = plans.PREFIX + JSON.stringify({ ...identity, planDigest: plans.digest(payload),
    partCommentIds: parts.map(part => part.commentId) })
  if (body.length > plans.COMMENT_LIMIT) fail('oversized READY manifest')
  return { parts, body }
}

const saveReady = async ({ session, run, epic, plan, signal }) => {
  const target = /^Epic card ([0-9a-f-]+):/i.exec(run.plugin?.options?.prompt)?.[1]?.toLowerCase()
  const checkRun = () => {
    signal?.throwIfAborted()
    if (!session.id || session.stopRequestedAt || session.epicJob || session.parentRunId || run.endedAt ||
        (target && target !== epic.id) || (run.status && run.status !== 'running') ||
        (run.mode && run.mode !== 'epic') || (run.sessionId && run.sessionId !== session.id)) fail('inactive preparation run')
  }
  checkRun()
  const ready = { status: 'epic_prepared', preparationSessionId: session.id, boardId: epic.boardId,
    epicId: epic.id, preparationCommentId: randomUUID() }
  plans.validateReady(session.id, ready)
  plans.validate(plan, ready)
  const itemId = epic.id
  const compact = await compactPlan(session, epic, plan, signal)
  const { parts, body } = encode(compact)
  const comments = await board.commentsFor(itemId)
  const latest = board.latestPreparation(comments)
  if (latest && Date.parse(latest.createdAt) > run.startedAt) fail('another preparation superseded this run')
  const sameComments = (saved, expected) => saved.length === expected.length && expected.every(({ id, body }, index) =>
    saved[index].id === id && saved[index].body === body)
  if (Array.isArray(epic.comments) && !sameComments(comments, epic.comments)) fail('epic comments changed before save')
  const checkBoard = () => {
    checkRun()
    if (historyFor(itemId, null, epic.boardId).some(competing)) fail('epic execution is still active')
  }
  checkBoard()
  for (const part of parts) {
    checkRun()
    await kanban.addItemComment({ itemId, ...part })
  }
  if (parts.length) {
    checkRun()
    const current = await compactPlan(session, epic, plan, signal)
    if (JSON.stringify(current) !== JSON.stringify(compact)) fail('prepared cards changed during save')
    const saved = await board.commentsFor(itemId)
    const expected = [...comments, ...parts.map(part => ({ id: part.commentId, body: part.body }))]
    if (!sameComments(saved, expected)) fail('epic comments changed during save')
    checkBoard()
  }
  const saved = await kanban.addItemComment({ itemId, commentId: ready.preparationCommentId, body })
  if (saved.id !== ready.preparationCommentId) fail('READY comment identity mismatch')
  return ready
}

module.exports = { saveReady }
