const id = { type: 'string', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' }
const boardId = { ...id, description: 'Omit to use the current board. Supply an ID to select a specific board.' }
const nullableId = { ...id, type: ['string', 'null'] }
const title = { type: 'string', minLength: 1, maxLength: 200 }
const description = { type: 'string', maxLength: 20000 }
const comment = {
  itemId: id, body: { type: 'string', minLength: 1, maxLength: 20000, pattern: '\\S' },
  authorName: { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' },
}
const offset = { type: 'integer', minimum: 0, maximum: 2147483647 }
const pagination = { limit: { type: 'integer', minimum: 1, maximum: 100 }, offset }
const searchFields = {
  type: 'array',
  items: { type: 'string', enum: ['title', 'description', 'comments'] }, minItems: 1, maxItems: 3, uniqueItems: true,
  default: ['title', 'description'], description: 'Nonempty subset. Comments includes replies.',
}
const parentId = { ...nullableId, description: 'Parent card ID. Must be a top-level epic, possibly on another board.' }
const createParentId = { ...parentId, description: parentId.description + ' Omit or use null to create a top-level card.' }
const editParentId = { ...parentId, description: parentId.description + ' Omit to preserve the current parent. Use null to remove the parent.' }
const listParentId = { ...parentId, description: parentId.description + ' Omit to list cards regardless of parent. Use null to list only top-level cards.' }
const schema = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
const paged = ' Defaults to 50, maximum 100. Pass next.offset with the same filters until next is null. Concurrent changes can shift pages.'
const tool = (name, description, properties, required = []) => ({
  name: `kanban_${name}`,
  description: ['list_items', 'get_item', 'get_epic', 'list_epics', 'search_items', 'create_item', 'update_item'].includes(name)
    ? `${description} Card results include a stable referenceNumber and a spoken reference such as Harness 5. Use the UUID id for tool arguments.`
    : description,
  inputSchema: schema(properties, required),
})
const tools = [
  tool('get_workspace_kanban',
    'Read workspace and board metadata, or pass create: true to create a missing workspace board with the UI default columns. Card and column tools can use the current board directly.',
    { create: { type: 'boolean', description: 'Default false. Create the workspace board if missing.' } }),
  tool('list_boards', 'List all Kanban boards across workspaces with IDs, titles and external workspace IDs. Does not create boards.' + paged, pagination),
  tool('get_board', 'Read any Kanban board metadata by ID. Use list_columns, list_items and list_epics for paginated contents.', { boardId: id }, ['boardId']),
  tool('create_board', 'Create an independent Kanban board with To do, In progress and Done columns. For the current workspace mapping use get_workspace_kanban with create: true.', { title }, ['title']),
  tool('update_board', 'Rename any Kanban board while preserving its workspace association.', { boardId: id, title }, ['boardId', 'title']),
  tool('delete_board', 'Permanently delete a board and its columns, cards, comments, replies and attachments using existing backend deletion rules. Workspace UI access can recreate an empty mapped board. Prefer archiving cards to preserve work.', { boardId: id }, ['boardId']),
  tool('list_columns', 'List a board\'s columns in UI order, including their IDs and positions.' + paged, { boardId, ...pagination }),
  tool('create_column', 'Append a column to a board.', { boardId, title }, ['title']),
  tool('update_column', 'Rename a Kanban column.', { columnId: id, title }, ['columnId', 'title']),
  tool('move_column', 'Reorder a column before another column on the same board. Omit beforeColumnId or use null to append.', { columnId: id, beforeColumnId: nullableId }, ['columnId']),
  tool('delete_column', 'Permanently delete a column and its cards, comments, replies and attachments using existing backend deletion rules. Move cards first to keep them.', { columnId: id }, ['columnId']),
  tool('list_items',
    'List Kanban items (UI cards) on any board, optionally filtering column, parent, epic flag or archive state. Returns summaries without descriptions, ordered by column then card position/ID. Reads one column page per call, at most limit cards (default 50, maximum 100). Pass next.columnOffset and next.itemOffset with the same board and filters until next is null, even after empty pages. Archived-only filtering may yield empty pages. Concurrent changes can shift pages. For children on other boards call this tool on those boards too.',
    { boardId, columnId: id, parentId: listParentId, epic: { type: 'boolean' },
      archived: { type: 'string', enum: ['active', 'archived', 'all'], description: 'Default active.' },
      limit: pagination.limit, columnOffset: offset, itemOffset: offset }),
  tool('get_item', 'Read a Kanban item (UI card), including its full description, board, column, parent, epic flag, author and archive state.', { itemId: id }, ['itemId']),
  tool('get_epic', 'Read a top-level epic by ID, rejecting non-epic cards. Returns full epic details and, by default, a tasks array with all child tasks and their full details, including archived tasks and tasks on other boards. Board-restricted sessions include only tasks on their selected board. Pass includeTasks: false to return only the epic without a tasks field.',
    { epicId: id, includeTasks: { type: 'boolean', default: true, description: 'Include all child tasks. Defaults to true.' } }, ['epicId']),
  tool('list_item_comments', 'Read top-level comments on one exact Kanban item (UI card), oldest first by creation time then ID. Returns id, cardId, body, createdAt, userByAuthorId, isBlocker, blockerResolved, blockerExecutionId and blockerReason. A blocker is open when isBlocker is true and blockerResolved is false. Does not include replies.' + paged,
    { itemId: id, ...pagination }, ['itemId']),
  tool('add_blocker', 'Submit a blocker on one card for council review. Describe the obstacle, evidence, constraints and what you tried. Author defaults to Harness. Returns the saved comment with decision, reason and any councilId, recommendation, question or options. On resolve, the comment already contains the agreed steps and is resolved. Continue within scope using those steps. On escalate or hold, leave the blocker open for the user and pause affected work. After an uncertain write, list comments before retrying.',
    comment, ['itemId', 'body']),
  tool('add_item_comment', 'Post a task report or follow-up to one exact Kanban item (UI card) using the existing card Comments UI store. Requires itemId and a nonblank body of up to 20,000 characters. Body and author name are trimmed. Author name defaults to Harness and uses the UI self-reported name operation, creating the author if needed. Returns the comment with its blocker fields. Does not change card fields or status, post to a board conversation, or link a session. Each successful call creates a new top-level comment. After an uncertain write, use list_item_comments before retrying to avoid duplicates.',
    { ...comment, isBlocker: { type: 'boolean', default: false, description: 'Legacy equivalent of kanban_add_blocker when true. Requires council review.' } }, ['itemId', 'body']),
  tool('set_comment_blocker', 'Update a top-level comment on its own card. Mark and reopen submit the existing comment for the same council review as kanban_add_blocker. Continue on resolve only. Unmark removes the flag. Resolve and reopen require a marked blocker. Returns the updated comment without changing its body or card status.',
    { itemId: id, commentId: id, action: { type: 'string', enum: ['mark', 'unmark', 'resolve', 'reopen'] } },
    ['itemId', 'commentId', 'action']),
  tool('list_blockers', 'List open top-level blockers on a card. For a top-level epic, includes its own blockers first, then active direct children across boards in card ID order. Board-restricted sessions only see their selected board. Comments on each card are oldest first. Returns itemId, boardId, referenceNumber, reference, title, commentId, createdAt, reason and blockerExecutionId. Use each result’s itemId and commentId with kanban_set_comment_blocker.' + paged,
    { itemId: id, ...pagination }, ['itemId']),
  tool('search_items',
    'Search Kanban items (UI cards), including epics and child tasks. Query is trimmed and must be nonempty. Always uses fuzzy search with literal text, not SQL wildcard or regular-expression syntax. No mode toggle. Fields is a nonempty subset of title, description and comments (including replies), default title and description. Archived is active, archived or all, default active. Omit boardId to use the authenticated session current workspace board without creating it. A missing board returns empty results. An explicit boardId must exist and searches only that board. Internal selected-board scope also applies when boardId is omitted. Returns one result per card with id, title, board, column, parent, epic, archivedAt, matchedFields and snippets. Limit defaults to 50, maximum 100, offset defaults to 0. Pass the complete next object as the next call arguments until next is null. Concurrent changes can shift pages.',
    { query: { type: 'string', minLength: 1, pattern: '\\S' }, boardId: id, fields: searchFields,
      archived: { type: 'string', enum: ['active', 'archived', 'all'], default: 'active' },
      limit: { ...pagination.limit, default: 50 }, offset: { ...offset, default: 0 } }, ['query']),
  tool('create_item', 'Create 1 to 100 Kanban cards on one board. Pass a one-item list for a single card. Each card is appended in its column and scope. Set epic to true for an epic or parentId for a child task. The author defaults to Harness. Returns created cards in input order. On error, stops at failedIndex (zero-based) and returns the confirmed cards in items. Check the board before retrying an uncertain write.',
    { boardId, items: { type: 'array', minItems: 1, maxItems: 100, items: schema({
      columnId: id, title: { ...title, pattern: '\\S' }, description, parentId: createParentId, epic: { type: 'boolean' },
      authorName: { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' },
    }, ['columnId', 'title']) } }, ['items']),
  tool('update_item', 'Edit a Kanban item (UI card) by reading its current fields, then saving through save_card_with_parent. The save is atomic, but the read and save are separate operations: concurrent edits between them can be overwritten. Omitted fields are preserved from that read. Set parentId: null to unparent. Column may be on another board. Scope changes append. Cards with children must remain top-level epics. Restore before moving archived cards.',
    { itemId: id, title, description, columnId: id, parentId: editParentId, epic: { type: 'boolean' } }, ['itemId']),
  tool('move_item', 'Move or reorder a Kanban item (UI card) between columns, boards or task parents using move_card/move_task. Omitted column/parent preserves it. Null parent removes it. Omit beforeItemId or use null to append. The before item must share the target column and parent/epic scope. Restore archived items first. For a top-level epic parent change use update_item first. This moves one card, not its children. Epic row order uses move_epic.',
    { itemId: id, columnId: id, parentId: editParentId, beforeItemId: nullableId }, ['itemId']),
  tool('archive_item', 'Archive a Kanban item (UI card) using the existing UI archive operation without deleting it.', { itemId: id }, ['itemId']),
  tool('restore_item', 'Restore an archived Kanban item (UI card), appending it in its column and parent scope.', { itemId: id }, ['itemId']),
  tool('list_epics', 'List persistent epic rows in board order with epic card summaries. Includes parents referenced by tasks on this board even when the parent is on another board. The backend retains inactive or archived rows, so this is ordering metadata, not a filtered list of active epics. Use list_items for active cards and children.' + paged,
    { boardId, ...pagination }),
  tool('move_epic', 'Reorder an existing epic row on a board using move_epic_row. Does not change card status or move children. Omit beforeEpicId or use null to append. Both epic IDs must have rows on this board.',
    { boardId, epicId: id, beforeEpicId: nullableId }, ['epicId']),
]


const createItems = async ({ boardId, items }, createItem) => {
  const created = []
  for (const item of items) {
    try {
      created.push(await createItem({ ...item, boardId }))
    } catch (error) {
      return { items: created, failedIndex: created.length, error: error.message }
    }
  }
  return { items: created }
}

module.exports = { tools, createItems }
