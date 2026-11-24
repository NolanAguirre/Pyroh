const EDITOR_ROOT = import.meta.env.VITE_EDITOR_ROOT || 'chatgpt'

const createEditorApi = (root = EDITOR_ROOT) => {
  const base = '/api/editor'

  const failure = async (response, fallback) => {
    const result = await response.json().catch(() => ({}))
    return new Error(typeof result.error === 'string' ? result.error : fallback)
  }

  const list = async (path = '') => {
    const query = new URLSearchParams({ root, path })
    const response = await fetch(`${base}/list?${query}`, { credentials: 'same-origin', cache: 'no-store' })
    if (!response.ok) throw await failure(response, 'The folder could not be loaded.')
    return response.json()
  }

  const upload = async (path, files) => {
    const form = new FormData()
    form.append('root', root)
    form.append('path', path)
    for (const file of files) form.append('files', file, file.name)
    const response = await fetch(`${base}/upload`, { method: 'POST', credentials: 'same-origin', cache: 'no-store', body: form })
    if (!response.ok) throw await failure(response, 'The upload could not be completed.')
    return response.json()
  }

  return { root, list, upload }
}

export default createEditorApi
