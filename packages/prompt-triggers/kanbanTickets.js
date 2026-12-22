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

const resolveKanbanEndpoint = target => {
  if (target && typeof target === 'object') {
    if (target.kanbanUrl) return `${target.kanbanUrl.replace(/\/+$/, '')}/graphql`
    return `${(target.publicUrl || '').replace(/\/+$/, '')}/kanban-api/graphql`
  }
  return `${(target || '').replace(/\/+$/, '')}/kanban-api/graphql`
}

export const createKanbanRequest = (target, signal) => {
  const endpoint = resolveKanbanEndpoint(target)
  return async (query, variables = {}) => {
    let response
    try {
      const timeout = AbortSignal.timeout(15000)
      response = await fetch(endpoint, {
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
}

// Fetch comments with their cards for prompt snapshots. Only very long threads
// need further requests. The card tools still use itemDetails.
const snapshotFields = `${itemFields} description boardColumnByColumnId { boardId title }
  comments: cardCommentsByCardId(first: 100, orderBy: [CREATED_AT_ASC, ID_ASC]) {
    nodes { ${commentFields} } ${pageFields}
  }`

const readCard = async (request, node) => {
  const { boardColumnByColumnId, comments, ...card } = node
  if (comments) {
    card.columnTitle = boardColumnByColumnId.title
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
    card.comments = entries
  }
  return { ...card, boardId: boardColumnByColumnId.boardId }
}

export const getEpicTasks = async (request, epicId, boardId, includeComments = false) => {
  const tasks = []
  let offset = 0
  while (true) {
    const { allCards } = await request(`query EpicTasks($id: UUID!, $offset: Int!) {
      allCards(condition: { parentId: $id }, first: 100, offset: $offset, orderBy: [COLUMN_ID_ASC, POSITION_ASC, ID_ASC]) {
        nodes { ${includeComments ? snapshotFields : itemDetails} } ${pageFields}
      }
    }`, { id: epicId, offset })
    for (const node of allCards.nodes) {
      if (!boardId || node.boardColumnByColumnId.boardId === boardId.toLowerCase()) {
        tasks.push(await readCard(request, node))
      }
    }
    if (!allCards.pageInfo.hasNextPage) return tasks
    if (!allCards.nodes.length) throw new Error('Empty Kanban task page')
    offset += allCards.nodes.length
  }
}

export const getKanbanSnapshot = async ({ kanbanUrl, publicUrl, itemId, referenceNumber, boardId, referenceBoardId, signal, includeComments = true }) => {
  const request = createKanbanRequest(kanbanUrl ? { kanbanUrl } : publicUrl, signal)
  const fields = includeComments ? snapshotFields : itemDetails
  const node = referenceNumber === undefined
    ? (await request(`query Item($id: UUID!) {
      cardById(id: $id) { ${fields} }
    }`, { id: itemId })).cardById
    : (await request(`query Reference($referenceNumber: Int!) {
      allCards(condition: { referenceNumber: $referenceNumber }, first: 1) { nodes { ${fields} } }
    }`, { referenceNumber })).allCards.nodes[0]
  if (!node) return null
  const owner = node.boardColumnByColumnId.boardId
  if (boardId && owner !== boardId.toLowerCase()) return null
  if (referenceBoardId && owner !== referenceBoardId.toLowerCase()) return null
  const ticket = await readCard(request, node)
  if (ticket.epic && !ticket.parentId) ticket.tasks = await getEpicTasks(request, ticket.id, boardId, includeComments)
  return ticket
}

export const getKanbanTicket = options => getKanbanSnapshot({ ...options, includeComments: false })
