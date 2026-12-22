import { chatBase, chatMachine } from './chatRoutes'
import { embedded, blockScope, checkScopeError, requireScope, scopedPath } from './embeddedChat.js'

const createFilesApi = (accountId, workspaceId = null, conversationId = null) => {
  const base = chatBase(chatMachine)

  const request = async (path, options = {}) => {
    requireScope({ account_id: accountId, workspace_id: workspaceId })
    const response = await fetch(`${base}${scopedPath(path)}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) {
      checkScopeError(response.status, result)
      const error = new Error(typeof result.error === 'string' ? result.error : 'The file request could not be completed.')
      error.code = result.code
      error.status = response.status
      throw error
    }
    requireScope(result)
    if (embedded && !path.startsWith('/uploads/') && result.workspace_id !== workspaceId) throw blockScope()
    return result
  }

  const list = async (path = '', signal) => {
    const query = new URLSearchParams({ account_id: accountId, path })
    if (workspaceId) query.set('workspace_id', workspaceId)
    if (embedded && conversationId) query.set('conversation_id', conversationId)
    let page = await request(`/files?${query}`, { signal })
    if (!embedded) return page
    const entries = [...page.entries]
    while (page.next) {
      query.set('cursor', page.next)
      page = await request(`/files?${query}`, { signal })
      entries.push(...page.entries)
    }
    return { ...page, entries: entries.sort((left, right) => left.path.localeCompare(right.path)) }
  }

  const read = (path, signal) => {
    const query = new URLSearchParams({ account_id: accountId, path })
    if (workspaceId) query.set('workspace_id', workspaceId)
    if (conversationId) query.set('conversation_id', conversationId)
    return request(`/files/read?${query}`, { signal })
  }

  const upload = async (path, files, signal) => {
    const uploaded = []
    for (const file of files) {
      const target = path ? `${path}/${file.name}` : file.name
      const token = await request('/uploads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          account_id: accountId,
          path: target,
          ...(workspaceId ? { workspace_id: workspaceId } : {}),
          ...(conversationId ? { conversation_id: conversationId } : {})
        }),
        signal
      })
      const uploadPath = target.split('/').map(encodeURIComponent).join('/')
      if (embedded && (token.path !== target || !token.url?.startsWith(`/uploads/${uploadPath}?token=`))) throw blockScope()
      await request(token.url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file,
        signal
      })
      uploaded.push({ name: file.name })
    }
    return { files: uploaded }
  }

  const save = (path, content, revision, signal) => request('/files/save', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      account_id: accountId,
      path,
      content,
      revision,
      ...(workspaceId ? { workspace_id: workspaceId } : {}),
      ...(conversationId ? { conversation_id: conversationId } : {})
    }),
    signal
  })

  return { list, read, save, upload }
}

// Strip citation line suffixes before decoding so encoded filename characters survive.
export const fileLinkPath = href => decodeURIComponent(href.replace(/(?:#L?\d+(?:-L?\d+)?|:\d+(?::\d+|-\d+)?)$/i, '')).replace(/^(?:\.\/)+/, '')

export default createFilesApi
