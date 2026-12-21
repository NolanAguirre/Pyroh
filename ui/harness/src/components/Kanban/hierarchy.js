export const createCardHierarchy = (boards, openBlockers = []) => {
  // Include archived cards and every board when finding parents and children.
  const cards = boards.flatMap((board) => board.boardColumnsByBoardId.nodes.flatMap((column) =>
    column.cardsByColumnId.nodes.map((card) => ({ ...card, boardId: board.id, boardTitle: board.title }))))
  const cardsById = new Map(cards.map((card) => [card.id, card]))
  const childrenById = new Map()
  for (const card of cards) {
    if (!card.parentId) continue
    if (!childrenById.has(card.parentId)) childrenById.set(card.parentId, [])
    childrenById.get(card.parentId).push(card)
  }
  const getCard = (id) => cardsById.get(id)
  const getChildren = (id) => childrenById.get(id) || []
  const blockerCounts = new Map()
  for (const { cardId } of openBlockers) {
    blockerCounts.set(cardId, (blockerCounts.get(cardId) || 0) + 1)
  }
  const getBlockerCount = (id) => getChildren(id).reduce((total, child) =>
    total + (child.archivedAt ? 0 : blockerCounts.get(child.id) || 0), blockerCounts.get(id) || 0)
  const getBoardBlockerCount = (visibleBoards) => {
    // Each epic row can span boards. Count it once even if several children are visible.
    const rows = new Set(visibleBoards.flatMap(board => board.boardColumnsByBoardId.nodes.flatMap(column =>
      column.cardsByColumnId.nodes.filter(card => !card.archivedAt).map(card => card.parentId || card.id))))
    return [...rows].reduce((total, id) => total + getBlockerCount(id), 0)
  }
  const getParents = (id) => getChildren(id).length ? [] : cards.filter((card) =>
    card.id !== id && card.epic && !card.parentId && (!card.archivedAt || card.id === getCard(id)?.parentId))
  return { getCard, getChildren, getParents, getBlockerCount, getBoardBlockerCount }
}
