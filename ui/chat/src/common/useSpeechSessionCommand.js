import { useEffect, useRef, useState } from 'react'
import { matchSpeechCommand, parseSpeechCommand, resolveSpeechWorkspace } from './speechCommands.js'
import createSpeechSessionApi from './speechSessionApi.js'

const api = createSpeechSessionApi()
const readSaved = key => {
  try { return JSON.parse(sessionStorage.getItem(key) || 'null') } catch { return null }
}
const save = (key, value) => {
  if (value) sessionStorage.setItem(key, JSON.stringify(value))
  else sessionStorage.removeItem(key)
}

const useSpeechSessionCommand = ({ draft, scope, onSubmitted, onNavigate, defaultWorkspace = null, disabled = false }) => {
  const key = `chatgpt.speechCommand.${scope}`
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const [, setRevision] = useState(0)
  const state = useRef(null)
  if (state.current?.key !== key) state.current = { key, saved: disabled ? null : readSaved(key), busy: false }
  const current = state.current
  const [catalog, setCatalog] = useState(null)
  const [registry, setRegistry] = useState(null)
  const [lookupError, setLookupError] = useState('')
  const [error, setError] = useState('')
  const enabled = Boolean(current.saved?.speech)
  const active = enabled && Boolean(matchSpeechCommand(draft))
  const workspaceResult = active && catalog ? resolveSpeechWorkspace(draft, catalog) : null
  const workspace = workspaceResult?.workspace
  const workspaceKey = workspace ? `${workspace.id}@${workspace.machine || ''}` : ''
  const modes = registry?.key === workspaceKey ? registry.modes : null
  const parsed = active && catalog && modes ? parseSpeechCommand(draft, { workspaces: catalog, modes }) : workspaceResult

  const update = value => {
    save(key, value)
    current.saved = value
    setRevision(value => value + 1)
  }

  const markSpeech = () => {
    if (disabled || current.saved?.pending) return
    current.saved = { speech: true }
    try { save(key, current.saved) } catch { /* Submission requires durable storage before creating a session. */ }
    setRevision(value => value + 1)
    setError('')
  }

  const dismiss = () => {
    if (disabled || current.busy) return
    try { save(key, null) } catch { /* Keep ordinary chat usable when browser storage is unavailable. */ }
    current.saved = null
    setRevision(value => value + 1)
    setError('')
  }

  useEffect(() => {
    setError('')
  }, [draft, key])

  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    setLookupError('')
    api.listWorkspaces({ signal: controller.signal })
      .then(setCatalog)
      .catch(failure => { if (!controller.signal.aborted) setLookupError(failure.message) })
    return () => controller.abort()
  }, [active, key])

  useEffect(() => {
    if (!workspace) return
    const controller = new AbortController()
    setLookupError('')
    api.getModes(workspace, { signal: controller.signal })
      .then(modes => setRegistry({ key: workspaceKey, modes }))
      .catch(failure => { if (!controller.signal.aborted) setLookupError(failure.message) })
    return () => controller.abort()
  }, [workspaceKey])

  const navigate = pending => {
    if (!mounted.current) return
    const href = api.sessionUrl(pending.workspace, pending.session)
    if (onNavigate?.(href) === false) throw new Error('Session started. Save or discard editor changes, then open the session to review it.')
    onSubmitted(pending.text)
    update(null)
    if (!onNavigate) window.location.assign(href)
  }

  const transmit = async pending => {
    const sessionId = api.taggedId(pending.session.id, pending.workspace.machine)
    // Harness resumes this exact durable submission after navigation or a lost response.
    save(`harness.promptSubmission.${sessionId}`, {
      request: pending.request,
      context: { mode: pending.request.mode, defaultMode: 'agent', isFork: false, isNewChat: false },
      received: false,
    })
    const { submission } = await api.submit(pending.workspace, pending.session, pending.request)
    if (submission.status === 'failed') throw new Error(submission.error || 'The first prompt could not be started. Open the session to review it.')
    navigate(pending)
  }

  const matches = text => Boolean(current.saved?.speech && matchSpeechCommand(text))

  const submit = async (text, { hasAttachments = false } = {}) => {
    const explicit = matchSpeechCommand(text)
    if (!current.saved?.speech || (!explicit && !defaultWorkspace)) return false
    if (current.busy) return true
    current.busy = true
    setError('')
    setRevision(value => value + 1)
    try {
      if (hasAttachments) throw new Error('Remove attachments before starting a Harness session. This speech command sends text only.')
      if (current.saved.pending) {
        const pending = current.saved.pending
        if (!pending.session) throw new Error('Session creation could not be confirmed. Open Harness and check for the session before starting another command.')
        await transmit(pending)
        return true
      }
      if (!text.trim()) throw new Error('Record or enter a prompt before starting a session.')
      const resolveCommand = async () => {
        if (!explicit) return { workspace: defaultWorkspace, mode: 'agent', prompt: text }
        const workspaces = await api.listWorkspaces()
        setCatalog(workspaces)
        const resolved = resolveSpeechWorkspace(text, workspaces)
        if (resolved.error) throw new Error(resolved.error)
        const modes = await api.getModes(resolved.workspace)
        setRegistry({ key: `${resolved.workspace.id}@${resolved.workspace.machine || ''}`, modes })
        return parseSpeechCommand(text, { workspaces, modes })
      }
      const command = await resolveCommand()
      if (command.error) throw new Error(command.error)
      const pending = { text, workspace: command.workspace, session: null,
        request: { id: crypto.randomUUID(), action: 'run', mode: command.mode, prompt: command.prompt, speechToText: true },
      }
      // Persist before creation. An uncertain response must never create a second session on retry.
      update({ speech: true, pending })
      try {
        pending.session = await api.createSession(command.workspace)
      } catch (failure) {
        if (failure.status >= 400 && failure.status < 500) update({ speech: true })
        throw failure
      }
      update({ speech: true, pending })
      await transmit(pending)
    } catch (failure) {
      setError(current.saved?.pending && !current.saved.pending.session
        ? `${failure.message} Session creation could not be confirmed. Open Harness and check before starting another command.`
        : failure.message)
    } finally {
      current.busy = false
      setRevision(value => value + 1)
    }
    return true
  }

  const pending = current.saved?.pending
  const feedback = error || lookupError || parsed?.error || (active && (!catalog || (workspace && !modes)) ? 'Loading Harness workspaces and modes…' : '')
  return {
    active,
    busy: current.busy,
    locked: Boolean(pending),
    highlights: active ? parsed?.highlights : undefined,
    feedback,
    summary: active && parsed?.prompt && !feedback ? `New session in ${workspace.name} · ${parsed.mode}` : '',
    sessionUrl: pending ? api.sessionUrl(pending.workspace, pending.session) : '',
    canRetry: Boolean(pending?.session),
    markSpeech,
    dismiss,
    submit,
    matches,
  }
}

export default useSpeechSessionCommand
