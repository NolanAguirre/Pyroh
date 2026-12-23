const query = new URLSearchParams(window.location.search)
const isUuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
const readId = (params, key) => {
  const values = params.getAll(key)
  return values.length === 1 && isUuid(values[0]) ? values[0].toLowerCase() : null
}

// The embedding page chooses the scope once. History can only change tabs and chats.
export const embedded = query.has('embedded')
export const pins = embedded ? {
  account_id: readId(query, 'account_id'),
  workspace_id: readId(query, 'workspace_id'),
} : null

const blocked = new AbortController()
export const scopeSignal = blocked.signal
export const blockScope = (message = 'The selected Chat account or workspace is unavailable. Reopen Chat from VPR.') => {
  if (!scopeSignal.aborted) blocked.abort(new Error(message))
  return scopeSignal.reason
}

export const matchesLocation = () => {
  const params = new URLSearchParams(window.location.search)
  return !scopeSignal.aborted && params.getAll('embedded').length === 1 && params.get('embedded') === '1'
    && Boolean(pins?.account_id && pins.workspace_id)
    && readId(params, 'account_id') === pins.account_id && readId(params, 'workspace_id') === pins.workspace_id
    && (params.getAll('chat_id').length <= 1 && (!params.get('chat_id') || isUuid(params.get('chat_id'))))
}

export const requireScope = (value = {}) => {
  if (!embedded) return
  if (!matchesLocation() || !value || typeof value !== 'object'
    || Object.keys(pins).some(key => key in value && value[key] !== pins[key])) throw blockScope()
}

export const scopedPath = path => {
  if (!embedded) return path
  requireScope()
  const [route, search] = path.split('?')
  const params = new URLSearchParams(search)
  params.set('embedded', '1')
  for (const [key, id] of Object.entries(pins)) {
    if (params.getAll(key).some(value => value !== id)) throw blockScope()
    params.set(key, id)
  }
  return `${route}?${params}`
}

export const checkScopeError = (status, result) => {
  if (!embedded) return
  if (status === 401 || ['account_changed', 'workspace_mismatch', 'workspace_not_found'].includes(result.code)
    || /selected account changed|does not match the selected account|workspace not found/i.test(result.error)) throw blockScope()
}

const requireConversation = (chat, id) => {
  if (!isUuid(chat?.id) || (id && chat.id !== id) || chat.account_id !== pins.account_id || chat.workspace_id !== pins.workspace_id) {
    throw blockScope('This conversation is unavailable in the pinned account and workspace.')
  }
}

export const checkChatResult = (path, result, method = 'GET') => {
  if (!embedded) return result
  requireScope(result)
  const [, resource, id, action] = path.split('?')[0].split('/')
  if (resource === 'auth' && (!result.authenticated || result.account?.id !== pins.account_id)) {
    throw blockScope('The selected Chat account does not match this link or is signed out. Reopen Chat from VPR.')
  }
  if (resource === 'workspaces') {
    const workspace = result.workspaces?.find(item => item.id === pins.workspace_id)
    if (!workspace?.name) throw blockScope()
    requireScope(workspace)
    return { workspaces: [workspace] }
  }
  if (resource === 'settings' && (result.account_id !== pins.account_id || result.workspace_id !== pins.workspace_id)) throw blockScope()
  if (resource === 'conversations') {
    if (!id && method === 'GET') {
      if (!Array.isArray(result.conversations)) throw blockScope()
      for (const chat of result.conversations) requireConversation(chat)
    } else if (action === 'metrics') {
      if (result.metrics?.conversationId !== id) throw blockScope()
    } else if (action !== 'attachments' && action !== 'story') {
      requireConversation(result.conversation, action === 'fork' ? null : id)
    }
  }
  return result
}
