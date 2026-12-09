const kanban = require('./kanban')

const unavailable = new Set(['kanban_create_board', 'kanban_delete_board'])
const available = name => !unavailable.has(name)
const crossBoardReads = new Set(['listBoards', 'getBoard', 'listColumns', 'listItems', 'getItem', 'getEpic', 'listEpics', 'listItemComments', 'searchItems'])

// The target comes from the authenticated run credential, never tool arguments.
const call = async (context, name, operation, args) => {
  const target = context.kanbanTarget
  if (!target?.boardId || !available(name)) throw new Error('Kanban target or tool is unavailable')
  const board = await kanban.getBoard({ boardId: target.boardId })
  if ((board.externalId || null) !== target.workspaceId) throw new Error('Target board workspace changed')
  if (target.workList && crossBoardReads.has(operation)) {
    const input = { ...args, boardId: args.boardId || target.boardId }
    if (operation === 'searchItems') return kanban.searchItems(context, input)
    return kanban[operation](input)
  }
  const assertBoard = boardId => {
    if (boardId.toLowerCase() !== target.boardId) throw new Error('This request can only access its selected board')
  }
  if (args.boardId) assertBoard(args.boardId)
  for (const key of ['columnId', 'beforeColumnId']) {
    if (args[key]) await kanban.getColumn(args[key], target.boardId)
  }
  for (const key of ['itemId', 'parentId', 'beforeItemId', 'epicId', 'beforeEpicId']) {
    if (args[key]) assertBoard((await kanban.getItem({ itemId: args[key] })).boardId)
  }
  if (operation === 'getWorkspaceKanban') {
    return { workspaceId: target.workspaceId, workspaceName: target.workspaceName, board }
  }
  if (operation === 'listBoards') return { items: args.offset ? [] : [board], next: null }
  if (operation === 'searchItems') return kanban.searchItems(context, { ...args, boardId: target.boardId })
  return kanban[operation]({ ...args, boardId: target.boardId })
}

module.exports = { available, call }
