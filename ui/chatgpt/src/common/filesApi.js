const createFilesApi = (accountId, workspaceId = null, conversationId = null) => {
  const base = '/chatgpt/api'

  const request = async (path, options = {}) => {
    const response = await fetch(`${base}${path}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : 'The file request could not be completed.')
    return result
  }

  const list = (path = '', signal) => {
    const query = new URLSearchParams({ account_id: accountId, path })
    if (workspaceId) query.set('workspace_id', workspaceId)
    return request(`/files?${query}`, { signal })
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

  return { list, upload }
}

export default createFilesApi
