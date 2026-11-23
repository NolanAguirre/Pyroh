const createChatApi = () => {
  const base = '/chatgpt/api'

  const request = async (path, options = {}) => {
    const response = await fetch(`${base}${path}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options,
      headers: { 'Content-Type': 'application/json', ...options.headers },
    })
    if (!response.ok) {
      const result = await response.json().catch(() => ({}))
      throw new Error(typeof result.error === 'string' ? result.error : 'The request could not be completed.')
    }
    return response
  }

  const get = async path => {
    return (await request(path)).json()
  }

  const post = async (path, body = {}) => {
    return (await request(path, { method: 'POST', body: JSON.stringify(body) })).json()
  }

  const sendMessage = async (id, content, onEvent, filesEnabled = true) => {
    const response = await request(`/conversations/${encodeURIComponent(id)}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content, files_enabled: filesEnabled }),
    })
    if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
      throw new Error('The reply stream is unavailable. Reload the saved chat.')
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let complete = false
    const dispatch = block => {
      const lines = block.split(/\r?\n/)
      const event = lines.find(line => line.startsWith('event:'))?.slice(6).trim() || 'message'
      const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
      if (!data) return
      const value = JSON.parse(data)
      onEvent(event, value)
      if (event === 'done') complete = true
      if (event === 'error') throw new Error(value.message || 'The reply could not finish.')
    }
    try {
      while (true) {
        const { value, done } = await reader.read()
        buffer += decoder.decode(value, { stream: !done })
        let boundary = buffer.match(/\r?\n\r?\n/)
        while (boundary) {
          dispatch(buffer.slice(0, boundary.index))
          buffer = buffer.slice(boundary.index + boundary[0].length)
          boundary = buffer.match(/\r?\n\r?\n/)
        }
        if (done) break
      }
      if (buffer.trim()) dispatch(buffer)
      if (!complete) throw new Error('The connection ended before the reply finished. Reload the saved chat.')
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }

  // Mirrors an S3 presigned upload: ask for a PUT url, then send the raw file bytes to it.
  const uploadFile = async (path, file) => {
    const { url } = await post('/uploads', { path })
    const response = await fetch(`${base}${url}`, {
      method: 'PUT',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : 'The upload could not be completed.')
    return result
  }

  const exportUrl = id => `${base}/conversations/${encodeURIComponent(id)}/export`

  return { get, post, sendMessage, uploadFile, exportUrl }
}

export default createChatApi
