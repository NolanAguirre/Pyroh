const { isDeepStrictEqual } = require('node:util')
const sessions = require('../store/sessionStore')
const kanban = require('./kanban')
const { checkWorkers, columnFor, commentsFor, sharedHoldsFor } = require('./epicBoard')
const { competing, done, historyFor, inProgress, priorWork } = require('./epicContinuation')
const { hasLiveOwner } = require('./epicWorker')
const plans = require('./epicPlan')
const { reviewBatches } = require('./epicBatchReview')

const fail = message => { throw new Error(`Epic preparation: ${message}`) }
const unchanged = (before, after, id) => {
  if (!isDeepStrictEqual(before, after)) fail(`card, comments or board changed during review: ${id}`)
}

// A shared board can have live workers and completed outcomes from another
// workspace. Only reuse planning decisions from this preparation workspace.
const idleHistory = epic => {
  const history = historyFor(epic.id, null, epic.boardId)
  const busy = history.find(competing)
  if (busy) fail(`execution ${busy.id} is still ${busy.state}`)
  return history
}

const preparedPlans = (history, workspaceId, writeDir) => {
  let priorPlan = null
  const saved = new Map()
  for (const execution of history) {
    if (execution.workspaceId !== workspaceId || !execution.plan) continue
    // A staged plan can be cancelled before the source run confirms READY.
    // A user cancellation after successful preparation still permits reuse.
    if (execution.state === 'cancelled' && !Object.keys(execution.boardReceipts || {}).length) {
      const source = sessions.loadRun(execution.sourceSessionId, execution.sourceRunId, writeDir)
      if (source?.status !== 'completed' || source.error || !source.endedAt) continue
      try {
        if (!isDeepStrictEqual(JSON.parse(source.result), execution.ready)) continue
      } catch { continue }
    }
    let plan
    try {
      plan = plans.validate(execution.plan, execution.ready)
    } catch {
      // An invalid historical plan cannot establish that a ticket was prepared.
      continue
    }
    priorPlan ??= plan
    for (const ticket of plan.tickets) {
      if (!saved.has(ticket.id)) saved.set(ticket.id, ticket)
    }
  }
  return { priorPlan, saved }
}

const inspect = async (item, columns) => {
  const column = await columnFor(item, columns)
  const comments = await commentsFor(item.id)
  const workers = checkWorkers(comments, item.id)
  return { item, column, comments, workers }
}

const inspectEpic = async (epic, workspaceId, columns) => {
  const board = await kanban.getBoard({ boardId: epic.boardId })
  if (board.id !== epic.boardId || (board.externalId && board.externalId !== workspaceId) ||
      !epic.epic || epic.parentId || epic.archivedAt) fail('expected an active top-level epic on this workspace board')
  const current = await inspect(epic, columns)
  if (done(current.column.title)) fail('epic is already done')
  return { ...current, board }
}

const snapshot = async (epicId, workspaceId, signal) => {
  signal?.throwIfAborted()
  // getEpic pages all direct children in order, including archived and
  // cross-board children. A board filter here would lose external work.
  const { tasks, ...epic } = await kanban.getEpic({ epicId })
  if (epic.id !== epicId || !tasks.length || tasks.length > 500 ||
      new Set(tasks.map(task => task.id)).size !== tasks.length ||
      tasks.some(task => !plans.UUID.test(task.id) || task.parentId !== epicId || task.id === epicId)) {
    fail('missing, invalid or oversized epic task list')
  }
  const columns = new Map()
  const root = await inspectEpic(epic, workspaceId, columns)
  const history = idleHistory(epic)
  const children = []
  for (const item of tasks) {
    signal?.throwIfAborted()
    const card = await inspect(item, columns)
    const work = priorWork(history, item.id, workspaceId)
    const attempt = work.attempts.at(-1)
    if (attempt && (!attempt.settledAt || (attempt.sessionId && hasLiveOwner(attempt.sessionId)))) {
      fail(`unresolved worker on ${item.id}`)
    }
    children.push({ ...card, work })
  }
  return { root, children, history }
}

const preserve = ({ item, column, workers, work }, epic, previous) => {
  const external = item.boardId !== epic.boardId
  const archived = Boolean(item.archivedAt)
  const ticket = {
    dependencies: [], ownedPaths: [], excludedPaths: [], exclusive: true, acceptanceCriteria: [],
    requiresVerification: false, constraints: [], handoff: '', ...previous,
    id: item.id, title: item.title, description: item.description || '', external, archived,
  }
  const summary = outcome => typeof outcome === 'string' ? outcome : outcome?.handoff || outcome?.summary
  const finished = work.completed || workers.completed || previous?.disposition === 'completed' || done(column.title)
  if (finished) {
    const handoff = summary(work.handoff) || summary(workers.completed) ||
      (previous?.disposition === 'completed' && previous.handoff)
    if (handoff) {
      ticket.disposition = 'completed'
      ticket.handoff = handoff
      ticket.reason = work.completed ? `Completed in execution ${work.executionId}.`
        : previous?.disposition === 'completed' ? previous.reason : 'Completed by an earlier worker.'
    } else {
      ticket.disposition = 'excluded'
      ticket.reason = 'Already completed. No saved handoff is available for dependent work.'
    }
  } else if (archived || external || work.previous?.state === 'excluded' || previous?.disposition === 'excluded') {
    ticket.disposition = 'excluded'
    ticket.reason = (previous?.disposition === 'excluded' && previous.reason) ||
      (work.previous?.state === 'excluded' && work.previous.reason) ||
      (archived ? 'Archived task.' : external ? 'Task belongs to another board.' : 'Excluded in a prior execution.')
  } else if (!previous) {
    if (inProgress(column.title) && !work.attempts.length && !workers.attempts && !work.previous?.stoppedBeforeLaunch) {
      fail(`cannot establish ownership of in-progress task ${item.id}`)
    }
    return null
  }
  // A prior retry decision applied to that execution's attempt only.
  delete ticket.retryResolution
  if (ticket.disposition !== 'included') delete ticket.blockedReason
  return ticket
}

const reviewData = ({ item, column, comments }) => ({
  ...item, columnTitle: column.title,
  comments: item.parentId ? comments : comments.filter(comment => !/^EPIC (PREPARATION|PLAN|WORKER|DONE|BLOCKED)(\s|$)/.test(comment.body)),
})

const applyChanges = async (state, changes, workspaceId, signal) => {
  const { root, history } = state
  const epicId = root.item.id
  // Check the entire scope before the first write, then narrow the window for
  // each individual update. Kanban has no conditional description mutation.
  unchanged(state, await snapshot(epicId, workspaceId, signal), epicId)
  for (const { card, description } of changes) {
    signal?.throwIfAborted()
    const columns = new Map()
    const epic = await kanban.getEpic({ epicId, includeTasks: false })
    unchanged(root, await inspectEpic(epic, workspaceId, columns), epicId)
    const itemId = card.item.id
    const current = await inspect(await kanban.getItem({ itemId }), columns)
    unchanged(card, { ...current, work: card.work }, itemId)
    unchanged(history, idleHistory(epic), epicId)
    signal?.throwIfAborted()
    const saved = await kanban.updateItem({ itemId, description })
    if (saved.id !== itemId || saved.description !== description || saved.title !== card.item.title ||
        saved.columnId !== card.item.columnId || saved.parentId !== epicId || saved.archivedAt) {
      fail(`unexpected saved task state: ${itemId}`)
    }
    card.item = { ...card.item, description }
  }
  if (changes.length) unchanged(state, await snapshot(epicId, workspaceId, signal), epicId)
}

const prepareBatches = async ({ session, run, signal, writeDir, epicId }) => {
  if (!plans.UUID.test(epicId) || !session.workspaceId || session.epicJob || session.parentRunId) fail('invalid preparation source')
  const { workspaceId } = session
  const state = await snapshot(epicId, workspaceId, signal)
  const epic = state.root.item
  const { priorPlan, saved } = preparedPlans(state.history, workspaceId, writeDir)
  const preserved = new Map()
  const eligible = []
  for (const card of state.children) {
    const id = card.item.id
    const ticket = preserve(card, epic, saved.get(id))
    if (ticket) preserved.set(id, ticket)
    else eligible.push(card)
  }
  const drafts = await reviewBatches({
    session, signal, writeDir, epic: reviewData(state.root), tasks: eligible.map(reviewData),
    userInstructions: run.plugin?.options?.prompt ?? run.promptProvenance?.originalText ?? run.prompt ??
      (run.promptFile ? sessions.readRunPrompt(session.id, run.id, writeDir) : ''),
    constraints: priorPlan?.constraints || [], exclusions: priorPlan?.exclusions || [],
  })
  signal?.throwIfAborted()
  const changes = []
  for (const [index, draft] of drafts.entries()) {
    const card = eligible[index]
    if (draft.disposition === 'included' && draft.description !== (card.item.description || '')) {
      changes.push({ card, description: draft.description })
    }
    preserved.set(draft.id, draft)
  }
  const tickets = state.children.map(card => preserved.get(card.item.id))
  // External dependencies need not be direct children. Keep the transitive
  // references used by preserved tickets, including their completion evidence.
  for (const ticket of tickets) {
    for (const id of ticket.dependencies) {
      if (preserved.has(id) || !saved.get(id)?.external) continue
      signal?.throwIfAborted()
      const item = await kanban.getItem({ itemId: id })
      const external = { ...saved.get(id), title: item.title, description: item.description || '', archived: Boolean(item.archivedAt) }
      preserved.set(id, external)
      tickets.push(external)
    }
  }
  if (drafts.length) await applyChanges(state, changes, workspaceId, signal)
  signal?.throwIfAborted()
  const sharedHolds = await sharedHoldsFor(state.history)
  return { epic, tickets, priorPlan, sharedHolds }
}

module.exports = { prepareBatches }
