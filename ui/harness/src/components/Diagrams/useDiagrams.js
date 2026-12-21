import { useEffect, useState } from 'react'
import { useWorkspaceApi, useWorkspaceId } from '../../common/workspaceApi'
import { blankFlow, exampleFlow, fromDiagram } from './flow'

const summary = ({ id, title, revision, modeId, updatedAt }) => ({ id, title, revision, modeId, updatedAt })

const useDiagrams = () => {
  const api = useWorkspaceApi()
  const workspaceId = useWorkspaceId()
  const [list, setList] = useState([])
  const [file, setFile] = useState(null)
  const [busy, setBusy] = useState('Loading')
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [attempt, setAttempt] = useState(0)

  const replace = (initial, saved = null, example = false) => {
    setFile(previous => ({ initial, saved, example, key: (previous?.key || 0) + 1 }))
    setError('')
    setConflict(false)
  }

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const load = async () => {
      setBusy('Loading')
      setError('')
      try {
        const { diagrams } = await api.listDiagrams(workspaceId, signal)
        if (signal.aborted) return
        setList(diagrams)
        if (!diagrams.length) return replace(exampleFlow(), null, true)
        const { diagram } = await api.getDiagram(workspaceId, diagrams[0].id, signal)
        if (!signal.aborted) replace(fromDiagram(diagram), diagram)
      } catch (err) {
        if (!signal.aborted) setError(`Could not open diagrams. ${err.message}`)
      } finally {
        if (!signal.aborted) setBusy('')
      }
    }
    load()
    return () => controller.abort()
  }, [api, workspaceId, attempt])

  const run = async (action, request) => {
    if (busy) return
    setBusy(action)
    setError('')
    try {
      await request()
      setConflict(false)
    } catch (err) {
      if (err.status === 409 || err.status === 404) {
        setConflict(true)
        setError('The saved diagram changed or was deleted. Save a copy to keep your edits.')
      } else {
        setError(`${action} failed. ${err.message}`)
      }
    } finally {
      setBusy('')
    }
  }

  const open = id => run('Opening', async () => {
    const { diagram } = await api.getDiagram(workspaceId, id)
    replace(fromDiagram(diagram), diagram)
  })

  const save = (data, copy = false) => run('Saving', async () => {
    const saved = copy ? null : file.saved
    const { diagram } = await api.saveDiagram(workspaceId, saved?.id, {
      ...data,
      title: copy ? `${data.title.slice(0, 113)} (copy)` : data.title,
      revision: saved?.revision,
    })
    if (copy) replace(fromDiagram(diagram), diagram)
    else setFile(current => ({ ...current, saved: diagram, example: false }))
    setList(current => [summary(diagram), ...current.filter(item => item.id !== diagram.id)])
  })

  const remove = () => {
    const { id, title, revision } = file.saved
    if (!window.confirm(`Delete “${title}” and discard its edits? This cannot be undone.`)) return
    return run('Deleting', async () => {
      await api.deleteDiagram(workspaceId, id, revision)
      setList(current => current.filter(item => item.id !== id))
      replace(blankFlow())
    })
  }

  return {
    list, file, busy, error, conflict, open, save, remove,
    retry: () => setAttempt(value => value + 1),
    create: () => replace(blankFlow()),
    example: () => replace(exampleFlow(), null, true),
  }
}

export default useDiagrams
