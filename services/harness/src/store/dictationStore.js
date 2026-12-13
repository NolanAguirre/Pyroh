const crypto = require('crypto')
const path = require('path')
const config = require('../config')
const paths = require('./paths')
const fileLock = require('./fileLock')
const { ensureDir, readJson, writeJson } = require('./jsonFile')

const MAX_NOTES = 200
const MAX_NOTE_LENGTH = 20000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }) }

const createDictationStore = (writeDir = config.writeDir) => {
  const file = paths.dictationFile(writeDir)

  const read = () => {
    const saved = readJson(file, null)
    return { notes: Array.isArray(saved?.notes) ? saved.notes : [], summary: saved?.summary || null,
      revision: Number.isSafeInteger(saved?.revision) ? saved.revision : 0 }
  }

  const update = change => {
    ensureDir(path.dirname(file))
    const lock = fileLock.acquire(`${file}.lock`)
    try {
      const current = read()
      const next = change(current)
      // The revision lets a page ignore a response older than the state it already shows.
      return next === current ? current : writeJson(file, { ...next, revision: current.revision + 1 })
    } finally {
      lock.release()
    }
  }

  // Identifies the notes a summary was written from, so later edits mark it stale.
  const signature = notes => crypto.createHash('sha256')
    .update(JSON.stringify(notes.map(note => [note.id, note.text]))).digest('hex')

  const noteId = id => {
    if (typeof id !== 'string' || !UUID.test(id)) fail('A valid note ID is required')
    return id.toLowerCase()
  }

  const addNote = ({ id, text } = {}) => {
    const key = noteId(id)
    if (typeof text !== 'string' || !text.trim()) fail('Say or type a note first')
    const value = text.trim()
    if (value.length > MAX_NOTE_LENGTH) fail(`A note can be up to ${MAX_NOTE_LENGTH.toLocaleString('en-US')} characters`)
    return update(state => {
      const existing = state.notes.find(note => note.id === key)
      // A retry after a lost response must not save the note twice.
      if (existing) return existing.text === value ? state : fail('Note ID already belongs to another note', 409)
      if (state.notes.length >= MAX_NOTES) fail(`Remove some notes first. The limit is ${MAX_NOTES} notes.`)
      return { ...state, notes: [...state.notes, { id: key, text: value, createdAt: new Date().toISOString() }] }
    })
  }

  const removeNote = id => {
    const key = noteId(id)
    return update(state => {
      const notes = state.notes.filter(note => note.id !== key)
      if (notes.length === state.notes.length) return state
      return { ...state, notes, summary: notes.length ? state.summary : null }
    })
  }

  const clear = () => update(state => (state.notes.length || state.summary ? { ...state, notes: [], summary: null } : state))

  const saveSummary = ({ text, signature: source, noteCount }) => update(state => {
    // Notes cleared while the summary was being written leave nothing to describe.
    if (!state.notes.length) return state
    return { ...state, summary: { text, signature: source, noteCount, createdAt: new Date().toISOString() } }
  })

  return { read, signature, addNote, removeNote, clear, saveSummary }
}

module.exports = createDictationStore()
