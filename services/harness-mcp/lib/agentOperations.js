const config = require('./config')
const sessionStore = require('../../harness/src/store/sessionStore')
const { getUiSettings } = require('../../harness/src/store/uiSettings')
const delegation = require('../../harness/src/harness/delegation')
const kanban = require('../../harness/src/harness/kanban')
const internalReadOnly = require('../../harness/src/harness/internalReadOnly')
const { validateOperation } = require('../../harness/src/harness/operationValidation')
const { invalid } = require('../../harness/src/registry/mcpValidation')
const terminalPreparation = require('./terminalPreparation')
const notes = require('./notes')
const fileWatcher = require('./fileWatcherOperations')
const agentScope = require('./kanbanAgentScope')
const blockers = require('./kanbanBlocker')
const registryOperations = require('./registryOperations')
const pluginAgentTools = require('./pluginAgentTools')

const createAgentOperations = () => {
  const delegationHandlers = {
    terminal_prepare: (context, args) => terminalPreparation.prepare(context, args),
    workspace_list: (context, args) => delegation.workspaceList(context, args),
    image_list: (context, args) => delegation.imageList(context, args),
    spawn: (context, args) => delegation.spawn(context, args),
    status: (context, args) => delegation.status(context, args),
    wait: (context, args) => delegation.wait(context, args),
    stop: (context, args) => delegation.stop(context, args),
  }
  const notesHandlers = {
    notes_list: () => notes.list(),
    notes_read: (_context, args) => notes.read(args),
    notes_write: (_context, args) => notes.write(args),
    notes_create: (_context, args) => notes.create(args),
    notes_search: (_context, args) => notes.search(args),
  }
  const kanbanOperations = {
    kanban_get_workspace_kanban: 'getWorkspaceKanban',
    kanban_list_boards: 'listBoards',
    kanban_get_board: 'getBoard',
    kanban_create_board: 'createBoard',
    kanban_update_board: 'updateBoard',
    kanban_delete_board: 'deleteBoard',
    kanban_list_columns: 'listColumns',
    kanban_create_column: 'createColumn',
    kanban_update_column: 'updateColumn',
    kanban_move_column: 'moveColumn',
    kanban_delete_column: 'deleteColumn',
    kanban_list_items: 'listItems',
    kanban_get_item: 'getItem',
    kanban_get_epic: 'getEpic',
    kanban_list_item_comments: 'listItemComments',
    kanban_add_blocker: 'addBlocker',
    kanban_add_item_comment: 'addItemComment',
    kanban_set_comment_blocker: 'setCommentBlocker',
    kanban_list_blockers: 'listBlockers',
    kanban_search_items: 'searchItems',
    kanban_create_item: 'createItem',
    kanban_update_item: 'updateItem',
    kanban_move_item: 'moveItem',
    kanban_archive_item: 'archiveItem',
    kanban_restore_item: 'restoreItem',
    kanban_list_epics: 'listEpics',
    kanban_move_epic: 'moveEpic',
  }
  const currentBoardOperations = new Set(['listColumns', 'listItems', 'listEpics', 'createColumn', 'createItem', 'moveEpic'])
  const callKanban = async (context, name, operation, args, authenticate) => {
    if (context.epicPreparation && operation === 'getEpic') return kanban.getEpic({ ...args, includeTasks: false })
    if (operation === 'addBlocker' || (operation === 'addItemComment' && args.isBlocker) ||
        (operation === 'setCommentBlocker' && ['mark', 'reopen'].includes(args.action))) {
      return blockers.review(context, args, authenticate)
    }
    if (context.toolScope === 'kanban') return agentScope.call(context, name, operation, args)
    if (operation === 'getWorkspaceKanban' || operation === 'searchItems') return kanban[operation](context, args)
    if (args.boardId || !currentBoardOperations.has(operation)) return kanban[operation](args)

    const { board } = await kanban.getWorkspaceKanban(context, { create: false })
    if (board) return kanban[operation]({ ...args, boardId: board.id })
    if (operation === 'listItems') return { boardId: null, column: null, items: [], next: null }
    if (operation === 'listColumns' || operation === 'listEpics') return { items: [], next: null }
    throw new Error('Workspace has no Kanban board. Use kanban_get_workspace_kanban with create: true to create it.')
  }
  const kanbanHandlers = Object.fromEntries(Object.entries(kanbanOperations).map(([name, operation]) => [
    name, (context, args, authenticate) => callKanban(context, name, operation, args, authenticate),
  ]))
  const registryHandlers = {
    mcp_list: context => registryOperations.list(context),
    mcp_include: (context, args) => registryOperations.include(context, args),
  }
  const watcherHandlers = Object.fromEntries(fileWatcher.names.map(name => [
    name, (context, args, authenticate, signal) => fileWatcher.invoke(context, name, args, authenticate, signal),
  ]))
  const handlers = { ...delegationHandlers, ...notesHandlers, ...watcherHandlers, ...kanbanHandlers, ...registryHandlers }
  const isReadOnly = context => context.toolScope === 'briefing-prune'
    || internalReadOnly.isReadOnly(sessionStore.loadSession(context.sessionId, config.writeDir))

  const builtinOperations = context => {
    const session = sessionStore.loadSession(context.sessionId, config.writeDir)
    if (session?.epicBlockerCouncil) return []
    const worker = delegation.isEpicTicket(session)
    const kanbanNames = Object.keys(kanbanHandlers).filter(name =>
      !worker || !['kanban_add_blocker', 'kanban_set_comment_blocker'].includes(name))
    const delegationNames = context.epicPreparation ? ['workspace_list']
      : context.delegationAllowed === false ? [] : Object.keys(delegationHandlers)
      .filter(name => name === 'workspace_list' ? delegation.canSelectWorkspace(session)
        : !['spawn', 'image_list'].includes(name) || delegation.canSpawn(session))
    const operations = context.toolScope === 'kanban' ? kanbanNames.filter(name => agentScope.available(name))
      : [...delegationNames, ...Object.keys(notesHandlers), ...fileWatcher.available(context, session), ...kanbanNames,
      ...(registryOperations.available(context) ? Object.keys(registryHandlers) : [])]
    return isReadOnly(context) ? operations.filter(name => internalReadOnly.toolNames.has(name)) : operations
  }

  const discover = context => {
    const session = sessionStore.loadSession(context.sessionId, config.writeDir)
    const pluginTools = pluginAgentTools.discover(context, session, handlers)
    const operations = [...builtinOperations(context), ...pluginTools.map(tool => tool.name)]
    return { session, operations, pluginTools }
  }
  const availableOperations = context => discover(context).operations

  const authenticate = context => {
    const { session, operations, pluginTools } = discover(context)
    const { maxSubagentDepth } = getUiSettings(config.writeDir)
    return { operations, pluginTools, toolScope: context.toolScope ?? null,
      depth: session?.spawnDepth ?? session?.depth ?? 0, maxSubagentDepth }
  }

  // Context is supplied only by credential authentication.
  const callOperation = async (context, operation, args = {}, reauthenticate, requestSignal) => {
    if (operation === 'authenticate') {
      validateOperation(operation, args)
      return authenticate(context)
    }
    if (!Object.hasOwn(handlers, operation)) {
      return pluginAgentTools.invoke(context, operation, args, reauthenticate, handlers, requestSignal)
    }
    if (!builtinOperations(context).includes(operation)) throw invalid('Agent operation is unavailable for this session', 403)
    validateOperation(operation, args)
    if (isReadOnly(context) && operation === 'kanban_get_workspace_kanban' && args.create === true) {
      throw invalid('Digest tools cannot create a Kanban board', 403)
    }
    return handlers[operation](context, args, reauthenticate, requestSignal)
  }

  return { authenticate, availableOperations, callOperation }
}

module.exports = createAgentOperations()
