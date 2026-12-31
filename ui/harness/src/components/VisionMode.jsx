import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, DevScope, randomUUID } from 'component-library'
import { runReference } from 'prompt-triggers'
import { splitId, tagId } from '../common/serviceRoutes'
import api from '../api'
import useProviders from '../useProviders'
import { cycleProgress, formatTime, hasText, statusLabel } from '../common/visionModeFormat'
import VisionModeSettings from './VisionModeSettings'
import CouncilHistory from './CouncilHistory'
import VisionModeRun from './VisionModeRun'
import './VisionMode.css'

const DEFAULT_LIMITS = { minimum: 1, maximum: 20 }
const DOCUMENTS = [['vision', 'Vision'], ['changelog', 'Changelog']]
// A start that failed with one of these was rejected, so a retry needs a new request.
const REJECTED_START = [400, 404, 409, 413, 415, 422]

const toDraft = (value) => ({
  implementer: { provider: value?.implementer?.provider || '', model: value?.implementer?.model || '' },
  cycleCount: value?.cycleCount ?? DEFAULT_LIMITS.minimum,
  completeVision: value?.completeVision ?? false,
})
const toSummary = ({ id, workspaceId, status, phase, cycle, cycleCount, completeVision, stopReason, createdAt, endedAt }) => ({
  id, workspaceId, status, phase, cycle, cycleCount, completeVision, stopReason, createdAt, endedAt,
})
const isActive = (item) => item.status === 'running' || item.status === 'awaiting_user'
const documentState = (documents, name) => {
  const item = documents.find(entry => entry.document === name)
  if (!item) return 'unknown'
  if (!item.exists) return 'missing'
  return hasText(item.revision) ? `found (revision ${item.revision})` : 'found'
}

const VisionMode = ({ devId, workspace, visionId, onSelectVision, onOpenSession }) => {
  const providers = useProviders(workspace.id)
  const [settings, setSettings] = useState(null)
  const ready = Boolean(settings)
  const [saved, setSaved] = useState(null)
  const [limits, setLimits] = useState(DEFAULT_LIMITS)
  const [documents, setDocuments] = useState([])
  const [runs, setRuns] = useState([])
  const [defaultId, setDefaultId] = useState('')
  const selectedId = visionId && runReference('vision', visionId)
    ? tagId(visionId.toLowerCase(), splitId(workspace.id).machine)
    : defaultId
  const selectRun = id => {
    setDefaultId(id)
    onSelectVision?.(id)
  }
  const [run, setRun] = useState(null)
  const [acting, setActing] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const busy = acting || retrying
  const [error, setError] = useState('')
  const [pollError, setPollError] = useState('')
  const [runError, setRunError] = useState('')
  const [notice, setNotice] = useState('')
  const [loadRevision, setLoadRevision] = useState(0)
  const [pollRevision, setPollRevision] = useState(0)
  const [pending, setPending] = useState(null)
  const actionLock = useRef(false)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setError('')
    Promise.all([
      api.getVisionModeSettings(workspace.id, { signal: controller.signal }),
      api.listVisionModeRuns(workspace.id, { signal: controller.signal }),
    ]).then(([stored, history]) => {
      if (controller.signal.aborted) return
      const draft = toDraft(stored.settings || stored.defaults)
      setSettings(draft)
      setSaved(draft)
      setLimits({ ...DEFAULT_LIMITS, ...stored.limits?.cycleCount })
      setRuns(history.runs)
      setDocuments(history.documents)
      setDefaultId(history.runs.find(isActive)?.id || history.runs[0]?.id || '')
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause.message)
    })
    return () => controller.abort()
  }, [workspace.id, loadRevision])

  const updateRun = useCallback(current => {
    setRun(current)
    setPollError('')
    setRuns(previous => (previous.some(item => item.id === current.id)
      ? previous.map(item => (item.id === current.id ? toSummary(current) : item))
      : [toSummary(current), ...previous]))
  }, [])
  const refreshRun = current => {
    if (current) updateRun(current)
    setPollRevision(value => value + 1)
  }

  useEffect(() => {
    const resumed = ({ detail }) => {
      if (detail.workspaceId !== workspace.id) return
      if (detail.id === selectedId) setPollRevision(value => value + 1)
      setRuns(previous => previous.map(item => item.id === detail.id ? toSummary(detail) : item))
    }
    window.addEventListener('pyroh:vision-resumed', resumed)
    return () => window.removeEventListener('pyroh:vision-resumed', resumed)
  }, [selectedId, workspace.id])

  useEffect(() => {
    // Keep the shown run while it reloads; clear it only when another run is selected.
    setRun(previous => (previous?.id === selectedId ? previous : null))
    setPollError('')
    setRunError('')
    if (!selectedId || !ready) return
    const controller = new AbortController()
    let timer
    const load = async () => {
      try {
        const { run: current } = await api.getVisionModeRun(selectedId, { signal: controller.signal })
        if (controller.signal.aborted) return
        if (current.workspaceId !== workspace.id) {
          setRunError('This Vision mode run belongs to another workspace.')
          return
        }
        updateRun(current)
        if (current.status === 'running') timer = setTimeout(load, 1500)
      } catch (cause) {
        if (controller.signal.aborted) return
        if (cause.status === 404) {
          setRunError(cause.message)
          return
        }
        setPollError(cause.message)
        timer = setTimeout(load, 5000)
      }
    }
    load()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [selectedId, pollRevision, workspace.id, ready, updateRun])

  // Runs one action at a time and resolves to whether it succeeded.
  const act = async (action, failure) => {
    if (actionLock.current) return false
    actionLock.current = true
    setActing(true)
    setError('')
    setNotice('')
    try {
      await action()
      return true
    } catch (cause) {
      if (mounted.current) setError(failure ? `${failure}: ${cause.message}` : cause.message)
      return false
    } finally {
      actionLock.current = false
      if (mounted.current) setActing(false)
    }
  }
  const start = () => act(async () => {
    const request = pending || { id: randomUUID(), workspaceId: workspace.id }
    setPending(request)
    let created
    try { ({ run: created } = await api.startVisionMode(request)) }
    catch (cause) {
      if (REJECTED_START.includes(cause.status) && mounted.current) setPending(null)
      throw cause
    }
    if (!mounted.current) return
    setPending(null)
    setRuns(previous => [toSummary(created), ...previous.filter(item => item.id !== created.id)])
    selectRun(created.id)
    setPollRevision(value => value + 1)
  }, 'Vision mode did not start')
  const save = () => act(async () => {
    const result = await api.saveVisionModeSettings(workspace.id, {
      implementer: { provider: settings.implementer.provider, model: settings.implementer.model.trim() },
      cycleCount: settings.cycleCount,
      completeVision: settings.completeVision,
    })
    if (!mounted.current) return
    const draft = toDraft(result.settings)
    setSettings(draft)
    setSaved(draft)
    setNotice('Vision mode settings saved for this server.')
  }, 'Vision mode settings were not saved')
  const refresh = () => act(async () => {
    const history = await api.listVisionModeRuns(workspace.id)
    if (!mounted.current) return
    setRuns(history.runs)
    setDocuments(history.documents)
    setPollRevision(value => value + 1)
  }, 'Refresh failed')
  const stop = () => act(async () => {
    await api.stopVisionModeRun(selectedId)
    if (mounted.current) {
      setNotice('Stop requested. Waiting for Vision mode to finish stopping.')
      setPollRevision(value => value + 1)
    }
  }, 'Stop failed')
  const answer = (text) => act(async () => {
    const { run: resumed } = await api.answerVisionModeRun(selectedId, text)
    if (!mounted.current) return
    if (resumed) setRun(resumed)
    setNotice('Answers sent. Vision mode is resuming.')
    setPollRevision(value => value + 1)
  }, 'Answers were not sent')

  const running = runs.some(isActive)
  const otherActive = runs.find(item => item.id !== selectedId && isActive(item))
  const frozen = busy || Boolean(pending)
  const visionExists = documents.find(item => item.document === 'vision')?.exists === true
  const valid = Boolean(settings && settings.implementer.provider && settings.implementer.model.trim()
    && Number.isInteger(settings.cycleCount) && settings.cycleCount >= limits.minimum && settings.cycleCount <= limits.maximum)
  const dirty = Boolean(settings && saved && (settings.implementer.provider !== saved.implementer.provider
    || settings.implementer.model !== saved.implementer.model || settings.cycleCount !== saved.cycleCount
    || settings.completeVision !== saved.completeVision))

  return (
    <DevScope id={devId} state={{ selected: selectedId || undefined, busy: busy || undefined }}>
      <div className="vision-mode__content column">
        {error && <DevScope id="r4y8boz"><p className="hint hint--error" role="alert">{error}</p></DevScope>}
        {notice && <DevScope id="d2w6kah"><p className="hint" role="status">{notice}</p></DevScope>}
        {!settings ? (
          <DevScope id="x5j0tne"><Button onClick={() => setLoadRevision(value => value + 1)}>Reload Vision mode settings</Button></DevScope>
        ) : (
          <>
            <p className="hint">Each member’s summarizer reads the vision and any existing changelog, then leaves completed work out of the council brief. The council reviews proposals, resolves questions and votes on the implementation handoff. After implementation, a separate Ask mode session summarizes the changes for the changelog. The changelog can be missing before the first cycle. Vision pauses for your answers and stops on failures.</p>
            <VisionModeSettings devId="g1m7psy" settings={settings} limits={limits} providers={providers} frozen={frozen}
              valid={valid} dirty={dirty} onChange={setSettings} onSave={save} />
            <DevScope id="l9v3fqc" state={{ vision: visionExists }}>
              <p className="vision-mode__documents">
                Documents: {DOCUMENTS.map(([name, label]) => `${label}: ${documentState(documents, name)}`).join(' · ')}
              </p>
            </DevScope>
            {!visionExists && <p className="hint hint--warn" role="status">The vision document is missing. An agent must create it through the Vision MCP before Vision mode can start.</p>}
            {pending && <p className="hint">Request {pending.id} is pending. Retry uses the same request and cannot create a duplicate run.</p>}
            <div className="vision-mode__row row">
              <Button variant="primary" loading={acting} disabled={busy || (!pending && (!visionExists || running))} onClick={start} devId="o6e2ziw">
                {pending ? 'Retry start' : 'Start Vision mode'}
              </Button>
              <Button disabled={busy} onClick={refresh} devId="b3u8kxm">Refresh</Button>
              {otherActive && <Button disabled={busy} onClick={() => selectRun(otherActive.id)}>View active run</Button>}
            </div>
          </>
        )}
        <CouncilHistory workspaceId={workspace.id} />
        <DevScope id="p8h4jwy" state={{ selected: selectedId || undefined }}>
          <label className="field">
            <span className="field__label">Saved runs for {workspace.name}</span>
            <select className="vision-mode__input" value={selectedId} disabled={busy} onChange={event => selectRun(event.target.value)}>
              <option value="">Select a run</option>
              {runs.map(item => <option key={item.id} value={item.id}>{formatTime(item.createdAt)} · {statusLabel(item.status)} · cycle {cycleProgress(item)}</option>)}
            </select>
          </label>
        </DevScope>
        {pollError && <DevScope id="c7n1rgs"><p className="hint hint--error" role="alert">Status unavailable: {pollError}. Retrying.</p></DevScope>}
        {runError && <p className="hint hint--error" role="alert">{runError}</p>}
        {run && run.id === selectedId && !runError && (
          <VisionModeRun key={run.id} devId="f4z9tqe" run={run} busy={busy} blocked={Boolean(otherActive)} onStop={stop} onAnswer={answer}
            onOpenSession={onOpenSession} onRefresh={refreshRun} onBusyChange={setRetrying} />
        )}
      </div>
    </DevScope>
  )
}

export default VisionMode
