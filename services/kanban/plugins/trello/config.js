const TRELLO_API_KEY = process.env.TRELLO_API_KEY
const TRELLO_TOKEN = process.env.TRELLO_TOKEN
const TRELLO_BOARDS = process.env.TRELLO_BOARDS

const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i
const isObject = value => value && typeof value === 'object' && !Array.isArray(value)
const nonempty = value => typeof value === 'string' && value.trim().length > 0
const normalize = value => value.trim().toLowerCase()

const readConfig = options => {
  const apiKey = options.apiKey ?? TRELLO_API_KEY
  const token = options.token ?? TRELLO_TOKEN
  if (!nonempty(apiKey) || !nonempty(token)) throw new Error('Trello requires TRELLO_API_KEY and TRELLO_TOKEN or apiKey and token')
  if ([apiKey, token].some(value => /["\\\s]/.test(value.trim()))) throw new Error('Invalid Trello API key or token')
  const pollSeconds = options.pollSeconds ?? 60
  if (!Number.isInteger(pollSeconds) || pollSeconds < 5 || pollSeconds > 86400) throw new Error('Trello pollSeconds must be between 5 and 86400')
  let boards = options.boards
  if (boards === undefined && TRELLO_BOARDS) {
    try {
      boards = JSON.parse(TRELLO_BOARDS)
    } catch {
      throw new Error('TRELLO_BOARDS must contain valid JSON')
    }
  }
  if (!isObject(boards) || !Object.keys(boards).length) throw new Error('Trello requires board mappings in trello.boards or TRELLO_BOARDS')
  const mappings = Object.entries(boards).map(([localId, entry]) => {
    const { boardId, listMap } = typeof entry === 'string' ? { boardId: entry } : entry || {}
    if (!uuid.test(localId) || !nonempty(boardId) || !/^[a-zA-Z0-9]+$/.test(boardId)) {
      throw new Error('Map each Kanban board UUID to a Trello board ID or short link code')
    }
    if (listMap !== undefined && (!isObject(listMap) || !Object.keys(listMap).length ||
      Object.entries(listMap).some(([key, value]) => !nonempty(key) || !nonempty(value)))) {
      throw new Error('Trello listMap must map column IDs or titles to list IDs or names')
    }
    return { localId: localId.toLowerCase(), boardId, listMap }
  })
  return { apiKey: apiKey.trim(), token: token.trim(), mappings, pollMs: pollSeconds * 1000 }
}

const match = (items, key, field) => {
  const byId = items.find(item => item.id === key)
  if (byId) return byId
  const matches = items.filter(item => normalize(item[field]) === normalize(key))
  if (matches.length > 1) throw new Error('Ambiguous Trello list or Kanban column name. Set listMap using IDs')
  return matches[0]
}

const pairLists = (columns, lists, listMap) => {
  const pairs = []
  const add = (column, list) => {
    if (!column || !list) throw new Error('Missing Kanban column or Trello list in listMap')
    if (pairs.some(pair => pair.columnId === column.id || pair.idList === list.id)) {
      throw new Error('Each Trello list and Kanban column must have a unique mapping')
    }
    pairs.push({ columnId: column.id, idList: list.id })
  }
  if (listMap) {
    for (const [local, remote] of Object.entries(listMap)) add(match(columns, local, 'title'), match(lists, remote, 'name'))
  } else {
    for (const column of columns) {
      const list = match(lists, column.title, 'name')
      if (list) add(column, list)
    }
  }
  if (!pairs.length) throw new Error('No matching Kanban columns and Trello lists. Configure listMap')
  return pairs
}

module.exports = { readConfig, pairLists }
