import { chatMachine } from './chatRoutes'
import { embedded, pins, matchesLocation, blockScope } from './embeddedChat.js'

const selectionKey = accountId => `chatgpt-selection:${accountId}${chatMachine ? `@${chatMachine}` : ''}`
const isId = value => value === null || typeof value === 'string'
const normalizeId = value => typeof value === 'string' ? value.trim() || null : null

export const readChatSelection = accountId => {
  if (embedded) {
    if (!matchesLocation() || accountId !== pins.account_id) throw blockScope()
    const chatId = new URLSearchParams(window.location.search).get('chat_id')?.toLowerCase() || null
    return { workspaceId: pins.workspace_id, chatId }
  }
  let saved = null
  try {
    const value = JSON.parse(localStorage.getItem(selectionKey(accountId)))
    if (value && isId(value.workspaceId) && isId(value.chatId)) {
      saved = { workspaceId: normalizeId(value.workspaceId), chatId: normalizeId(value.chatId) }
    }
  } catch {
    // Browser storage is optional.
  }
  const query = new URLSearchParams(window.location.search)
  const workspaceId = query.has('workspace_id') ? normalizeId(query.get('workspace_id')) : saved?.workspaceId
  const chatId = query.has('chat_id')
    ? normalizeId(query.get('chat_id'))
    : saved?.workspaceId === workspaceId ? saved?.chatId || null : null
  return { workspaceId, chatId }
}

export const writeChatSelection = (accountId, selection) => {
  if (!accountId) return
  if (embedded) {
    if (!matchesLocation() || accountId !== pins.account_id || selection.workspaceId !== pins.workspace_id) {
      blockScope()
      return
    }
  } else {
    try {
      localStorage.setItem(selectionKey(accountId), JSON.stringify(selection))
    } catch {
      // URL persistence still works when browser storage is unavailable.
    }
  }
  const url = new URL(window.location.href)
  // Empty values explicitly select the default workspace and a new chat.
  url.searchParams.set('workspace_id', selection.workspaceId || '')
  url.searchParams.set('chat_id', selection.chatId || '')
  if (url.href !== window.location.href) window.history.replaceState(window.history.state, '', url)
}
