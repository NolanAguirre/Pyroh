import { useKanbanApi } from './api'
import { useEffect, useRef, useState } from 'react'
import { AudioDictationRecovery, Button, readDictationDraft, writeDictationDraft } from 'component-library'
import useAudioDictation from '../../common/useAudioDictation'
import { useWorkspaceApi } from '../../common/workspaceApi'
import { Icon, ICONS } from '../Session/icons'

const storageKey = boardId => `harness.kanban-request.${boardId}`
const readRequest = boardId => {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey(boardId)) || 'null')
    return value?.boardId === boardId && typeof value.requestId === 'string' && typeof value.prompt === 'string' ? value : null
  } catch { return null }
}
const saveRequest = (boardId, value) => {
  try {
    if (value) localStorage.setItem(storageKey(boardId), JSON.stringify(value))
    else localStorage.removeItem(storageKey(boardId))
  } catch { /* The active form still tracks requests when storage is unavailable. */ }
}

const RequestForm = ({ board, workspaceId }) => {
  const { client } = useKanbanApi()
  const api = useWorkspaceApi()
  const [submission, setSubmission] = useState(() => readRequest(board.id))
  const draftKey = `harness.kanban-request-draft.${board.id}`
  const [prompt, setPromptState] = useState(() => submission?.prompt || readDictationDraft(draftKey))
  const promptRef = useRef(prompt)
  const setPrompt = (value, requireSaved = false) => {
    writeDictationDraft(draftKey, value, requireSaved)
    promptRef.current = value
    setPromptState(value)
  }
  const appendDictation = text => {
    if (text.trim()) setPrompt([promptRef.current.trim(), text].filter(Boolean).join(' '), true)
  }
  const [job, setJob] = useState(null)
  const [sending, setSending] = useState(false)
  const [rejected, setRejected] = useState(false)
  const [error, setError] = useState('')
  const [refreshError, setRefreshError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const sendingRef = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const dictation = useAudioDictation({
    scopeKey: board.id,
    contextKey: 'kanban',
    enabled: !submission && !sending,
    transcribeAudio: api.transcribeAudio,
    rewriteTranscript: api.rewriteTranscript,
    onProgress: appendDictation,
    onFinal: appendDictation,
  })

  useEffect(() => {
    if (!submission || sending || rejected) return
    const controller = new AbortController()
    let timer
    const poll = async () => {
      try {
        const state = await api.getKanbanAssistant(submission.requestId, { signal: controller.signal })
        if (controller.signal.aborted) return
        setJob(state)
        setError('')
        if (state.status === 'running') timer = setTimeout(poll, 2000)
        else {
          try {
            await client.refresh()
            if (!controller.signal.aborted) setRefreshError('')
          } catch {
            if (!controller.signal.aborted) setRefreshError('Could not refresh the board. Refresh it before sending more changes.')
          }
        }
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure.status === 404
          ? 'Request was not received. Retry submission to send the same request.'
          : `Could not get agent status: ${failure.message}`)
      }
    }
    void poll()
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [submission, sending, rejected, attempt])

  const submit = async event => {
    event?.preventDefault()
    if (sendingRef.current || dictation.recording || dictation.pending || dictation.recoverable) return
    const input = submission || { requestId: crypto.randomUUID(), boardId: board.id,
      ...(workspaceId ? { workspaceId } : {}), prompt: prompt.trim() }
    if (!input.prompt || input.prompt.length > 20000) return
    sendingRef.current = true
    saveRequest(board.id, input)
    setSubmission(input)
    setSending(true)
    setRejected(false)
    setError('')
    try {
      const state = await api.requestKanbanAssistant(input)
      if (mounted.current) setJob(state)
    } catch (failure) {
      if (mounted.current) {
        setRejected(failure.status === 400)
        setError(failure.status === 400 ? failure.message
          : `Could not confirm submission: ${failure.message}. Retry uses the same request.`)
      }
    } finally {
      sendingRef.current = false
      if (mounted.current) setSending(false)
    }
  }
  const reset = () => {
    saveRequest(board.id, null)
    setSubmission(null)
    setJob(null)
    setPrompt('')
    setError('')
    setRefreshError('')
    setRejected(false)
  }
  const finished = job && job.status !== 'running'
  const sessionUrl = job?.sessionId ? `?${new URLSearchParams({ workspace: api.tag('w_kanban'), session: api.tag(job.sessionId) })}` : null

  return <form className="kanban-assistant__form column" onSubmit={submit}>
    <p>Target: <strong>{board.title}</strong>. Claude will manage cards on this board.</p>
    <label className="kanban-assistant__label">Work request
      <textarea rows={4} maxLength={20000} value={prompt} disabled={Boolean(submission) || sending}
        onChange={event => setPrompt(event.target.value)} placeholder="Describe epics, child tasks, or card changes." />
    </label>
    {!submission && <div className="kanban-assistant__actions row">
      <Button type="button" size="sm" variant={dictation.recording ? 'danger' : 'secondary'}
        onClick={dictation.toggle} disabled={sending || dictation.pending || dictation.recoverable || !dictation.supported}
        onPointerDown={dictation.prepareMicrophone}
        aria-pressed={dictation.recording} aria-busy={dictation.pending} devId="kbvoice">
        <Icon d={ICONS.mic} />{dictation.recording ? 'Stop and transcribe' : dictation.fileCapture ? 'Record or choose audio' : 'Dictate request'}
      </Button>
      {(dictation.recording || dictation.pending) && <Button type="button" size="sm" variant="secondary" onClick={dictation.discard} devId="kbcancelvoice">Discard recording</Button>}
      <Button type="submit" size="sm" disabled={sending || dictation.recording || dictation.pending || dictation.recoverable || !prompt.trim() || prompt.length > 20000} devId="kbsendrequest">Send request</Button>
    </div>}
    {!submission && dictation.status && <p role="status">{dictation.status}</p>}
    {!submission && dictation.error && <p className="kanban__error" role="alert">{dictation.error}</p>}
    {dictation.capture}
    {!submission && <AudioDictationRecovery dictation={dictation} />}
    {!submission && prompt.length > 20000 && <p className="kanban__error" role="alert">Shorten the request to 20,000 characters before sending.</p>}
    {submission && <p role="status">{sending ? 'Submitting request…' : rejected ? 'Request not sent.' : !job ? 'Checking request…' : job.status === 'running' ? 'Agent is updating this board…' : job.status === 'completed' ? 'Request finished.' : 'Request stopped.'}</p>}
    {error && <div className="kanban-assistant__feedback" role="alert">
      <p className="kanban__error">{error}</p>
      <div className="kanban-assistant__actions row">
        {!rejected && <Button type="button" size="sm" variant="secondary" disabled={sending} onClick={() => setAttempt(value => value + 1)} devId="kbcheckrequest">Check status</Button>}
        {rejected && <Button type="button" size="sm" variant="secondary" onClick={() => {
          saveRequest(board.id, null)
          setSubmission(null)
          setRejected(false)
          setError('')
        }} devId="kbeditrequest">Edit request</Button>}
        {!job && <Button type="button" size="sm" variant="secondary" disabled={sending} onClick={() => void submit()} devId="kbretrysend">Retry submission</Button>}
      </div>
    </div>}
    {job?.error && <p className="kanban__error" role="alert">{job.error}</p>}
    {job?.result && <div className="kanban-assistant__result" role="status">{job.result}</div>}
    {refreshError && <p className="kanban__error" role="alert">{refreshError}</p>}
    {sessionUrl && <a href={sessionUrl} target="_blank" rel="noreferrer">Open agent session</a>}
    {finished && <Button type="button" size="sm" variant="secondary" onClick={reset} devId="kbnewrequest">New request</Button>}
  </form>
}

const KanbanAssistant = ({ board, boards, workspaceId }) => {
  const [open, setOpen] = useState(false)
  const [selectedId, setSelectedId] = useState('')
  const target = board || boards.find(item => item.id === selectedId)
  return <section className="kanban-assistant" aria-label="Kanban assistant">
    <Button type="button" size="sm" variant="ghost" className="kanban-assistant__trigger" onClick={() => setOpen(value => !value)} aria-expanded={open} aria-label={open ? 'Close request' : 'Dictate work request'} title={open ? 'Close request' : 'Dictate work request'} devId="kbassistant"><Icon d={ICONS.mic} /></Button>
    {open && <div className="kanban-assistant__panel">
      {!board && <label className="kanban-assistant__label">Target board
        <select value={selectedId} onChange={event => setSelectedId(event.target.value)}>
          <option value="">Select a board</option>
          {boards.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select>
      </label>}
      {target ? <RequestForm key={target.id} board={target} workspaceId={workspaceId} /> : <p>Select a board to dictate a request.</p>}
    </div>}
  </section>
}

export default KanbanAssistant
