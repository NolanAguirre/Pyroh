const config = require('../config')
const sessions = require('../store/sessionStore')
const { turnChain } = require('../store/groups/turns')
const { preparationEpicId } = require('./epicExecutionStore')
const { statusColumns } = require('./epicBoard')
const { done, inProgress } = require('./epicContinuation')
const kanban = require('./kanban')

const start = async (session, run, prompt) => {
  const task = session.kanbanTask
  const epicId = run.mode === 'epic' && preparationEpicId(run.plugin?.options?.prompt || prompt)
  const itemId = epicId || (task?.runId === run.id && task.itemId)
  if (!itemId) return
  const item = await kanban.getItem({ itemId })
  if (item.archivedAt || item.epic !== Boolean(epicId)) throw new Error('Kanban card is archived or changed type')
  if (epicId) {
    const board = await kanban.getBoard({ boardId: item.boardId })
    if (item.parentId || (board.externalId && board.externalId !== session.workspaceId)) {
      throw new Error('Epic is outside this workspace or no longer top-level')
    }
  } else if (item.boardId !== task.boardId) throw new Error('Kanban task changed boards')

  const { columns, progress } = await statusColumns(item.boardId)
  const current = columns.find(column => column.id === item.columnId)
  if (!current) throw new Error('Kanban column disappeared during launch')
  if (done(current.title) || inProgress(current.title)) return
  if (!epicId && !/^to\s*do$/i.test(current.title.trim())) return
  if (!progress) throw new Error('No In progress column on this board')
  await kanban.moveItemColumn({ itemId, columnId: progress.id })
}

const finish = async session => {
  const { id: sessionId, kanbanTask: task } = session
  // A child result can finish the task in a later turn of the same session.
  const turns = turnChain(sessions.listRuns(sessionId, config.writeDir), task.runId)
  const final = turns.find(run => run.id === session.pushCompletionRunId)
  if (!final?.endedAt || final.status !== 'completed' || final.error) return
  const { itemId, boardId } = task
  const { columns, done: target } = await statusColumns(boardId)
  const item = await kanban.getItem({ itemId })
  if (item.archivedAt || item.epic || item.boardId !== boardId) return
  const current = columns.find(column => column.id === item.columnId)
  if (!current || !inProgress(current.title)) return
  // A successful provider turn can end by referring a decision to the user.
  if ((await kanban.listBlockers({ itemId, limit: 1 })).items.length) return
  if (!target) throw new Error(`No Done column for Kanban task ${itemId}`)
  const latest = sessions.loadSession(sessionId, config.writeDir)
  if (latest?.status !== 'idle' || latest.pushCompletionRunId !== final.id) return
  await kanban.moveItemColumn({ itemId, columnId: target.id })
}

// The finish and idle notifications can arrive together, or in either order.
const pending = new Map()
const onIdle = session => {
  if (!session?.kanbanTask || session.status !== 'idle' || !session.pushCompletionRunId || session.stopRequestedAt) return
  const key = session.pushCompletionRunId
  if (!pending.has(key)) pending.set(key, finish(session).finally(() => pending.delete(key)))
  return pending.get(key)
}

module.exports = { start, onIdle }
