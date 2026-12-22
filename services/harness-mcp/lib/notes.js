const config = require('./config')

const createNotes = () => {
  const request = async (suffix = '', { method = 'GET', body, signal } = {}) => {
    const response = await fetch(`${config.notepadUrl}/api/notepad${suffix}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: signal || AbortSignal.timeout(15000),
    })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || `Notepad service returned ${response.status}`)
    return result
  }

  const list = async signal => {
    const { files, displayNames = {} } = await request('/files', { signal })
    return { files, displayNames: Object.fromEntries(files.map(file => [file, displayNames[file] || file])) }
  }

  const read = async ({ file = 'notepad.txt' } = {}, signal) => {
    const { text } = await request(`?file=${encodeURIComponent(file)}`, { signal })
    return { file, text }
  }

  const write = async ({ file, text }) => {
    await request(`?file=${encodeURIComponent(file)}`, { method: 'PUT', body: { text } })
    return { ok: true, file }
  }

  const create = ({ name } = {}) => request('/files', { method: 'POST', body: { name } })

  const search = async ({ query, file, caseSensitive = false, limit = 50, fileOffset = 0, lineOffset = 0, maxFiles = 100 }) => {
    const signal = AbortSignal.timeout(30000)
    const { files: allFiles, displayNames } = await list(signal)
    const files = file === undefined ? allFiles : allFiles.filter(name => name === file)
    if (file !== undefined && !files.length) throw new Error('Note file not found')
    const needle = caseSensitive ? query : query.toLowerCase()
    const matches = []
    let searchedFiles = 0
    const endFile = Math.min(files.length, fileOffset + maxFiles)
    const result = (next = null) => ({ matches, searchedFiles, truncated: next !== null, next })
    let index = fileOffset
    while (index < endFile) {
      const { text } = await read({ file: files[index] }, signal)
      searchedFiles += 1
      const lines = text.split(/\r?\n/)
      let line = index === fileOffset ? lineOffset : 0
      while (line < lines.length) {
        const value = lines[line]
        const position = (caseSensitive ? value : value.toLowerCase()).indexOf(needle)
        if (position !== -1) {
          const start = Math.max(0, position - 80)
          matches.push({ file: files[index], displayName: displayNames[files[index]], line: line + 1,
            text: value.slice(start, start + 400), truncated: start > 0 || value.length > start + 400 })
          if (matches.length === limit) {
            const next = line + 1 < lines.length ? { fileOffset: index, lineOffset: line + 1 }
              : index + 1 < files.length ? { fileOffset: index + 1, lineOffset: 0 } : null
            return result(next)
          }
        }
        line += 1
      }
      index += 1
    }
    return result(endFile < files.length ? { fileOffset: endFile, lineOffset: 0 } : null)
  }

  return { list, read, write, create, search }
}

module.exports = createNotes()
