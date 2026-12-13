import { useCallback, useEffect, useRef, useState } from 'react'
import { randomUUID } from 'component-library'
import api from './api'

const useDictateNotes = () => {
  const [data, setData] = useState(null)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [changing, setChanging] = useState(false)
  const [summarizing, setSummarizing] = useState(false)
  const active = useRef(false)
  const locks = useRef(new Set())
  const pendingNote = useRef(null)

  // Responses can arrive out of order, so an older revision never replaces a newer one.
  const apply = result => setData(current => (!current || result.revision >= current.revision ? result : current))

  const load = useCallback(async () => {
    try {
      const result = await api.load()
      if (!active.current) return
      apply(result)
      setLoadError('')
    } catch (failure) {
      if (active.current) setLoadError(failure.message)
    }
  }, [])

  useEffect(() => {
    active.current = true
    void load()
    return () => { active.current = false }
  }, [load])

  const act = async (key, setBusy, request) => {
    if (locks.current.has(key)) return false
    locks.current.add(key)
    setBusy(true)
    setError('')
    try {
      const result = await request()
      if (active.current) {
        apply(result)
        setLoadError('')
      }
      return true
    } catch (failure) {
      if (active.current) setError(failure.message)
      return false
    } finally {
      locks.current.delete(key)
      if (active.current) setBusy(false)
    }
  }

  const addNote = text => {
    const value = text.trim()
    if (!value) return Promise.resolve(false)
    // A retry of the same text reuses its ID, so a lost response cannot save the note twice.
    if (pendingNote.current?.text !== value) pendingNote.current = { id: randomUUID(), text: value }
    const note = pendingNote.current
    return act('save', setSaving, async () => {
      const result = await api.addNote(note)
      if (pendingNote.current === note) pendingNote.current = null
      return result
    })
  }

  return {
    notes: data?.notes || [],
    summary: data?.summary || null,
    loaded: Boolean(data),
    loadError,
    error,
    saving,
    changing,
    summarizing,
    reload: load,
    addNote,
    removeNote: id => act('change', setChanging, () => api.removeNote(id)),
    clearNotes: () => act('change', setChanging, api.clearNotes),
    summarize: () => act('summary', setSummarizing, api.summarize),
  }
}

export default useDictateNotes
