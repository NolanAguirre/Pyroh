import { useWorkspaceApi } from '../../common/workspaceApi'
import { createClient } from './client'
import { createAttachmentApi } from './attachmentApi'

const USER_FIELDS = '__typename id name'
const CARD_FIELDS = `__typename id referenceNumber title description columnId parentId epic position archivedAt userByAuthorId { ${USER_FIELDS} }`
const COLUMN_FIELDS = `__typename id title cardsByColumnId(orderBy: [POSITION_ASC, ID_ASC]) { nodes { ${CARD_FIELDS} } }`
const BOARD_FIELDS = `__typename id externalId title epicRowsByBoardId(orderBy: [POSITION_ASC, ID_ASC]) { nodes { __typename id epicId position } } boardColumnsByBoardId(orderBy: [POSITION_ASC, ID_ASC]) { nodes { ${COLUMN_FIELDS} } }`
const REPLY_FIELDS = `__typename id body createdAt userByAuthorId { ${USER_FIELDS} }`
const BLOCKER_FIELDS = 'id cardId body isBlocker blockerResolved blockerExecutionId blockerReason'
const OPEN_BLOCKERS = 'condition: { isBlocker: true, blockerResolved: false }'
const BLOCKER_COMMENTS = `cardCommentsByCardId(${OPEN_BLOCKERS}, orderBy: [CREATED_AT_ASC, ID_ASC]) { nodes { ${BLOCKER_FIELDS} } }`
const COMMENT_FIELDS = `__typename ${BLOCKER_FIELDS} createdAt userByAuthorId { ${USER_FIELDS} }
  commentRepliesByCommentId(orderBy: [CREATED_AT_ASC, ID_ASC]) { nodes { ${REPLY_FIELDS} } }`

export const BOARDS_QUERY = `query Boards {
  allBoards(orderBy: [CREATED_AT_ASC, ID_ASC]) { nodes { ${BOARD_FIELDS} } }
  openBlockers: allCardComments(${OPEN_BLOCKERS}) { nodes { cardId } }
}`
export const BOARD_STATUS_QUERY = `query BoardStatus($id: UUID!) {
  boardById(id: $id) {
    boardColumnsByBoardId(orderBy: [POSITION_ASC, ID_ASC]) {
      nodes { id cardsByColumnId(orderBy: [POSITION_ASC, ID_ASC]) { nodes { id } } }
    }
  }
}`
export const BLOCKERS_QUERY = `query CardBlockers($cardId: UUID!) {
  cardById(id: $cardId) {
    id referenceNumber title ${BLOCKER_COMMENTS}
    cardsByParentId(condition: { archivedAt: null }, orderBy: [POSITION_ASC, ID_ASC]) {
      nodes { id referenceNumber title boardColumnByColumnId { boardId } ${BLOCKER_COMMENTS} }
    }
  }
}`
export const COMMENTS_QUERY = `query Comments($cardId: UUID!) {
  allCardComments(condition: { cardId: $cardId }, orderBy: [CREATED_AT_ASC, ID_ASC]) { nodes { ${COMMENT_FIELDS} } }
}`

const createKanbanApi = base => {
  const client = createClient(`${base}graphql`)
  const mutate = async (field, type, input, selection, boardId) => {
    if (!selection) {
      const entity = type.includes('Column') ? 'boardColumn' : type.includes('Board') ? 'board' : 'card'
      const fields = field.startsWith('delete') ? '__typename id'
        : entity === 'board' ? BOARD_FIELDS : entity === 'boardColumn' ? COLUMN_FIELDS : CARD_FIELDS
      selection = `${entity} { ${fields} }`
    }
    // Returning the affected board's connections updates membership and ordering
    // in the same mutation response, including both columns when a card moves.
    return client.mutate({
      mutation: `mutation Change($input: ${type}!${boardId ? ', $boardId: UUID!' : ''}) {
        ${field}(input: $input) { __typename ${selection}
          ${boardId ? `query { __typename boardById(id: $boardId) { ${BOARD_FIELDS} } }` : ''}
        }
      }`,
      variables: { input, ...(boardId ? { boardId } : {}) },
    })
  }
  const moveCard = (cardId, targetColumnId, beforeCardId, boardId) => mutate('moveCard', 'MoveCardInput',
    { cardId, targetColumnId, beforeCardId }, undefined, boardId)
  const moveTask = (cardId, targetColumnId, parentCardId, beforeCardId, boardId) => mutate('moveTask', 'MoveTaskInput',
    { cardId, targetColumnId, parentCardId, beforeCardId }, undefined, boardId)
  const moveEpicRow = (targetBoardId, epicCardId, beforeEpicId) => mutate('moveEpicRow', 'MoveEpicRowInput',
    { targetBoardId, epicCardId, beforeEpicId }, 'epicRow { __typename id epicId position }', targetBoardId)
  const archiveCard = (cardId, boardId) => mutate('archiveCard', 'ArchiveCardInput', { cardId }, undefined, boardId)
  const restoreCard = (cardId, boardId) => mutate('restoreCard', 'RestoreCardInput', { cardId }, undefined, boardId)
  const moveColumn = (columnId, beforeColumnId, boardId) => mutate('moveColumn', 'MoveColumnInput',
    { columnId, beforeColumnId }, undefined, boardId)
  const addComment = (cardId, body, authorId, isBlocker = false) => mutate('createCardComment', 'CreateCardCommentInput',
    { cardComment: { cardId, body, authorId, isBlocker } }, `cardComment { ${COMMENT_FIELDS} }`)
  const updateBlocker = async (id, cardCommentPatch) => {
    const result = await mutate('updateCardCommentById', 'UpdateCardCommentByIdInput',
      { id, cardCommentPatch }, 'cardComment { id isBlocker blockerResolved }')
    if (!result.updateCardCommentById?.cardComment) throw new Error('The comment is no longer available.')
    return result
  }
  const markBlocker = (id, isBlocker) => updateBlocker(id, { isBlocker, blockerResolved: false })
  const resolveBlocker = (id, blockerResolved) => updateBlocker(id, { blockerResolved })
  const reviewBlocker = (blockerCommentId, reviewAction, reviewFeedback, reviewAuthorId) =>
    mutate('reviewBlocker', 'ReviewBlockerInput', { blockerCommentId, reviewAction, reviewFeedback, reviewAuthorId }, 'cardComment { id }')
  const addReply = async (commentId, body, authorId) => client.mutate({
    mutation: `mutation AddReply($input: CreateCommentReplyInput!, $commentId: UUID!) {
      createCommentReply(input: $input) { __typename
        commentReply { ${REPLY_FIELDS} }
        query { __typename cardCommentById(id: $commentId) { ${COMMENT_FIELDS} } }
      }
    }`,
    variables: { input: { commentReply: { commentId, body, authorId } }, commentId },
  })
  const saveCard = (card, title, description, columnId, authorId, boardId, parentId, epic) => {
    if (!card.id) return mutate('createCard', 'CreateCardInput', { card: { title, description, columnId, authorId, parentId, epic } }, undefined, boardId)
    return mutate('saveCardWithParent', 'SaveCardWithParentInput', {
      cardId: card.id, cardTitle: title, cardDescription: description, targetColumnId: columnId, parentCardId: parentId, cardEpic: epic,
    }, undefined, boardId)
  }
  const signIn = (name) => mutate('signIn', 'SignInInput', { userName: name }, `user { ${USER_FIELDS} }`)
  const getOrCreateBoard = (externalId, title) => mutate('getOrCreateBoard', 'GetOrCreateBoardInput',
    { externalKey: externalId, boardTitle: title }, 'board { id externalId title }')

  return {
    client, ...createAttachmentApi(base), signIn, getOrCreateBoard, mutate, moveCard, moveTask,
    moveEpicRow, moveColumn, archiveCard, restoreCard, saveCard, addComment, addReply, markBlocker, resolveBlocker, reviewBlocker,
  }
}

const clients = new WeakMap()

export const useKanbanApi = () => {
  const api = useWorkspaceApi()
  if (!clients.has(api)) clients.set(api, createKanbanApi(api.serviceUrl('/kanban-api/')))
  return clients.get(api)
}
