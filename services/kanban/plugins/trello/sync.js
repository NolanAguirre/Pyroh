const { createTrelloClient } = require('./client')
const { discoverBoards } = require('./pairing')
const { createStore } = require('./store')
const { createCards, creationToken, changed } = require('./cards')

const group = (groups, key, item) => {
  if (!groups.has(key)) groups.set(key, [])
  groups.get(key).push(item)
}

const signature = (column, title, description) => JSON.stringify([column, title, description])

const createSync = (pool, config, context) => {
  const { signal, log, mapping } = context
  const trello = createTrelloClient({ ...config, signal })
  const store = createStore(pool, context)
  const cards = createCards(trello, store, signal)
  let active = new Map()

  const attempt = async (kind, id, operation) => {
    signal.throwIfAborted()
    try {
      await operation()
    } catch (error) {
      if (signal.aborted || error.status === 429) throw error
      log.warn(`Could not sync Trello ${kind}`, id, error.status || error.code || '')
    }
  }

  const scan = async () => {
    const discovery = await discoverBoards(trello, config.mappings, log)
    const boards = await store.boards(discovery)
    const byColumn = new Map()
    const byList = new Map()
    const remote = new Map()
    for (const board of boards) {
      const idBoard = board.remoteId
      await attempt('board', idBoard, async () => {
        const lists = await trello.listLists(idBoard)
        const pairs = await store.columns(board, lists, discovery.listMaps.get(board.localId))
        if (!pairs.length) return
        const snapshot = await trello.listCards(idBoard)
        for (const { localId: columnId, remoteId: idList } of pairs) {
          const target = { columnId, idList, idBoard }
          byColumn.set(columnId, target)
          byList.set(idList, target)
        }
        for (const card of snapshot) {
          if (card.idBoard !== idBoard || byList.get(card.idList)?.idBoard !== idBoard) continue
          const earlier = remote.get(card.id)
          if (!earlier || Date.parse(earlier.dateLastActivity) <= Date.parse(card.dateLastActivity)) remote.set(card.id, card)
        }
      })
    }
    return { byColumn, byList, remote }
  }

  const poll = async () => {
    // Finish discovery across boards before reconciling. A move must find the
    // existing link even when its destination was scanned before its source.
    const { byColumn, byList, remote } = await scan()
    active = byColumn
    if (!active.size) return
    const links = await store.links()
    const tasks = await store.tasks([...byColumn.keys()])
    const owners = new Map()
    const pending = new Map()
    for (const [id, link] of links) {
      if (link.cardId) owners.set(link.cardId, id)
      if (link.pending) pending.set(link.pending, id)
    }

    const localGroups = new Map()
    const remoteGroups = new Map()
    const reservations = new Map()
    for (const task of tasks.values()) {
      if (links.has(task.id) && !links.get(task.id).retry) continue
      group(localGroups, signature(task.column_id, task.title, task.description), task)
    }
    for (const card of remote.values()) {
      if (owners.has(card.id)) continue
      const token = creationToken(card)
      if (pending.has(token)) {
        group(reservations, token, card)
        continue
      }
      group(remoteGroups, signature(byList.get(card.idList).columnId, card.name, card.desc || ''), card)
    }

    for (const [token, id] of pending) {
      const matches = reservations.get(token)
      if (matches?.length !== 1) {
        log.warn('Trello create awaiting an unambiguous response', id)
        continue
      }
      const [card] = matches
      await attempt('creation', id, async () => {
        const link = await cards.recover(id, links.get(id), card)
        links.set(id, link)
        owners.set(card.id, id)
      })
    }

    for (const [cardId, id] of owners) {
      const task = tasks.get(id)
      const card = remote.get(cardId)
      if (!task || !card) continue
      await attempt('card', cardId, () => cards.reconcile(task, links.get(id), card, byList, byColumn))
    }

    // Only adopt identical, unique, unlinked counterparts in the same list.
    // Exclude them from exports even if the atomic adoption needs a retry.
    for (const [key, matches] of remoteGroups) {
      const candidates = localGroups.get(key)
      if (candidates) {
        localGroups.delete(key)
        if (matches.length !== 1 || candidates.length !== 1) {
          log.warn('Ambiguous unlinked Trello cards', matches[0].id)
          continue
        }
      }
      for (const card of matches) {
        await attempt('card', card.id, () => cards.reconcile(candidates?.[0], null, card, byList, byColumn))
      }
    }

    for (const candidates of localGroups.values()) {
      for (const task of candidates) {
        await attempt('task', task.id, async () => {
          const created = await cards.create(task, byColumn.get(task.column_id))
          if (!created) return
          const link = await cards.recover(task.id, created.intent, created.card)
          await cards.reconcile(task, link, created.card, byList, byColumn)
        })
      }
    }
  }

  // Journal delivery is at least once. Events only wake the reconciler, never
  // supply a payload or timestamp for a remote write.
  const needsSync = async event => {
    const task = event.after
    if (event.entity_type !== 'card' || !['insert', 'update'].includes(event.operation) ||
      !task || task.epic || task.archived_at || !active.has(task.column_id) ||
      !event.changed_fields.some(field => ['column_id', 'title', 'description', 'archived_at', 'epic'].includes(field))) return false
    const link = await mapping.get('card', event.entity_id)
    return !link?.pending && changed(task, link)
  }

  return { poll, needsSync }
}

module.exports = { createSync }
