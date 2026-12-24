const { setTimeout: delay } = require('node:timers/promises')

const ENDPOINT = 'https://api.trello.com/1'
const TIMEOUT_MS = 30000
const PAGE_SIZE = 1000
const CARD_FIELDS = 'id,name,desc,idBoard,idList,pos,badges,dateLastActivity,closed'
const BOARD_FIELDS = 'id,name,shortLink,closed'
const EPIC_MARKER = /^(?:Epic:[ \t]+)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

const identifier = value => {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(value)) {
    throw new Error('Invalid Trello identifier')
  }
  return value
}

const retryDelay = header => {
  const delay = /^\d+(\.\d+)?$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now()
  return Number.isFinite(delay) ? Math.max(1000, delay) : 60000
}

const createTrelloClient = ({ apiKey, token, signal }) => {
  if (![apiKey, token].every(value => typeof value === 'string' && value && !/["\\\s]/.test(value))) {
    throw new Error('Invalid Trello credentials')
  }
  const authorization = `OAuth oauth_consumer_key="${apiKey}", oauth_token="${token}"`
  let retryAt = 0
  let nextRequest = 0

  const request = async (path, query, { method = 'GET', body, allowMissing = false } = {}) => {
    if (signal?.aborted) throw new DOMException('Trello request aborted', 'AbortError')
    const remaining = retryAt - Date.now()
    if (remaining > 0) {
      throw Object.assign(new Error('Trello rate limit reached'), { status: 429, retryAfterMs: remaining })
    }
    // Leave headroom for other clients sharing the token on long imports.
    const pause = nextRequest - Date.now()
    if (pause > 0) await delay(pause, undefined, { signal })
    nextRequest = Date.now() + 125

    const url = new URL(ENDPOINT + path)
    url.search = new URLSearchParams(query)
    const timeout = AbortSignal.timeout(TIMEOUT_MS)
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
    const headers = { Authorization: authorization, Accept: 'application/json' }
    if (body) headers['Content-Type'] = 'application/json'
    let response
    let data
    try {
      response = await fetch(url, {
        method,
        headers,
        body: body && JSON.stringify(body),
        redirect: 'error',
        signal: requestSignal
      })
      if (response.ok) data = await response.json()
      else await response.body?.cancel().catch(() => {})
      requestSignal.throwIfAborted()
    } catch {
      // Transport errors, abort reasons and response bodies can contain secrets.
      if (signal?.aborted) throw new DOMException('Trello request aborted', 'AbortError')
      if (timeout.aborted) throw new DOMException('Trello request timed out', 'TimeoutError')
      throw new Error('Trello request failed or returned invalid JSON')
    }

    const { status } = response
    if (allowMissing && status === 404) return null
    if (status === 429) {
      const retryAfterMs = retryDelay(response.headers.get('retry-after'))
      retryAt = Math.max(retryAt, Date.now() + retryAfterMs)
      throw Object.assign(new Error('Trello rate limit reached'), { status, retryAfterMs })
    }
    if (!response.ok) throw Object.assign(new Error(`Trello request failed (${status})`), { status })
    if (!Array.isArray(data)) identifier(data?.id)
    return data
  }

  const collection = async (path, query) => {
    const items = await request(path, query)
    if (!Array.isArray(items)) throw new Error('Expected a Trello collection')
    return items
  }

  const scan = async (path, query, visit) => {
    const seen = new Set()
    const params = { ...query, limit: PAGE_SIZE }
    while (true) {
      const page = await collection(path, params)
      for (const item of page) {
        const id = identifier(item?.id)
        if (seen.has(id)) throw new Error('Trello pagination repeated an item')
        seen.add(id)
        const result = await visit(item)
        if (result) return result
      }
      if (page.length < PAGE_SIZE) return null
      params.before = page.at(-1).id
    }
  }

  const listBoards = async () => {
    const boards = await collection('/members/me/boards', { filter: 'open', fields: BOARD_FIELDS })
    return boards.filter(board => !board.closed)
  }

  const getBoard = async id => {
    return request(`/boards/${identifier(id)}`, { fields: BOARD_FIELDS }, { allowMissing: true })
  }

  const listLists = async boardId => {
    const lists = await collection(`/boards/${identifier(boardId)}/lists`, { filter: 'open', fields: 'id,name,pos' })
    return lists.filter(list => !list.closed)
  }

  const listCards = async boardId => {
    const cards = []
    await scan(`/boards/${identifier(boardId)}/cards`, { filter: 'open', fields: CARD_FIELDS }, card => {
      if (!card.closed) cards.push(card)
    })
    return cards
  }

  const getCard = async id => {
    const card = await request(`/cards/${identifier(id)}`, { fields: CARD_FIELDS }, { allowMissing: true })
    if (Array.isArray(card)) throw new Error('Invalid Trello card')
    return card
  }

  const getEpicId = (cardId, isEpic) => {
    return scan(`/cards/${identifier(cardId)}/actions`, { filter: 'commentCard', fields: 'id,type,data' }, async action => {
      if (action.type && action.type !== 'commentCard') return
      const text = action.data?.text
      if (typeof text !== 'string') return
      const lastLine = text.trimEnd().split(/[\r\n]/).at(-1).trim()
      const id = EPIC_MARKER.exec(lastLine)?.[1].toLowerCase()
      if (id && await isEpic(id)) return id
    })
  }

  // dateLastActivity can include comments or unrelated fields. For a real
  // conflict look for the latest Trello action on each contested field.
  const changeTimes = async (cardId, fields, since) => {
    const times = {}
    const query = { filter: 'updateCard,moveCardToBoard,createCard,copyCard', fields: 'id,date,type,data' }
    if (since) query.since = since
    await scan(`/cards/${identifier(cardId)}/actions`, query, action => {
      const old = action.data?.old || {}
      const created = action.type === 'createCard' || action.type === 'copyCard'
      for (const field of fields) {
        const moved = field === 'idList' && (action.type === 'moveCardToBoard' || 'idBoard' in old)
        if (created || moved || field in old) times[field] ??= Date.parse(action.date)
      }
      return fields.every(field => times[field])
    })
    return times
  }

  const createCard = ({ idList, name, desc }) => {
    return request('/cards', {}, { method: 'POST', body: { idList: identifier(idList), name, desc, pos: 'bottom' } })
  }

  const updateCard = (cardId, changes) => {
    return request(`/cards/${identifier(cardId)}`, {}, { method: 'PUT', body: changes })
  }

  return { listBoards, getBoard, listLists, listCards, getCard, getEpicId, changeTimes, createCard, updateCard }
}

exports.createTrelloClient = createTrelloClient
