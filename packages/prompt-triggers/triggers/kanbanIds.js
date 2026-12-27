const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const token = /(?<![\p{L}\p{N}_/\\@-])kanban_[0-9a-f]{32}(?![\p{L}\p{N}_/\\@-]|\.[\p{L}\p{N}])/gu

// Retain all 128 bits so changing a card's type, board or title never changes its ID.
export const kanbanId = id => typeof id === 'string' && id.length === 36 && uuid.test(id)
  ? `kanban_${id.replaceAll('-', '').toLowerCase()}`
  : null

export const decodeKanbanId = value => {
  if (typeof value !== 'string' || value.length !== 39 || !/^kanban_[0-9a-f]{32}$/.test(value)) return null
  const hex = value.slice(7)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export const findKanbanIds = text => typeof text === 'string'
  ? [...new Set([...text.matchAll(token)].map(match => decodeKanbanId(match[0])))]
  : []

// Existing epic launches also carry the UUID used by the preparation lock.
export const epicHeader = /^Epic card ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):/gi

export const kanbanIds = {
  id: 'kanbanIds',
  label: 'Kanban IDs',
  description: 'Loads task details or an epic’s title and description.',
  scope: 'message',
  patterns: [token, epicHeader],
}
