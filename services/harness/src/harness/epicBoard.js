const { createHash } = require('node:crypto')
const config = require('../config')
const kanban = require('./kanban')
const plans = require('./epicPlan')
const executions = require('./epicExecutionStore')
const continuation = require('./epicContinuation')
const sessions = require('../store/sessionStore')
const locks = require('../store/sessionLock')
const paths = require('../store/paths')
const { readJson } = require('../store/jsonFile')

const digest = value => createHash('sha256').update(value).digest('hex')
const fail = message => { throw new Error(message) }
const allPages = async (read, args) => {
  const items = []
  let next = {}
  const seen = new Set()
  while (next !== null) {
    const key = JSON.stringify(next)
    if (seen.has(key)) fail('Kanban pagination repeated a cursor')
    seen.add(key)
    const page = await read({ ...args, limit: 100, ...next })
    if (!Array.isArray(page.items) || page.next === undefined) fail('Invalid Kanban page')
    items.push(...page.items)
    next = page.next
  }
  return items
}
const commentsFor = itemId => allPages(kanban.listItemComments, { itemId })
const statusColumns = async boardId => {
  const columns = await allPages(kanban.listColumns, { boardId })
  const progress = columns.find(column => /^in progress$/i.test(column.title.trim())) ||
    columns.find(column => continuation.inProgress(column.title))
  const done = columns.find(column => /^done$/i.test(column.title.trim())) ||
    columns.find(column => continuation.done(column.title))
  return { columns, progress, done }
}
const childrenFor = async (boardId, epicId) => {
  const active = await allPages(kanban.listItems, { boardId, parentId: epicId, archived: 'active' })
  const archived = await allPages(kanban.listItems, { boardId, parentId: epicId, archived: 'archived' })
  const children = [...active, ...archived]
  if (new Set(children.map(item => item.id)).size !== children.length) fail('Board changed while listing epic children')
  return children
}
const columnFor = async (item, cache = new Map()) => {
  if (!cache.has(item.boardId)) cache.set(item.boardId, await allPages(kanban.listColumns, { boardId: item.boardId }))
  const column = cache.get(item.boardId).find(candidate => candidate.id === item.columnId)
  if (!column) fail(`Cannot resolve current column for card ${item.id}`)
  return column
}
const snapshotItem = (item, column) => ({ id: item.id, boardId: item.boardId, title: item.title, description: item.description || '',
  archived: Boolean(item.archivedAt), parentId: item.parentId, epic: item.epic, columnId: item.columnId, columnTitle: column.title })
const stale = message => { throw Object.assign(new Error(message), { stale: true }) }
const assertItem = (item, column, snapshot) => {
  if (JSON.stringify(snapshotItem(item, column)) !== JSON.stringify(snapshot)) {
    stale(`Prepared card or column changed: ${item.id} (now in ${column.title}). Prepare again before launching work.`)
  }
}
const assertTicket = (execution, item, column) => {
  const snapshot = execution.snapshot.tickets[item.id]
  const job = execution.jobs[item.id]
  const key = job.state === 'completed' ? 'completed' : `progress:${job.attempts.at(-1)?.number}`
  const receipt = execution.boardReceipts[`move:${item.id}:${key}`]
  if (receipt && !receipt.done && receipt.columnId === column.id && receipt.columnTitle === column.title) {
    const moved = { ...snapshot, columnId: column.id, columnTitle: column.title }
    assertItem(item, column, moved)
    execution.snapshot.tickets[item.id] = moved
    receipt.done = true
    executions.save(execution)
  } else assertItem(item, column, snapshot)
}
const latestPreparation = comments => comments.filter(item => /^EPIC PREPARATION (READY|BLOCKED)(\s|$)/.test(item.body)).at(-1)
const commentSnapshot = comments => Object.fromEntries(comments.map(item => [item.id, digest(item.body)]))
const openGeneratedBlocker = comment => comment.isBlocker && !comment.blockerResolved && comment.blockerExecutionId

const readPlan = (comments, ready) => {
  const comment = comments.find(item => item.id === ready.preparationCommentId)
  if (!comment || latestPreparation(comments)?.id !== comment.id) fail('READY is missing or superseded by another preparation')
  if (!comment.body.startsWith(plans.PREFIX)) fail('Preparation is not a machine-readable READY plan')
  let plan
  try { plan = JSON.parse(comment.body.slice(plans.PREFIX.length)) } catch { fail('Invalid READY JSON') }
  if (plan.ticketCommentIds !== undefined) {
    if (!Array.isArray(plan.ticketCommentIds) || plan.ticketCommentIds.length > 100 || new Set(plan.ticketCommentIds).size !== plan.ticketCommentIds.length ||
        !Array.isArray(plan.tickets)) fail('Invalid ticket plan comment references')
    for (const id of plan.ticketCommentIds) {
      const chunk = comments.find(item => item.id === id)
      const prefix = 'EPIC PREPARATION TICKETS\n'
      if (!chunk || !chunk.body.startsWith(prefix) || chunk.createdAt > comment.createdAt) fail('Missing or stale ticket plan comment')
      let value
      try { value = JSON.parse(chunk.body.slice(prefix.length)) } catch { fail('Invalid ticket plan JSON') }
      if (value.version !== 1 || value.boardId !== ready.boardId || value.epicId !== ready.epicId ||
          value.preparationSessionId !== ready.preparationSessionId || !Array.isArray(value.tickets)) fail('Ticket plan identity mismatch')
      plan.tickets.push(...value.tickets)
    }
  }
  return { plan: plans.parse(`${plans.PREFIX}${JSON.stringify(plan)}`, ready), comment }
}

const checkWorkers = (comments, itemId) => {
  let attempts = 0
  let partial = ''
  let completed = null
  let completedWorkspaceId
  for (const [index, comment] of comments.entries()) {
    if (!/^EPIC (WORKER|DONE|BLOCKED)(\s|$)/.test(comment.body)) continue
    let structured
    try { structured = JSON.parse(comment.body.slice(comment.body.indexOf('\n') + 1)) } catch {}
    if (comment.body.startsWith('EPIC DONE')) {
      const result = structured?.handoff
      if (structured?.ticketId === itemId && structured.state === 'completed' && result?.status === 'epic_ticket_result' &&
          result.outcome === 'completed' && result.ticketId === itemId && result.executionId === structured.executionId &&
          plans.UUID.test(result.executionId) && result.attempt === structured.attempt && [1, 2].includes(result.attempt) &&
          typeof result.handoff === 'string' && result.handoff.trim()) {
        completed = result
        completedWorkspaceId = structured.workspaceId
      }
      continue
    }
    const blocked = comment.body.startsWith('EPIC BLOCKED')
    if (blocked && (structured?.ticketId !== itemId || ![1, 2].includes(structured.attempt))) continue
    if (structured?.executionId) {
      const prior = executions.get(structured.executionId)
      if (prior) {
        if (!structured.ticketId && prior.ready.epicId === itemId) continue
        if (structured.ticketId !== itemId) fail(`Worker identity does not match card ${itemId}`)
        const job = prior.jobs[structured.ticketId]
        if (!job || continuation.active(job)) fail(`Earlier durable ticket execution is still active or unresolved: ${itemId}`)
        if (job.state === 'completed') {
          completed = job.handoff || job.attempts.at(-1)?.handoff
          completedWorkspaceId = job.handoffWorkspaceId ?? job.workspaceId ?? prior.workspaceId
        }
        attempts = Math.max(attempts, job.attempts.length)
        partial = JSON.stringify(job.handoff || job.attempts.at(-1)?.handoff || {}).slice(0, 6000)
        continue
      }
    }
    // Scheduler records expose their durable execution and are checked through
    // those records as well. Legacy coordinator/session references remain live
    // fences even when later comments claim that a worker finished.
    const ids = [...new Set((blocked ? String(structured.sessionId) : comment.body).match(/\bs_[a-z0-9]+\b/g) || [])]
    const terminal = comments.slice(index + 1).some(item => /^EPIC (DONE|BLOCKED|WORKER RESOLVED)(\s|$)/.test(item.body))
    if (!ids.length && !terminal) fail('An earlier worker has no resolved session identity')
    for (const id of ids) {
      const session = sessions.loadSession(id, config.writeDir)
      if (!session) fail(`Earlier worker session ${id} cannot be resolved`)
      const runs = sessions.listRuns(id, config.writeDir)
      const owner = readJson(paths.daemonPid(id, config.writeDir))
      if (locks.ownerAlive(owner) || runs.some(run => !run.endedAt) || ['running', 'awaiting_input', 'subagent'].includes(session.status)) {
        fail(`Earlier worker or coordinator ${id} is still active or unresolved`)
      }
      if (!runs.length && !session.stopRequestedAt) fail(`Earlier worker ${id} has an unresolved launch`)
    }
    const numbers = [...comment.body.matchAll(/(?:"?(?:attempt|number)"?\s*[:=]?\s*)([12])\b/gi)].map(match => Number(match[1]))
    if (!numbers.length) fail('Earlier worker attempt budget cannot be established')
    attempts = Math.max(attempts, ...numbers)
    partial = blocked ? JSON.stringify(structured.handoff || structured.reason || '').slice(0, 6000) : comment.body.slice(0, 6000)
  }
  return { attempts, partial, completed, completedWorkspaceId }
}

const readPreparation = async (source, ready, history) => {
  const selected = await kanban.getBoard({ boardId: ready.boardId })
  if (selected.externalId && selected.externalId !== source.workspaceId) fail('Prepared board belongs to another workspace')
  const epic = await kanban.getItem({ itemId: ready.epicId })
  if (!epic.epic || epic.parentId || epic.archivedAt || epic.boardId !== ready.boardId) fail('Prepared epic is not an active top-level epic on this board')
  const epicComments = await commentsFor(epic.id)
  const { plan, comment } = readPlan(epicComments, ready)
  const children = await childrenFor(ready.boardId, ready.epicId)
  const declared = plan.tickets.filter(ticket => !ticket.external).map(ticket => ticket.id).sort()
  if (JSON.stringify(children.map(item => item.id).sort()) !== JSON.stringify(declared)) fail('Preparation must account for every active and archived child')
  if (epicComments.some(item => item.createdAt > comment.createdAt)) fail('Epic comments changed after READY')
  const columns = new Map()
  const epicColumn = await columnFor(epic, columns)
  if (continuation.done(epicColumn.title)) fail('The epic is already in a completed column')
  const snapshot = { boardExternalId: selected.externalId || null, epic: snapshotItem(epic, epicColumn),
    comments: { [epic.id]: commentSnapshot(epicComments) }, tickets: {} }
  const blockerCards = {}
  if (epicComments.some(openGeneratedBlocker)) blockerCards[epic.id] = 'pending'
  const jobs = {}
  checkWorkers(epicComments, epic.id)
  for (const ticket of plan.tickets) {
    const item = await kanban.getItem({ itemId: ticket.id })
    if (item.title !== ticket.title || (item.description || '') !== ticket.description || Boolean(item.archivedAt) !== ticket.archived ||
        (!ticket.external && (item.boardId !== ready.boardId || item.parentId !== ready.epicId)) ||
        (ticket.external && children.some(child => child.id === ticket.id))) fail(`Prepared card changed: ${ticket.id}`)
    const comments = await commentsFor(ticket.id)
    if (comments.some(item => item.createdAt > comment.createdAt)) fail(`Ticket comments changed after READY: ${ticket.id}`)
    const column = await columnFor(item, columns)
    const work = continuation.priorWork(history, ticket.id, source.workspaceId)
    jobs[ticket.id] = continuation.reconcileTicket(ticket, column, work, checkWorkers(comments, item.id))
    snapshot.tickets[ticket.id] = snapshotItem(item, column)
    snapshot.comments[ticket.id] = commentSnapshot(comments)
    if (!ticket.external && !ticket.archived && comments.some(openGeneratedBlocker)) blockerCards[ticket.id] = 'pending'
  }
  plan.pauseBefore = plan.pauseBefore.filter(id => jobs[id].state !== 'completed')
  return { plan, snapshot, jobs, blockerCards }
}

const assertCurrent = async (execution, tickets = []) => {
  const commentsByTicket = new Map(tickets.map(ticket => [ticket.id, []]))
  const selected = await kanban.getBoard({ boardId: execution.ready.boardId })
  if ((selected.externalId || null) !== execution.snapshot.boardExternalId) fail('Board workspace changed')
  const epic = await kanban.getItem({ itemId: execution.ready.epicId })
  const columns = new Map()
  assertItem(epic, await columnFor(epic, columns), execution.snapshot.epic)
  const children = await childrenFor(execution.ready.boardId, epic.id)
  if (JSON.stringify(children.map(item => item.id).sort()) !== JSON.stringify(execution.plan.tickets.filter(ticket => !ticket.external).map(ticket => ticket.id).sort())) {
    fail('Epic children changed after preparation')
  }
  const generated = new Map(Object.values(execution.boardReceipts).filter(receipt => receipt.commentId).map(receipt => [receipt.commentId, digest(receipt.body)]))
  for (const itemId of [epic.id, ...execution.plan.tickets.map(ticket => ticket.id)]) {
    if (itemId !== epic.id) {
      const item = await kanban.getItem({ itemId })
      assertTicket(execution, item, await columnFor(item, columns))
    }
    const comments = await commentsFor(itemId)
    if (itemId === epic.id && latestPreparation(comments)?.id !== execution.ready.preparationCommentId) fail('Preparation was superseded')
    const expected = execution.snapshot.comments[itemId]
    if (comments.some(comment => expected[comment.id] !== digest(comment.body) && generated.get(comment.id) !== digest(comment.body)) ||
        Object.keys(expected).some(id => !comments.some(comment => comment.id === id))) fail(`New or changed comments require preparation: ${itemId}`)
    if (commentsByTicket.has(itemId)) commentsByTicket.set(itemId, comments)
  }
  return commentsByTicket
}

const assertLaunch = async (execution, ticket) => {
  const item = await kanban.getItem({ itemId: ticket.id })
  const column = await kanban.getColumn(item.columnId, item.boardId)
  assertTicket(execution, item, column)
  if (continuation.done(column.title)) stale(`Card ${item.id} is already done`)
}

const commentOnce = async (execution, itemId, key, heading, content, blockerReason) => {
  const receiptKey = `${itemId}:${key}`
  let receipt = execution.boardReceipts[receiptKey]
  if (!receipt) {
    const hex = digest(`${execution.id}:${receiptKey}`)
    const commentId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
    const body = `${heading}\n${JSON.stringify({ executionId: execution.id, ...content })}`
    if (body.length > 20000) fail('Epic progress comment exceeds the board limit')
    receipt = { commentId, body, done: false }
    execution.boardReceipts[receiptKey] = receipt
    executions.save(execution)
  }
  if (receipt.done) return
  await kanban.addItemComment({ itemId, body: receipt.body, commentId: receipt.commentId,
    ...(blockerReason ? { isBlocker: true, blockerExecutionId: execution.id, blockerReason } : {}) })
  if (blockerReason) execution.blockerCards[itemId] = 'started'
  receipt.done = true
  executions.save(execution)
}

const retireBlockers = async execution => {
  const epicId = execution.ready.epicId
  // Executions staged before blocker metadata was available have no candidate index.
  execution.blockerCards ??= Object.fromEntries([epicId, ...execution.plan.tickets
    .filter(ticket => !ticket.external && !ticket.archived).map(ticket => ticket.id)].map(id => [id, 'pending']))
  for (const [itemId, phase] of Object.entries(execution.blockerCards)) {
    const completed = itemId === epicId ? ['completed', 'scope_completed'].includes(execution.state)
      : execution.jobs[itemId].state === 'completed'
    if (phase === 'completed' || (phase === 'started' && !completed)) continue
    // Refresh the flags in case a user changed them after READY. An old projection
    // may only retire earlier comments from its snapshot or its own finished work.
    for (const comment of await commentsFor(itemId)) {
      if (!openGeneratedBlocker(comment)) continue
      if (comment.blockerExecutionId === execution.id ? !completed : !Object.hasOwn(execution.snapshot.comments[itemId], comment.id)) continue
      await kanban.setCommentBlocker({ itemId, commentId: comment.id, action: 'resolve' })
    }
    execution.blockerCards[itemId] = completed ? 'completed' : 'started'
    executions.save(execution)
  }
}

const moveOnce = async (execution, itemId, column, key, columns) => {
  if (!column) return
  const receiptKey = `move:${itemId}:${key}`
  const receipt = execution.boardReceipts[receiptKey]
  if (receipt?.done) return
  const item = await kanban.getItem({ itemId })
  const snapshot = itemId === execution.ready.epicId ? execution.snapshot.epic : execution.snapshot.tickets[itemId]
  const current = columns.find(candidate => candidate.id === item.columnId)
  if (!current || (receipt && (receipt.columnId !== column.id || receipt.columnTitle !== column.title))) stale(`Column changed during progress update: ${itemId}`)
  const moved = { ...snapshot, columnId: column.id, columnTitle: column.title }
  // A timed-out move may already have landed. Only accept the exact target
  // of this execution's persisted intent, never an arbitrary column change.
  assertItem(item, current, receipt && current.id === column.id ? moved : snapshot)
  if (item.columnId !== column.id) {
    if (continuation.done(current.title)) stale(`Cannot move completed card ${itemId} back into work`)
    execution.boardReceipts[receiptKey] = { done: false, columnId: column.id, columnTitle: column.title }
    executions.save(execution)
    await kanban.moveItemColumn({ itemId, columnId: column.id })
  }
  Object.assign(snapshot, moved)
  execution.boardReceipts[receiptKey] = { done: true, columnId: column.id }
  executions.save(execution)
}

const markLaunched = async (execution, ticket) => {
  const attempt = execution.jobs[ticket.id].attempts.at(-1)
  const { columns, progress } = await statusColumns(execution.ready.boardId)
  await moveOnce(execution, ticket.id, progress, `progress:${attempt.number}`, columns)
}

const project = async execution => {
  if (execution.state === 'staged' || execution.boardSettled) return
  const { columns, progress, done } = await statusColumns(execution.ready.boardId)
  const statusUrl = `/api/epic-executions/${execution.id}`
  await commentOnce(execution, execution.ready.epicId, 'plan', 'EPIC PLAN', {
    preparationSessionId: execution.sourceSessionId, preparationRunId: execution.sourceRunId,
    preparationCommentId: execution.ready.preparationCommentId, maxConcurrency: execution.plan.maxConcurrency,
    statusUrl, planLocation: 'The referenced READY comment and its ticket comments contain the immutable execution plan.',
  })
  await retireBlockers(execution)
  for (const ticket of execution.plan.tickets.filter(item => item.disposition === 'included')) {
    const job = execution.jobs[ticket.id]
    const attempt = job.attempts.at(-1)
    const workspaceId = attempt?.workspaceId ?? job.workspaceId ?? execution.workspaceId
    const link = attempt?.sessionId ? `/?workspace=${workspaceId}&session=${attempt.sessionId}` : null
    if (attempt?.executionId === execution.id && attempt.intentAt && !attempt.settledAt && continuation.active(job)) {
      await commentOnce(execution, ticket.id, `intent:${attempt.number}`, 'EPIC WORKER', {
        ticketId: ticket.id, workspaceId, attempt: attempt.number, state: job.state, sessionId: attempt.sessionId || null,
        runId: attempt.runId || null, transcriptLink: link, statusUrl,
        model: execution.target.model, provider: execution.target.provider, mode: 'agent',
      })
      if (attempt.runId) await commentOnce(execution, ticket.id, `run:${attempt.number}`, 'EPIC WORKER', {
        ticketId: ticket.id, workspaceId, attempt: attempt.number, sessionId: attempt.sessionId, runId: attempt.runId, transcriptLink: link, statusUrl,
      })
      if (attempt.runId && execution.state === 'running') await moveOnce(execution, ticket.id, progress, `progress:${attempt.number}`, columns)
    }
    if (attempt?.settledAt && attempt.executionId === execution.id) {
      await commentOnce(execution, ticket.id, `result:${attempt.number}`, job.state === 'completed' ? 'EPIC DONE' : 'EPIC BLOCKED', {
        ticketId: ticket.id, workspaceId, attempt: attempt.number, state: job.state, reason: job.reason,
        sessionId: attempt.sessionId, runId: attempt.finalRunId || attempt.runId, transcriptLink: link, statusUrl, handoff: attempt.handoff,
      })
    }
    if (['blocked', 'failed', 'paused'].includes(job.state)) await commentOnce(execution, ticket.id, `blocked:${digest(job.reason || '')}`, 'EPIC BLOCKED', {
      ticketId: ticket.id, workspaceId: job.workspaceId ?? execution.workspaceId, state: job.state, reason: job.reason, transcriptLink: link, statusUrl,
    }, job.reason?.trim())
    if (job.state === 'completed') await moveOnce(execution, ticket.id, done, 'completed', columns)
  }
  const counts = Object.values(execution.jobs).reduce((result, job) => ({ ...result, [job.state]: (result[job.state] || 0) + 1 }), {})
  const summary = { state: execution.state, counts, reason: execution.pause?.reason || execution.reason || null, statusUrl,
    excludedUnfinished: execution.plan.tickets.filter(ticket => !ticket.external && ticket.disposition === 'excluded').length }
  await commentOnce(execution, execution.ready.epicId, `status:${digest(JSON.stringify(summary))}`,
    ['completed', 'scope_completed'].includes(execution.state) ? 'EPIC DONE' : ['blocked', 'paused', 'cancelled'].includes(execution.state) ? 'EPIC BLOCKED' : 'EPIC WORKER', summary)
  if (execution.state === 'completed') {
    await assertCurrent(execution)
    await moveOnce(execution, execution.ready.epicId, done, 'completed', columns)
  }
  if (['completed', 'scope_completed', 'blocked', 'cancelled'].includes(execution.state) &&
      !Object.values(execution.jobs).some(job => ['running', 'launching'].includes(job.state))) {
    execution.boardSettled = true
    executions.save(execution)
  }
}

module.exports = { readPreparation, assertCurrent, assertLaunch, project, markLaunched, statusColumns, commentsFor, columnFor, checkWorkers, latestPreparation }
