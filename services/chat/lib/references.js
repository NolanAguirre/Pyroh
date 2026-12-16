export { kanbanId, findKanbanIds, decodeKanbanId } from '../../../packages/prompt-triggers/index.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const REFERENCE = /^chatgpt_([cm])_([0-9a-f]{32})$/

const reference = (kind, id) => typeof id === 'string' && id.length === 36 && UUID.test(id)
  ? `chatgpt_${kind}_${id.replaceAll('-', '').toLowerCase()}`
  : null

export const conversationReference = id => reference('c', id)
export const messageReference = id => reference('m', id)

export const decodeReference = value => {
  const match = typeof value === 'string' && value.length === 42 ? REFERENCE.exec(value) : null
  if (!match) return null
  const hex = match[2]
  return {
    kind: match[1] === 'c' ? 'conversation' : 'message',
    id: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
}
