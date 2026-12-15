const config = require('../config')
const sessions = require('../store/sessionStore')
const workspaces = require('../store/workspaceStore')

const createKanban = () => {
  const boardFields = 'id title externalId'
  const columnFields = 'id boardId title position'
  const itemFields = 'id referenceNumber title columnId parentId epic position archivedAt userByAuthorId { id name }'
  const itemDetails = `${itemFields} description boardColumnByColumnId { boardId }`
  const commentFields = 'id cardId body createdAt userByAuthorId { id name } isBlocker blockerResolved blockerExecutionId blockerReason'
  const pageFields = 'pageInfo { hasNextPage }'

  const withReferences = value => {
    if (Array.isArray(value)) return value.map(withReferences)
    if (!value || typeof value !== 'object') return value
    const out = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withReferences(item)]))
    if (Number.isInteger(out.referenceNumber) && out.referenceNumber > 0) out.reference = `Harness ${out.referenceNumber}`
    return out
  }

  const request = async (query, variables = {}) => {
    let response
    try {
      response = await fetch(`${config.publicUrl}/kanban-api/graphql`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(15000),
      })
    } catch (error) {
      throw new Error(`Kanban API request failed: ${error.message}. A timed-out write may have completed. Read before retrying.`)
    }
    if (!response.ok) throw new Error(`Kanban API returned HTTP ${response.status}`)
    const result = await response.json()
    if (result.errors?.length) throw new Error(result.errors.map(error => error.message).join('\n'))
    if (!result.data) throw new Error('Kanban API returned no data')
    return withReferences(result.data)
  }

  const required = (value, label) => {
    if (!value) throw new Error(`${label} not found`)
    return value
  }
  const titleValue = (value) => {
    if (!value.trim()) throw new Error('Title must not be blank')
    return value.trim()
  }
  const page = (connection, offset, limit) => ({
    items: connection.nodes,
    next: connection.pageInfo.hasNextPage ? { offset: offset + limit } : null,
  })
  const mutate = async (field, type, input, entity, fields) => {
    const data = await request(`mutation Change($input: ${type}!) {
      ${field}(input: $input) { ${entity} { ${fields} } }
    }`, { input })
    return required(data[field]?.[entity], entity)
  }
  const getBoard = async ({ boardId }) => {
    const data = await request(`query Board($id: UUID!) { boardById(id: $id) { ${boardFields} } }`, { id: boardId })
    return required(data.boardById, 'Board')
  }
  const getColumn = async (columnId, boardId) => {
    const data = await request(`query Column($id: UUID!) { boardColumnById(id: $id) { ${columnFields} } }`, { id: columnId })
    const column = required(data.boardColumnById, 'Column')
    if (boardId && column.boardId !== boardId.toLowerCase()) throw new Error('Column does not belong to the specified board')
    return column
  }
  const getItem = async ({ itemId }) => {
    const data = await request(`query Item($id: UUID!) { cardById(id: $id) { ${itemDetails} } }`, { id: itemId })
    const { boardColumnByColumnId, ...item } = required(data.cardById, 'Item')
    return { ...item, boardId: boardColumnByColumnId.boardId }
  }
  const getEpic = async ({ epicId, includeTasks = true, boardId }) => {
    const data = await request(`query Epic($id: UUID!) {
      allCards(condition: { id: $id, epic: true, parentId: null }, first: 1) {
        nodes { ${itemDetails} }
      }
    }`, { id: epicId })
    const { boardColumnByColumnId, ...item } = required(data.allCards.nodes[0], 'Epic')
    const epic = { ...item, boardId: boardColumnByColumnId.boardId }
    if (boardId && epic.boardId !== boardId.toLowerCase()) throw new Error('Epic does not belong to the specified board')
    if (!includeTasks) return epic

    return { ...epic, tasks: await getEpicTasks(epic.id, boardId) }
  }
  const getEpicTasks = async (epicId, boardId) => {
    const tasks = []
    let next = { offset: 0 }
    while (next) {
      const result = await request(`query EpicTasks($id: UUID!, $offset: Int!) {
        allCards(condition: { parentId: $id }, first: 100, offset: $offset, orderBy: [COLUMN_ID_ASC, POSITION_ASC, ID_ASC]) {
          nodes { ${itemDetails} } ${pageFields}
        }
      }`, { id: epicId, offset: next.offset })
      const resultPage = page(result.allCards, next.offset, 100)
      for (const { boardColumnByColumnId, ...task } of resultPage.items) {
        const taskBoardId = boardColumnByColumnId.boardId
        if (!boardId || taskBoardId === boardId.toLowerCase()) tasks.push({ ...task, boardId: taskBoardId })
      }
      next = resultPage.next
    }
    return tasks
  }
  const getReference = async ({ referenceNumber, boardId }) => {
    if (!Number.isInteger(referenceNumber) || referenceNumber < 1 || referenceNumber > 2147483647) throw new Error('Invalid Kanban reference number')
    const data = await request(`query Reference($referenceNumber: Int!) {
      allCards(condition: { referenceNumber: $referenceNumber }, first: 1) {
        nodes { ${itemDetails} }
      }
    }`, { referenceNumber })
    const found = data.allCards.nodes[0]
    if (!found || (boardId && found.boardColumnByColumnId.boardId !== boardId.toLowerCase())) return null
    const { boardColumnByColumnId, ...item } = found
    return { ...item, boardId: boardColumnByColumnId.boardId,
      ...(item.epic && !item.parentId ? { tasks: await getEpicTasks(item.id, boardColumnByColumnId.boardId) } : {}) }
  }
  const listItemComments = async ({ itemId, limit = 50, offset = 0 }) => {
    await getItem({ itemId })
    const data = await request(`query ItemComments($id: UUID!, $limit: Int!, $offset: Int!) {
      allCardComments(condition: { cardId: $id }, first: $limit, offset: $offset, orderBy: [CREATED_AT_ASC, ID_ASC]) {
        nodes { ${commentFields} } ${pageFields}
      }
    }`, { id: itemId, limit, offset })
    return page(data.allCardComments, offset, limit)
  }
  const findComment = async commentId => {
    const data = await request(`query Comment($id: UUID!) { cardCommentById(id: $id) { ${commentFields} } }`, { id: commentId })
    return data.cardCommentById
  }
  const addItemComment = async ({
    itemId, body, authorName = 'Harness', commentId, isBlocker = false, blockerExecutionId = null, blockerReason = null,
  }) => {
    if (typeof body !== 'string' || !body.trim() || body.length > 20000) throw new Error('Comment body must contain 1 to 20,000 characters and not be blank')
    if (typeof authorName !== 'string' || !authorName.trim() || authorName.length > 100) throw new Error('Author name must contain 1 to 100 characters and not be blank')
    if (typeof isBlocker !== 'boolean') throw new Error('Invalid isBlocker')
    if (commentId !== undefined && (typeof commentId !== 'string' || !/^[0-9a-f-]{36}$/i.test(commentId))) throw new Error('Invalid comment identity')
    const item = await getItem({ itemId })
    const author = await mutate('signIn', 'SignInInput', { userName: authorName.trim() }, 'user', 'id name')
    const existing = async () => {
      const comment = await findComment(commentId)
      if (comment && (comment.cardId !== item.id || comment.body !== body.trim() || comment.userByAuthorId?.id !== author.id)) throw new Error('Comment identity conflict')
      // A retry must preserve any blocker changes made since the original write.
      return comment
    }
    if (commentId) {
      const comment = await existing()
      if (comment) return comment
    }
    try {
      const cardComment = {
        ...(commentId ? { id: commentId } : {}), cardId: item.id, body: body.trim(), authorId: author.id,
        isBlocker, blockerExecutionId, blockerReason,
      }
      return await mutate('createCardComment', 'CreateCardCommentInput', { cardComment }, 'cardComment', commentFields)
    } catch (error) {
      if (commentId) {
        const comment = await existing()
        if (comment) return comment
      }
      throw error
    }
  }
  const setCommentBlocker = async ({ itemId, commentId, action }) => {
    if (!['mark', 'unmark', 'resolve', 'reopen'].includes(action)) throw new Error('Invalid blocker action')
    const comment = required(await findComment(commentId), 'Comment')
    if (comment.cardId !== itemId.toLowerCase()) throw new Error('Comment does not belong to the specified item')
    const changeMark = action === 'mark' || action === 'unmark'
    if (!changeMark && !comment.isBlocker) throw new Error('Only a blocker can be resolved or reopened')
    const cardCommentPatch = changeMark
      ? { isBlocker: action === 'mark', blockerResolved: false }
      : { blockerResolved: action === 'resolve' }
    return mutate('updateCardCommentById', 'UpdateCardCommentByIdInput', { id: comment.id, cardCommentPatch }, 'cardComment', commentFields)
  }
  const listBlockers = async ({ itemId, limit = 50, offset = 0, boardId }) => {
    const open = 'isBlocker: true, blockerResolved: false'
    const blockerFields = 'id body blockerReason blockerExecutionId createdAt'
    const cardFields = `id referenceNumber title boardColumnByColumnId { boardId }
      blockers: cardCommentsByCardId(condition: { ${open} }, first: 1, orderBy: [CREATED_AT_ASC, ID_ASC]) {
        totalCount nodes { ${blockerFields} }
      }`
    const data = await request(`query BlockerItem($id: UUID!) {
      cardById(id: $id) { epic parentId ${cardFields} }
    }`, { id: itemId })
    const item = required(data.cardById, 'Item')
    if (boardId && item.boardColumnByColumnId.boardId !== boardId.toLowerCase()) throw new Error('Item does not belong to the specified board')

    // Apply the offset across open comments, skipping entire cards when possible.
    const items = []
    let skip = offset
    const appendCard = async card => {
      const { totalCount, nodes } = card.blockers
      if (skip >= totalCount) {
        skip -= totalCount
        return false
      }
      const remaining = limit - items.length
      if (!remaining) return true
      const count = Math.min(remaining, totalCount - skip)
      let comments = nodes
      if (skip || count > 1) {
        const result = await request(`query OpenBlockers($id: UUID!, $limit: Int!, $offset: Int!) {
          allCardComments(condition: { cardId: $id, ${open} }, first: $limit, offset: $offset, orderBy: [CREATED_AT_ASC, ID_ASC]) {
            nodes { ${blockerFields} }
          }
        }`, { id: card.id, limit: count, offset: skip })
        comments = result.allCardComments.nodes
      }
      for (const comment of comments) {
        items.push({
          itemId: card.id, boardId: card.boardColumnByColumnId.boardId, referenceNumber: card.referenceNumber,
          reference: card.reference, title: card.title, commentId: comment.id, createdAt: comment.createdAt,
          reason: comment.blockerReason?.trim() || comment.body, blockerExecutionId: comment.blockerExecutionId,
        })
      }
      const more = skip + count < totalCount
      skip = 0
      return more
    }
    const next = { offset: offset + limit }
    if (await appendCard(item)) return { items, next }
    if (item.epic && !item.parentId) {
      let childPage = { offset: 0 }
      while (childPage) {
        const result = await request(`query BlockerChildren($id: UUID!, $offset: Int!) {
          allCards(condition: { parentId: $id, archivedAt: null }, first: 100, offset: $offset, orderBy: [ID_ASC]) {
            nodes { ${cardFields} } ${pageFields}
          }
        }`, { id: item.id, offset: childPage.offset })
        const children = page(result.allCards, childPage.offset, 100)
        for (const child of children.items) {
          if (boardId && child.boardColumnByColumnId.boardId !== boardId.toLowerCase()) continue
          if (await appendCard(child)) return { items, next }
        }
        childPage = children.next
      }
    }
    return { items, next: null }
  }
  const getWorkspaceKanban = async (context, { create = false }) => {
    const session = required(await sessions.loadSessionAsync(context.sessionId, config.writeDir), 'Authenticated session')
    if (session.internalRole === 'kanban-assistant') {
      const target = required(session.kanbanTarget, 'Kanban target')
      const board = await getBoard({ boardId: target.boardId })
      if ((board.externalId || null) !== target.workspaceId) throw new Error('Target board workspace changed')
      return { workspaceId: target.workspaceId, workspaceName: target.workspaceName, board }
    }
    if (!session.workspaceId) throw new Error('Authenticated session has no workspace')
    const workspace = required(await workspaces.loadWorkspaceAsync(session.workspaceId, config.writeDir), 'Session workspace')
    const data = await request(`query WorkspaceBoard($condition: BoardCondition!) {
      allBoards(condition: $condition, first: 1) { nodes { ${boardFields} } }
    }`, { condition: { externalId: workspace.id } })
    let board = data.allBoards.nodes[0] || null
    if (!board && create) {
      board = await mutate('getOrCreateBoard', 'GetOrCreateBoardInput',
        { externalKey: workspace.id, boardTitle: workspace.name }, 'board', boardFields)
    }
    return { workspaceId: workspace.id, workspaceName: workspace.name, board }
  }
  const listBoards = async ({ limit = 50, offset = 0 }) => {
    const data = await request(`query Boards($limit: Int!, $offset: Int!) {
      allBoards(first: $limit, offset: $offset, orderBy: [CREATED_AT_ASC, ID_ASC]) {
        nodes { ${boardFields} } ${pageFields}
      }
    }`, { limit, offset })
    return page(data.allBoards, offset, limit)
  }
  const listColumns = async ({ boardId, limit = 50, offset = 0 }) => {
    const data = await request(`query Columns($id: UUID!, $limit: Int!, $offset: Int!) {
      boardById(id: $id) { boardColumnsByBoardId(first: $limit, offset: $offset, orderBy: [POSITION_ASC, ID_ASC]) {
        nodes { ${columnFields} } ${pageFields}
      } }
    }`, { id: boardId, limit, offset })
    return page(required(data.boardById, 'Board').boardColumnsByBoardId, offset, limit)
  }
  const searchItems = async (context, { query, boardId, fields = ['title', 'description'], archived = 'active', limit = 50, offset = 0 }) => {
    if (typeof query !== 'string' || !query.trim()) throw new Error('Query must not be blank')
    if (!Array.isArray(fields) || !fields.length || fields.some(field => !['title', 'description', 'comments'].includes(field))
      || new Set(fields).size !== fields.length) throw new Error('Fields must be a nonempty subset of title, description and comments')
    if (!['active', 'archived', 'all'].includes(archived)) throw new Error('Invalid archived filter')
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Limit must be an integer from 1 to 100')
    if (!Number.isInteger(offset) || offset < 0 || offset > 2147483647) throw new Error('Offset must be an integer from 0 to 2147483647')
    const board = boardId === undefined
      ? (await getWorkspaceKanban(context, { create: false })).board
      : await getBoard({ boardId })
    if (!board) return { boardId: null, items: [], next: null }
    const args = { query: query.trim(), boardId: board.id, fields, archived, limit, offset }
    const data = await request(`query SearchItems($query: String!, $boardId: UUID!, $fields: [String!]!,
      $archived: String!, $limit: Int!, $offset: Int!) {
      searchItems(searchQuery: $query, searchBoardId: $boardId, searchFields: $fields,
        searchArchived: $archived, searchLimit: $limit, searchOffset: $offset)
    }`, args)
    const payload = required(data.searchItems, 'Search result')
    const result = withReferences(typeof payload === 'string' ? JSON.parse(payload) : payload)
    return { ...result, boardId: board.id, next: result.next ? { ...args, offset: result.next.offset } : null }
  }
  const listItems = async ({ boardId, columnId, parentId, epic, archived = 'active', limit = 50, columnOffset = 0, itemOffset = 0 }) => {
    if (columnId) await getColumn(columnId, boardId)
    const condition = {
      ...(parentId === undefined ? {} : { parentId }),
      ...(epic === undefined ? {} : { epic }),
      ...(archived === 'active' ? { archivedAt: null } : {}),
    }
    // Page one column at a time so large boards never expand into unbounded nested results.
    const data = await request(`query Items($id: UUID!, $column: BoardColumnCondition!, $condition: CardCondition!,
      $limit: Int!, $columnOffset: Int!, $itemOffset: Int!) {
      boardById(id: $id) { boardColumnsByBoardId(condition: $column, first: 1, offset: $columnOffset, orderBy: [POSITION_ASC, ID_ASC]) {
        ${pageFields} nodes { id title cardsByColumnId(condition: $condition, first: $limit, offset: $itemOffset, orderBy: [POSITION_ASC, ID_ASC]) {
          nodes { ${itemFields} } ${pageFields}
        } }
      } }
    }`, { id: boardId, column: columnId ? { id: columnId } : {}, condition, limit, columnOffset, itemOffset })
    const columns = required(data.boardById, 'Board').boardColumnsByBoardId
    const column = columns.nodes[0]
    if (!column) return { boardId, column: null, items: [], next: null }
    const cards = column.cardsByColumnId
    return {
      boardId,
      column: { id: column.id, title: column.title },
      items: archived === 'archived' ? cards.nodes.filter(item => item.archivedAt !== null) : cards.nodes,
      next: cards.pageInfo.hasNextPage ? { columnOffset, itemOffset: itemOffset + limit }
        : columns.pageInfo.hasNextPage ? { columnOffset: columnOffset + 1, itemOffset: 0 } : null,
    }
  }
  const listEpics = async ({ boardId, limit = 50, offset = 0 }) => {
    const data = await request(`query Epics($id: UUID!, $limit: Int!, $offset: Int!) {
      boardById(id: $id) { epicRowsByBoardId(first: $limit, offset: $offset, orderBy: [POSITION_ASC, ID_ASC]) {
        nodes { id epicId position item: cardByEpicId { ${itemFields} } } ${pageFields}
      } }
    }`, { id: boardId, limit, offset })
    return page(required(data.boardById, 'Board').epicRowsByBoardId, offset, limit)
  }
  const createItem = async ({ boardId, columnId, title, description = '', parentId = null, epic = false, authorName = 'Harness' }) => {
    const savedTitle = titleValue(title)
    if (!authorName.trim()) throw new Error('Author name must not be blank')
    await getColumn(columnId, boardId)
    const author = await mutate('signIn', 'SignInInput', { userName: authorName.trim() }, 'user', 'id name')
    return mutate('createCard', 'CreateCardInput',
      { card: { columnId, title: savedTitle, description, parentId, epic, authorId: author.id } }, 'card', itemDetails)
  }
  const updateItem = async ({ itemId, title, description, columnId, parentId, epic }) => {
    if ([title, description, columnId, parentId, epic].every(value => value === undefined)) throw new Error('Provide at least one item field to update')
    const item = await getItem({ itemId })
    if (item.archivedAt && ((columnId !== undefined && columnId.toLowerCase() !== item.columnId)
      || (parentId !== undefined && (parentId === null ? null : parentId.toLowerCase()) !== item.parentId))) {
      throw new Error('Restore this item before moving it')
    }
    return mutate('saveCardWithParent', 'SaveCardWithParentInput', {
      cardId: itemId,
      cardTitle: title === undefined ? item.title : titleValue(title),
      cardDescription: description === undefined ? item.description : description,
      targetColumnId: columnId === undefined ? item.columnId : columnId,
      parentCardId: parentId === undefined ? item.parentId : parentId,
      cardEpic: epic === undefined ? item.epic : epic,
    }, 'card', itemDetails)
  }
  const moveItem = async ({ itemId, columnId, parentId, beforeItemId = null }) => {
    const item = await getItem({ itemId })
    const targetColumnId = columnId === undefined ? item.columnId : columnId
    const parentCardId = parentId === undefined ? item.parentId : parentId
    if (item.epic && item.parentId === null) {
      if (parentCardId !== null) throw new Error('Use kanban_update_item to change a top-level epic into a child task first')
      return mutate('moveCard', 'MoveCardInput', { cardId: itemId, targetColumnId, beforeCardId: beforeItemId }, 'card', itemDetails)
    }
    return mutate('moveTask', 'MoveTaskInput',
      { cardId: itemId, targetColumnId, parentCardId, beforeCardId: beforeItemId }, 'card', itemDetails)
  }

  return {
    getWorkspaceKanban, listBoards, getBoard, getColumn, listColumns, searchItems, listItems, getItem, getEpic, getReference, createItem, updateItem, moveItem, listEpics,
    listItemComments, addItemComment, setCommentBlocker, listBlockers,
    moveItemColumn: ({ itemId, columnId }) => mutate('moveCard', 'MoveCardInput',
      { cardId: itemId, targetColumnId: columnId, beforeCardId: null }, 'card', itemDetails),
    createBoard: ({ title }) => mutate('createBoard', 'CreateBoardInput', { board: { title: titleValue(title) } }, 'board', boardFields),
    updateBoard: ({ boardId, title }) => mutate('updateBoardById', 'UpdateBoardByIdInput', { id: boardId, boardPatch: { title: titleValue(title) } }, 'board', boardFields),
    deleteBoard: ({ boardId }) => mutate('deleteBoardById', 'DeleteBoardByIdInput', { id: boardId }, 'board', 'id title'),
    createColumn: ({ boardId, title }) => mutate('createBoardColumn', 'CreateBoardColumnInput', { boardColumn: { boardId, title: titleValue(title) } }, 'boardColumn', columnFields),
    updateColumn: ({ columnId, title }) => mutate('updateBoardColumnById', 'UpdateBoardColumnByIdInput', { id: columnId, boardColumnPatch: { title: titleValue(title) } }, 'boardColumn', columnFields),
    moveColumn: ({ columnId, beforeColumnId = null }) => mutate('moveColumn', 'MoveColumnInput', { columnId, beforeColumnId }, 'boardColumn', columnFields),
    deleteColumn: ({ columnId }) => mutate('deleteBoardColumnById', 'DeleteBoardColumnByIdInput', { id: columnId }, 'boardColumn', 'id title'),
    archiveItem: ({ itemId }) => mutate('archiveCard', 'ArchiveCardInput', { cardId: itemId }, 'card', itemDetails),
    restoreItem: ({ itemId }) => mutate('restoreCard', 'RestoreCardInput', { cardId: itemId }, 'card', itemDetails),
    moveEpic: ({ boardId, epicId, beforeEpicId = null }) => mutate('moveEpicRow', 'MoveEpicRowInput',
      { targetBoardId: boardId, epicCardId: epicId, beforeEpicId }, 'epicRow', 'id boardId epicId position'),
  }
}

module.exports = createKanban()
