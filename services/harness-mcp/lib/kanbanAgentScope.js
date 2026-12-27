const kanban = require('../../harness/src/harness/kanban')

const createKanbanAgentScope = () => {
  const unavailable = new Set(['kanban_create_board', 'kanban_delete_board'])
  const available = name => !unavailable.has(name)

  // The target comes from the authenticated run credential, never tool arguments.
  const call = async (context, name, operation, args) => {
    const target = context.kanbanTarget
    if (!target?.boardId || !available(name)) throw new Error('Kanban target or tool is unavailable')
    const board = await kanban.getBoard({ boardId: target.boardId })
    if ((board.externalId || null) !== target.workspaceId) throw new Error('Target board workspace changed')
    const assertBoard = boardId => {
      if (boardId.toLowerCase() !== target.boardId) throw new Error('This request can only access its selected board')
    }
    if (args.boardId) assertBoard(args.boardId)
    for (const key of ['columnId', 'beforeColumnId']) {
      if (args[key]) await kanban.getColumn(args[key], target.boardId)
    }
    for (const key of ['itemId', 'parentId', 'beforeItemId', 'epicId', 'beforeEpicId']) {
      if (!args[key]) continue
      const item = await kanban.getItem({ itemId: args[key] })
      assertBoard(item.boardId)
      if (operation === 'getItem' && key === 'itemId') return item
    }
    if (operation === 'getWorkspaceKanban') {
      return { workspaceId: target.workspaceId, workspaceName: target.workspaceName, board }
    }
    if (operation === 'listBoards') return { items: args.offset ? [] : [board], next: null }
    if (operation === 'searchItems') return kanban.searchItems(context, { ...args, boardId: target.boardId })
    return kanban[operation]({ ...args, boardId: target.boardId })
  }

  return { available, call }
}

module.exports = createKanbanAgentScope()
