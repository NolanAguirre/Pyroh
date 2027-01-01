const { readJson, writeJson } = require('./jsonFile')
const { preparedHistoryFile } = require('./paths')

const SCROLLBACK_LIMIT = 1024 * 1024
const BLOCK_SIZE = 16 * 1024
const FLUSH_DELAY_MS = 250

const createPreparedHistory = () => {
  const entries = new Map()

  const read = (id) => {
    try {
      const saved = readJson(preparedHistoryFile(id))
      if (typeof saved?.data !== 'string' || typeof saved.exited !== 'boolean') return null
      if (saved.exitCode !== null && !Number.isInteger(saved.exitCode)) return null
      return {
        data: saved.data.slice(-SCROLLBACK_LIMIT),
        exited: saved.exited,
        exitCode: saved.exitCode,
      }
    } catch {
      return null
    }
  }

  const getEntry = (id) => {
    if (!entries.has(id)) {
      entries.set(id, {
        chunks: [],
        length: 0,
        exited: false,
        exitCode: null,
        dirty: false,
        timer: null,
      })
    }
    return entries.get(id)
  }

  const flush = (id) => {
    const entry = entries.get(id)
    if (!entry?.dirty) return
    clearTimeout(entry.timer)
    entry.timer = null
    try {
      writeJson(preparedHistoryFile(id), {
        data: entry.chunks.join(''),
        exited: entry.exited,
        exitCode: entry.exitCode,
      })
      entry.dirty = false
    } catch (err) {
      // Keep the buffer dirty for the next append, explicit flush or release.
      console.warn('Could not save prepared terminal history', id, err.code)
    }
  }

  const markDirty = (id, entry) => {
    entry.dirty = true
    if (entry.exited) return flush(id)
    if (entry.timer) return
    entry.timer = setTimeout(() => flush(id), FLUSH_DELAY_MS)
    entry.timer.unref()
  }

  const seed = (id, snapshot) => {
    const entry = getEntry(id)
    const data = snapshot.data.slice(-SCROLLBACK_LIMIT)
    entry.chunks = [data]
    entry.length = data.length
    entry.exited = snapshot.exited === true
    entry.exitCode = Number.isInteger(snapshot.exitCode) ? snapshot.exitCode : null
    markDirty(id, entry)
  }

  const append = (id, chunk) => {
    if (typeof chunk !== 'string' || !chunk.length) return
    const entry = getEntry(id)
    const { chunks } = entry
    // Group small writes so trimming the front never copies the full history.
    const last = chunks.length - 1
    if (last >= 0 && chunks[last].length + chunk.length <= BLOCK_SIZE) chunks[last] += chunk
    else chunks.push(chunk)
    entry.length += chunk.length
    while (entry.length > SCROLLBACK_LIMIT) {
      const excess = entry.length - SCROLLBACK_LIMIT
      if (chunks[0].length <= excess) entry.length -= chunks.shift().length
      else {
        chunks[0] = chunks[0].slice(excess)
        entry.length = SCROLLBACK_LIMIT
      }
    }
    markDirty(id, entry)
  }

  const finish = (id, exitCode) => {
    const entry = getEntry(id)
    if (!entry.length && !entry.dirty) {
      const data = read(id)?.data ?? ''
      entry.chunks = [data]
      entry.length = data.length
    }
    entry.exited = true
    entry.exitCode = Number.isInteger(exitCode) ? exitCode : null
    markDirty(id, entry)
  }

  const release = (id) => {
    flush(id)
    entries.delete(id)
  }

  return { seed, append, finish, flush, release, read }
}

module.exports = { createPreparedHistory }
