const { createHash } = require('node:crypto')
const config = require('../config')
const kanban = require('./kanban')
const plans = require('./epicPlan')
const executions = require('./epicExecutionStore')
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
const childrenFor = async (boardId, epicId) => {
  const active = await allPages(kanban.listItems, { boardId, parentId: epicId, archived: 'active' })
  const archived = await allPages(kanban.listItems, { boardId, parentId: epicId, archived: 'archived' })
  const children = [...active, ...archived]
  if (new Set(children.map(item => item.id)).size !== children.length) fail('Board changed while listing epic children')
  return children
}
const snapshotItem = item => ({ id: item.id, boardId: item.boardId, title: item.title, description: item.description || '',
  archived: Boolean(item.archivedAt), parentId: item.parentId, epic: item.epic })
const latestPreparation = comments => comments.filter(item => /^EPIC PREPARATION (READY|BLOCKED)(\s|$)/.test(item.body)).at(-1)
const commentSnapshot = comments => Object.fromEntries(comments.map(item => [item.id, digest(item.body)]))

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

const checkWorkers = comments => {
  let attempts = 0
  let partial = ''
  for (const [index, comment] of comments.entries()) {
    if (!comment.body.startsWith('EPIC WORKER')) continue
    let structured
    try { structured = JSON.parse(comment.body.slice(comment.body.indexOf('\n') + 1)) } catch {}
    if (structured?.executionId) {
      const prior = executions.get(structured.executionId)
      if (prior) {
        if (!structured.ticketId) continue
        const job = prior.jobs[structured.ticketId]
        if (!job || ['launching', 'running'].includes(job.state)) fail('Earlier durable ticket execution is still active or unresolved')
        attempts = Math.max(attempts, job.attempts.length)
        partial = JSON.stringify(job.handoff || job.attempts.at(-1)?.handoff || {}).slice(0, 6000)
        continue
      }
    }
    // Scheduler records expose their durable execution and are checked through
    // those records as well. Legacy coordinator/session references remain live
    // fences even when later comments claim that a worker finished.
    const ids = [...new Set(comment.body.match(/s_[a-z0-9]+/g) || [])]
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
    partial = comment.body.slice(0, 6000)
  }
  return { attempts, partial }
}

const readPreparation = async (source, ready) => {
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
  const snapshot = { boardExternalId: selected.externalId || null, epic: snapshotItem(epic),
    comments: { [epic.id]: commentSnapshot(epicComments) }, tickets: {} }
  const history = {}
  checkWorkers(epicComments)
  for (const ticket of plan.tickets) {
    const item = await kanban.getItem({ itemId: ticket.id })
    if (item.title !== ticket.title || (item.description || '') !== ticket.description || Boolean(item.archivedAt) !== ticket.archived ||
        (!ticket.external && (item.boardId !== ready.boardId || item.parentId !== ready.epicId)) ||
        (ticket.external && children.some(child => child.id === ticket.id))) fail(`Prepared card changed: ${ticket.id}`)
    const comments = await commentsFor(ticket.id)
    if (comments.some(item => item.createdAt > comment.createdAt)) fail(`Ticket comments changed after READY: ${ticket.id}`)
    history[ticket.id] = checkWorkers(comments)
    snapshot.tickets[ticket.id] = snapshotItem(item)
    snapshot.comments[ticket.id] = commentSnapshot(comments)
  }
  return { plan, snapshot, history }
}

const assertCurrent = async execution => {
  const selected = await kanban.getBoard({ boardId: execution.ready.boardId })
  if ((selected.externalId || null) !== execution.snapshot.boardExternalId) fail('Board workspace changed')
  const epic = await kanban.getItem({ itemId: execution.ready.epicId })
  if (JSON.stringify(snapshotItem(epic)) !== JSON.stringify(execution.snapshot.epic)) fail('Epic scope changed after preparation')
  const children = await childrenFor(execution.ready.boardId, epic.id)
  if (JSON.stringify(children.map(item => item.id).sort()) !== JSON.stringify(execution.plan.tickets.filter(ticket => !ticket.external).map(ticket => ticket.id).sort())) {
    fail('Epic children changed after preparation')
  }
  const generated = new Map(Object.values(execution.boardReceipts).filter(receipt => receipt.commentId).map(receipt => [receipt.commentId, digest(receipt.body)]))
  for (const itemId of [epic.id, ...execution.plan.tickets.map(ticket => ticket.id)]) {
    if (itemId !== epic.id) {
      const item = await kanban.getItem({ itemId })
      if (JSON.stringify(snapshotItem(item)) !== JSON.stringify(execution.snapshot.tickets[itemId])) fail(`Prepared ticket changed: ${itemId}`)
    }
    const comments = await commentsFor(itemId)
    if (itemId === epic.id && latestPreparation(comments)?.id !== execution.ready.preparationCommentId) fail('Preparation was superseded')
    const expected = execution.snapshot.comments[itemId]
    if (comments.some(comment => expected[comment.id] !== digest(comment.body) && generated.get(comment.id) !== digest(comment.body)) ||
        Object.keys(expected).some(id => !comments.some(comment => comment.id === id))) fail(`New or changed comments require preparation: ${itemId}`)
  }
}

const commentOnce = async (execution, itemId, key, heading, content) => {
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
  await kanban.addItemComment({ itemId, body: receipt.body, commentId: receipt.commentId })
  receipt.done = true
  executions.save(execution)
}

const moveOnce = async (execution, itemId, column, key) => {
  if (!column) return
  const receiptKey = `move:${itemId}:${key}`
  if (execution.boardReceipts[receiptKey]?.done) return
  const item = await kanban.getItem({ itemId })
  const snapshot = itemId === execution.ready.epicId ? execution.snapshot.epic : execution.snapshot.tickets[itemId]
  if (JSON.stringify(snapshotItem(item)) !== JSON.stringify(snapshot)) fail(`Card changed before progress update: ${itemId}`)
  if (item.columnId !== column.id) await kanban.moveItemColumn({ itemId, columnId: column.id })
  execution.boardReceipts[receiptKey] = { done: true, columnId: column.id }
  executions.save(execution)
}

const project = async execution => {
  if (execution.state === 'staged' || execution.boardSettled) return
  const columns = await allPages(kanban.listColumns, { boardId: execution.ready.boardId })
  const progress = columns.find(column => /^(in progress|doing|working)$/i.test(column.title.trim()))
  const review = columns.find(column => /review/i.test(column.title))
  const done = review || columns.find(column => /^(done|complete|completed|finished)$/i.test(column.title.trim()))
  const statusUrl = `/api/epic-executions/${execution.id}`
  await commentOnce(execution, execution.ready.epicId, 'plan', 'EPIC PLAN', {
    preparationSessionId: execution.sourceSessionId, preparationRunId: execution.sourceRunId,
    preparationCommentId: execution.ready.preparationCommentId, maxConcurrency: execution.plan.maxConcurrency,
    statusUrl, planLocation: 'The referenced READY comment and its ticket comments contain the immutable execution plan.',
  })
  for (const ticket of execution.plan.tickets.filter(item => item.disposition === 'included')) {
    const job = execution.jobs[ticket.id]
    const attempt = job.attempts.at(-1)
    const link = attempt?.sessionId ? `/?workspace=${execution.workspaceId}&session=${attempt.sessionId}` : null
    if (attempt?.intentAt && !attempt.settledAt) {
      await commentOnce(execution, ticket.id, `intent:${attempt.number}`, 'EPIC WORKER', {
        ticketId: ticket.id, attempt: attempt.number, state: job.state, sessionId: attempt.sessionId || null,
        runId: attempt.runId || null, transcriptLink: link, statusUrl,
        model: execution.target.model, provider: execution.target.provider, mode: 'agent',
      })
      if (attempt.runId) await commentOnce(execution, ticket.id, `run:${attempt.number}`, 'EPIC WORKER', {
        ticketId: ticket.id, attempt: attempt.number, sessionId: attempt.sessionId, runId: attempt.runId, transcriptLink: link, statusUrl,
      })
      if (execution.state !== 'cancelled') await moveOnce(execution, ticket.id, progress, `progress:${attempt.number}`)
    }
    if (attempt?.settledAt && attempt.executionId === execution.id) {
      await commentOnce(execution, ticket.id, `result:${attempt.number}`, job.state === 'completed' ? 'EPIC DONE' : 'EPIC BLOCKED', {
        ticketId: ticket.id, attempt: attempt.number, state: job.state, reason: job.reason,
        sessionId: attempt.sessionId, runId: attempt.runId, transcriptLink: link, statusUrl, handoff: attempt.handoff,
      })
    }
    if (['blocked', 'failed', 'paused'].includes(job.state)) await commentOnce(execution, ticket.id, `blocked:${digest(job.reason || '')}`, 'EPIC BLOCKED', {
      ticketId: ticket.id, state: job.state, reason: job.reason, transcriptLink: link, statusUrl,
    })
    if (job.state === 'completed') await moveOnce(execution, ticket.id, done, 'completed')
  }
  const counts = Object.values(execution.jobs).reduce((result, job) => ({ ...result, [job.state]: (result[job.state] || 0) + 1 }), {})
  const summary = { state: execution.state, counts, reason: execution.pause?.reason || execution.reason || null, statusUrl,
    excludedUnfinished: execution.plan.tickets.filter(ticket => !ticket.external && ticket.disposition === 'excluded').length }
  await commentOnce(execution, execution.ready.epicId, `status:${digest(JSON.stringify(summary))}`,
    ['completed', 'scope_completed'].includes(execution.state) ? 'EPIC DONE' : ['blocked', 'paused', 'cancelled'].includes(execution.state) ? 'EPIC BLOCKED' : 'EPIC WORKER', summary)
  if (execution.state === 'completed') {
    await assertCurrent(execution)
    await moveOnce(execution, execution.ready.epicId, done, 'completed')
  }
  if (['completed', 'scope_completed', 'blocked', 'cancelled'].includes(execution.state) &&
      !Object.values(execution.jobs).some(job => ['running', 'launching'].includes(job.state))) {
    execution.boardSettled = true
    executions.save(execution)
  }
}

module.exports = { readPreparation, assertCurrent, project }
