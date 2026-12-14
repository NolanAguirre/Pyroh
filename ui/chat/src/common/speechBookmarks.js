const STORAGE_KEY = 'chatgpt.speech-bookmarks.v1'
const MAX_ENTRIES = 32
const MAX_TEXT_LENGTH = 250000
const MAX_STORAGE_LENGTH = 1000000

const entryKey = entry => JSON.stringify([entry.scope, entry.sourceId])

const isBookmark = entry => entry && typeof entry.scope === 'string' && entry.scope.length <= 4096
  && typeof entry.sourceId === 'string' && entry.sourceId.length <= 4096
  && (entry.newestSourceId === undefined || (typeof entry.newestSourceId === 'string' && entry.newestSourceId.length <= 4096))
  && typeof entry.text === 'string' && entry.text.trim() && entry.text.length <= MAX_TEXT_LENGTH
  && Number.isSafeInteger(entry.start) && entry.start >= 0 && entry.start < entry.text.length
  && Number.isSafeInteger(entry.updatedAt) && entry.updatedAt >= 0

const readStorage = () => {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (!raw || raw.length > MAX_STORAGE_LENGTH) return []
    const entries = JSON.parse(raw)
    return Array.isArray(entries) ? entries.filter(isBookmark).slice(0, MAX_ENTRIES) : []
  } catch {
    return []
  }
}

const createSpeechBookmarks = () => {
  let entries = readStorage()

  const persist = () => {
    entries.sort((left, right) => right.updatedAt - left.updatedAt)
    entries = entries.slice(0, MAX_ENTRIES)
    let serialized = JSON.stringify(entries)
    while (serialized.length > MAX_STORAGE_LENGTH && entries.length) {
      entries.pop()
      serialized = JSON.stringify(entries)
    }
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, serialized)
    } catch {
      // Keep the bounded in-memory bookmarks when browser storage is unavailable.
    }
  }

  const merge = () => {
    const merged = new Map()
    for (const entry of [...readStorage(), ...entries]) {
      const key = entryKey(entry)
      if (!merged.has(key) || merged.get(key).updatedAt <= entry.updatedAt) merged.set(key, entry)
    }
    entries = [...merged.values()]
  }

  const save = bookmark => {
    const entry = { ...bookmark, updatedAt: Date.now() }
    if (!isBookmark(entry)) return
    merge()
    entries = entries.filter(candidate => entryKey(candidate) !== entryKey(entry))
    entries.unshift(entry)
    persist()
  }

  const remove = (scope, sourceId) => {
    merge()
    entries = entries.filter(entry => entry.scope !== scope || entry.sourceId !== sourceId)
    persist()
  }

  const latest = (scope, sources, newestSourceId) => {
    if (!newestSourceId) return null
    const entry = entries
      .filter(candidate => candidate.scope === scope
        && (candidate.newestSourceId === newestSourceId || candidate.sourceId === newestSourceId)
        && sources.get(candidate.sourceId)?.text.startsWith(candidate.text))
      .reduce((latestEntry, candidate) => !latestEntry || candidate.updatedAt > latestEntry.updatedAt ? candidate : latestEntry, null)
    // Resume against current canonical text, including any appended content.
    return entry ? { ...entry, text: sources.get(entry.sourceId).text } : null
  }

  const invalidate = (scope, sources) => {
    // Missing messages may still be loading. Appended text preserves offsets.
    const stale = entries.filter(entry => entry.scope === scope && sources.has(entry.sourceId)
      && !sources.get(entry.sourceId)?.text.startsWith(entry.text))
    for (const entry of stale) remove(scope, entry.sourceId)
  }

  return { save, remove, latest, invalidate }
}

export default createSpeechBookmarks
