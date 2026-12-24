const { normalize } = require('./config')

const groupNames = (items, field) => {
  const groups = new Map()
  for (const item of items) {
    const key = normalize(item[field])
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }
  return groups
}

// Keep absent IDs reserved. A closed board or list can reappear with a new name.
const pairByName = async ({ local, remote, saved, overrides, create, warn }) => {
  const localIds = new Set(local.map(item => item.id))
  const remoteIds = new Set(remote.map(item => item.id))
  const localNames = groupNames(local, 'title')
  const remoteNames = groupNames(remote, 'name')
  const reservedLocal = new Set()
  const reservedRemote = new Set()
  const pairs = []
  const reserve = pair => {
    reservedLocal.add(pair.localId)
    reservedRemote.add(pair.remoteId)
    if (localIds.has(pair.localId) && remoteIds.has(pair.remoteId)) pairs.push(pair)
  }

  const explicit = []
  for (const pair of overrides) {
    if (overrides.some(other => pair !== other && (pair.localId === other.localId || pair.remoteId === other.remoteId))) {
      warn('Conflicting Trello overrides for', pair.remoteId)
      reservedLocal.add(pair.localId)
      reservedRemote.add(pair.remoteId)
    } else {
      explicit.push(pair)
      reserve(pair)
    }
  }

  const retained = saved.filter(pair => !explicit.some(other => pair.localId === other.localId || pair.remoteId === other.remoteId))
  for (const pair of retained) {
    if (reservedLocal.has(pair.localId) || reservedRemote.has(pair.remoteId)) {
      reservedLocal.add(pair.localId)
      reservedRemote.add(pair.remoteId)
    } else reserve(pair)
  }
  const additions = []
  for (const item of remote) {
    if (reservedRemote.has(item.id)) continue
    const key = normalize(item.name)
    const candidates = localNames.get(key) || []
    if (!key || remoteNames.get(key).length > 1 || candidates.length > 1 || reservedLocal.has(candidates[0]?.id)) {
      warn('Skipping ambiguous or reserved Trello name', item.id)
      continue
    }
    const localId = candidates[0]?.id ?? await create(item.name.trim())
    const pair = { localId, remoteId: item.id }
    localIds.add(localId)
    reserve(pair)
    additions.push(pair)
  }
  return { pairs, saved: [...explicit, ...retained, ...additions] }
}

const listOverrides = (columns, lists, listMap, saved) => {
  const resolve = (items, key, field) => {
    const byId = items.find(item => item.id === key)
    if (byId) return byId.id
    const matches = items.filter(item => normalize(item[field]) === normalize(key))
    if (matches.length !== 1) throw new Error('Missing or ambiguous listMap entry. Use column and list IDs')
    return matches[0].id
  }

  return Object.entries(listMap || {}).map(([column, list]) => {
    // A configured name is a selector only until its first successful match.
    const previous = saved.find(pair => pair.column === column && pair.list === list)
    if (previous) return previous
    const localId = resolve(columns, column, 'title')
    const remoteId = resolve(lists, list, 'name')
    return { localId, remoteId, column, list }
  })
}

const discoverBoards = async (trello, mappings, log) => {
  const boards = await trello.listBoards()
  const byId = new Map(boards.map(board => [board.id, board]))
  const overrides = []
  const listMaps = new Map()
  for (const { localId, boardId, listMap } of mappings) {
    let board = byId.get(boardId) || boards.find(item => item.shortLink === boardId)
    if (!board) {
      try {
        board = await trello.getBoard(boardId)
      } catch (error) {
        if (![401, 403].includes(error.status)) throw error
      }
    }
    if (board && !board.closed) byId.set(board.id, board)
    else log.warn('Trello board override unavailable for', localId)
    overrides.push({ localId, remoteId: board?.id ?? boardId, boardId })
    listMaps.set(localId, listMap)
  }
  return { boards: [...byId.values()], overrides, listMaps }
}

module.exports = { pairByName, listOverrides, discoverBoards }
