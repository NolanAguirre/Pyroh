const { createTrelloClient } = require('./client')
const { pairLists } = require('./config')
const { createStore } = require('./store')

const listColumns = async (source, boardId) => {
  const columns = []
  let after = null
  do {
    const page = await source.list('column', { filter: { board_id: boardId }, after, limit: 1000 })
    columns.push(...page.nodes.map(node => node.data))
    after = page.next
  } while (after !== null)
  return columns
}

const createSync = (pool, config, context) => {
  const { signal, log, source, mapping } = context
  const trello = createTrelloClient({ ...config, signal })
  const store = createStore(pool, signal)
  const byColumn = new Map()
  const byList = new Map()

  const refreshBoards = async () => {
    byColumn.clear()
    byList.clear()
    const boards = new Map()
    for (const { boardId, localId, listMap } of config.mappings) {
      signal.throwIfAborted()
      let board
      let lists
      let columns
      try {
        board = await trello.getBoard(boardId)
        lists = await trello.listLists(board.id)
        columns = await listColumns(source, localId)
      } catch (error) {
        if (error.status === 429 || signal.aborted) throw error
        log.warn('Could not load board mapping for', localId, error.status || '')
        continue
      }
      if (boards.has(board.id)) {
        log.warn('Multiple Kanban boards target the same Trello board', board.id)
        boards.set(board.id, [])
        continue
      }
      try {
        boards.set(board.id, pairLists(columns, lists, listMap))
      } catch (error) {
        log.warn('Skipping board', localId, error.message)
      }
    }
    for (const [idBoard, pairs] of boards) {
      for (const pair of pairs) {
        const target = { idBoard, ...pair }
        byColumn.set(pair.columnId, target)
        byList.set(pair.idList, target)
      }
    }
    return [...boards.keys()].filter(id => boards.get(id).length)
  }

  const pushMove = async (id, previous) => {
    const local = await source.get('card', id)
    if (!local || local.data.archived_at || local.data.epic || local.data.column_id === previous.columnId) return
    const target = byColumn.get(local.data.column_id)
    if (!target) return
    const remote = await trello.getCard(previous.cardId)
    if (!remote || remote.closed || remote.id !== previous.cardId || byList.get(remote.idList)?.idBoard !== remote.idBoard) return
    if (remote.idList !== target.idList || remote.idBoard !== target.idBoard) {
      const moved = await trello.moveCard(remote.id, target)
      if (moved.id !== remote.id || moved.idList !== target.idList || moved.idBoard !== target.idBoard) {
        throw new Error('Trello move did not reach the expected list')
      }
    }
    signal.throwIfAborted()
    await mapping.put('card', id, { ...previous, ...target })
  }

  const importBoard = async idBoard => {
    const cards = (await trello.listCards(idBoard))
      .filter(card => card.idBoard === idBoard && byList.get(card.idList)?.idBoard === idBoard)
      .sort((a, b) => a.pos - b.pos)
    const links = await store.linksFor(cards.map(card => card.id))
    for (const card of cards) {
      signal.throwIfAborted()
      const link = links.get(card.id)
      if (link && (!link.column_id || link.archived_at)) continue
      const previous = link?.value
      try {
        // Also retry pending moves on a poll, including destinations that were unmapped.
        if (link && link.column_id !== previous.columnId) {
          await pushMove(link.entity_id, previous)
          continue
        }
        const comments = card.badges?.comments
        const unchanged = card.dateLastActivity && previous?.activity === card.dateLastActivity && previous.comments === comments
        const marker = comments === 0 ? null : unchanged ? previous.marker : await trello.getEpicId(card.id)
        await store.save(card, byList.get(card.idList).columnId, marker, link)
      } catch (error) {
        if (signal.aborted || error.status === 429) throw error
        log.warn('Could not sync card', card.id, error.status || error.code || '')
      }
    }
  }

  const poll = async () => {
    const ids = await refreshBoards()
    for (const id of ids) {
      signal.throwIfAborted()
      try {
        await importBoard(id)
      } catch (error) {
        if (signal.aborted || error.status === 429) throw error
        log.warn('Could not sync board', id, error.status || error.code || '')
      }
    }
  }

  const move = async event => {
    const previous = await mapping.get('card', event.entity_id)
    // The import transaction already saved this column. Replays and earlier moves
    // cannot send it back to Trello. pushMove reads live placement before writing.
    if (!previous || previous.columnId === event.after.column_id) return
    try {
      await pushMove(event.entity_id, previous)
    } catch (error) {
      if (signal.aborted || !error.status || error.status >= 500 || error.status === 429) throw error
      // An inaccessible card must not stall delivery for the rest of the board.
      // Its unmodified mapping keeps the move pending for the next import.
      log.warn('Trello rejected move for card', previous.cardId, error.status)
    }
  }

  return { poll, move }
}

module.exports = { createSync }
