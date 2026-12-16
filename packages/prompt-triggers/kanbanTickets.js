import { kanbanId } from './triggers/kanbanIds.js'

export const itemFields = 'id referenceNumber title columnId parentId epic position archivedAt userByAuthorId { id name }'
export const itemDetails = `${itemFields} description boardColumnByColumnId { boardId }`
export const commentFields = 'id cardId body createdAt userByAuthorId { id name } isBlocker blockerResolved blockerExecutionId blockerReason'
export const pageFields = 'pageInfo { hasNextPage }'

export const withReferences = value => {
  if (Array.isArray(value)) return value.map(withReferences)
  if (!value || typeof value !== 'object') return value
  const out = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withReferences(item)]))
  if (Number.isInteger(out.referenceNumber) && out.referenceNumber > 0) {
    out.reference = `Harness ${out.referenceNumber}`
    if (out.id) out.kanbanId = kanbanId(out.id)
  }
  return out
}

export const createKanbanRequest = (publicUrl, signal) => async (query, variables = {}) => {
  let response
  try {
    const timeout = AbortSignal.timeout(15000)
    response = await fetch(`${publicUrl}/kanban-api/graphql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
  } catch (error) {
    signal?.throwIfAborted()
    throw new Error(`Kanban API request failed: ${error.message}. A timed-out write may have completed. Read before retrying.`)
  }
  if (!response.ok) throw new Error(`Kanban API returned HTTP ${response.status}`)
  const result = await response.json()
  if (result.errors?.length) throw new Error(result.errors.map(error => error.message).join('\n'))
  if (!result.data) throw new Error('Kanban API returned no data')
  return withReferences(result.data)
}

// Fetch comments with their cards during preparation. Only very long threads
// need further requests. Keep this data separate from the card tool's JSON.
const preparationFields = `${itemFields} description boardColumnByColumnId { boardId title }
  comments: cardCommentsByCardId(first: 100, orderBy: [CREATED_AT_ASC, ID_ASC]) {
    nodes { ${commentFields} } ${pageFields}
  }`

const readCard = async (request, node, context) => {
  const { boardColumnByColumnId, comments, ...card } = node
  if (context) {
    context.columnTitles[card.columnId] = boardColumnByColumnId.title
    const entries = [...comments.nodes]
    let more = comments.pageInfo.hasNextPage
    while (more) {
      const { allCardComments } = await request(`query MoreComments($id: UUID!, $offset: Int!) {
        allCardComments(condition: { cardId: $id }, first: 100, offset: $offset, orderBy: [CREATED_AT_ASC, ID_ASC]) {
          nodes { ${commentFields} } ${pageFields}
        }
      }`, { id: card.id, offset: entries.length })
      if (!allCardComments.nodes.length && allCardComments.pageInfo.hasNextPage) throw new Error('Empty Kanban comment page')
      entries.push(...allCardComments.nodes)
      more = allCardComments.pageInfo.hasNextPage
    }
    context.commentsByCardId[card.id] = entries
  }
  return { ...card, boardId: boardColumnByColumnId.boardId }
}

export const getEpicTasks = async (request, epicId, boardId, context) => {
  const tasks = []
  let offset = 0
  while (true) {
    const { allCards } = await request(`query EpicTasks($id: UUID!, $offset: Int!) {
      allCards(condition: { parentId: $id }, first: 100, offset: $offset, orderBy: [COLUMN_ID_ASC, POSITION_ASC, ID_ASC]) {
        nodes { ${context ? preparationFields : itemDetails} } ${pageFields}
      }
    }`, { id: epicId, offset })
    for (const node of allCards.nodes) {
      if (!boardId || node.boardColumnByColumnId.boardId === boardId.toLowerCase()) {
        tasks.push(await readCard(request, node, context))
      }
    }
    if (!allCards.pageInfo.hasNextPage) return tasks
    if (!allCards.nodes.length) throw new Error('Empty Kanban task page')
    offset += allCards.nodes.length
  }
}

export const getKanbanSnapshot = async ({ publicUrl, itemId, boardId, signal, preparation = false }) => {
  const request = createKanbanRequest(publicUrl, signal)
  const { cardById } = await request(`query Item($id: UUID!) {
    cardById(id: $id) { ${preparation ? preparationFields : itemDetails} }
  }`, { id: itemId })
  if (!cardById || (boardId && cardById.boardColumnByColumnId.boardId !== boardId.toLowerCase())) return null
  const context = preparation ? { columnTitles: {}, commentsByCardId: {} } : null
  const ticket = await readCard(request, cardById, context)
  if (ticket.epic && !ticket.parentId) ticket.tasks = await getEpicTasks(request, ticket.id, boardId, context)
  return { ticket, context }
}

export const getKanbanTicket = async options => (await getKanbanSnapshot(options))?.ticket ?? null
