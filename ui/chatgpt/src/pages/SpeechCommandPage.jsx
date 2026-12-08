import { useEffect, useRef, useState } from 'react'
import { Button, TextArea } from 'component-library'
import useDictation from '../common/useDictation.js'
import useSpeechSessionCommand from '../common/useSpeechSessionCommand.js'
import { ICONS, Icon } from '../../../harness/src/components/Sidebar/icons.jsx'

const DRAFT_KEY = 'harness-speech-command-draft'

const SpeechCommandPage = () => {
  const [defaultWorkspace] = useState(() => {
    const workspaceId = new URLSearchParams(window.location.search).get('workspace')
    if (!workspaceId) return null
    const separator = workspaceId.lastIndexOf('@')
    return separator < 0
      ? { id: workspaceId, machine: null }
      : { id: workspaceId.slice(0, separator), machine: workspaceId.slice(separator + 1) }
  })
  const [draft, setDraft] = useState(() => {
    try { return sessionStorage.getItem(DRAFT_KEY) || '' } catch { return '' }
  })
  const draftRef = useRef(draft)
  const [error, setError] = useState('')
  const updateDraft = value => {
    draftRef.current = value
    setDraft(value)
    setError('')
    try {
      if (value) sessionStorage.setItem(DRAFT_KEY, value)
      else sessionStorage.removeItem(DRAFT_KEY)
    } catch { /* Keep dictation usable when draft storage is unavailable. */ }
  }
  const command = useSpeechSessionCommand({
    draft,
    scope: DRAFT_KEY,
    defaultWorkspace,
    onSubmitted: () => updateDraft(''),
  })
  const submit = async text => {
    command.markSpeech()
    if (!await command.submit(text)) setError('Select a Harness workspace before recording, or say “new session in workspace name” followed by your prompt.')
  }
  const dictation = useDictation({
    sessionId: DRAFT_KEY,
    mode: 'speech-commands',
    onFinal: (text, delivery) => {
      const current = draftRef.current
      const combined = current && !/\s$/.test(current) ? `${current} ${text}` : `${current}${text}`
      command.markSpeech()
      updateDraft(combined)
      if (delivery) void submit(combined)
    },
  })

  useEffect(() => {
    if (command.locked) return
    const timer = setTimeout(() => dictation.toggle(), 0)
    return () => clearTimeout(timer)
  }, [])

  const send = event => {
    event?.preventDefault()
    if (command.busy || (command.locked && !command.canRetry)) return
    if (dictation.finishForSubmit('send')) return
    void submit(draftRef.current)
  }

  return (
    <main className="chatgpt__shell column">
      <form className="composer column card-section" onSubmit={send}>
        <h1>Record a new session</h1>
        <p className="composer__command-hint">Say your prompt to start a session with default settings in the selected workspace. To choose another workspace, say “new session in workspace name” followed by your prompt.</p>
        <label className="composer__label" htmlFor="speech-command">Prompt</label>
        <TextArea id="speech-command" className="composer__input" value={draft} highlights={command.highlights} onChange={event => {
          command.markSpeech()
          updateDraft(event.target.value)
        }} onSubmit={send} rows={3} maxLength={100000} disabled={command.busy || command.locked} />
        <div className="row composer__actions">
          <Button type="button" variant={dictation.recording ? 'danger' : 'secondary'} size="sm" onClick={dictation.recording ? send : dictation.toggle} onPointerDown={dictation.prepareMicrophone} disabled={command.busy || command.locked || dictation.pending || dictation.recoverable || !dictation.supported} aria-label={dictation.recording ? 'Stop and start session' : 'Start dictation'} aria-pressed={dictation.recording}>
            <Icon d={ICONS.microphone} />
            {dictation.recording ? 'Stop and start session' : 'Start dictation'}
          </Button>
          {(dictation.recording || dictation.pending || dictation.recoverable) && <Button type="button" variant="ghost" size="sm" onClick={dictation.discard}>Cancel dictation</Button>}
          {dictation.retryable && <Button type="button" variant="secondary" size="sm" onClick={dictation.retry}>Retry transcription</Button>}
          {dictation.recoverable && dictation.hasText && <Button type="button" variant="secondary" size="sm" onClick={dictation.useAvailable}>Use available text</Button>}
          <Button type="submit" variant="primary" size="sm" disabled={command.busy || dictation.recoverable || (command.locked && !command.canRetry) || (!draft.trim() && !dictation.recording && !dictation.pending)} loading={command.busy}>{command.canRetry ? 'Retry first prompt' : 'Start session'}</Button>
          <Button type="button" variant="ghost" size="sm" disabled={command.busy} onClick={() => {
            dictation.discard()
            command.dismiss()
            updateDraft('')
          }}>Clear command</Button>
        </div>
        <p className="composer__dictation-status" role="status">{dictation.status}</p>
        {dictation.error && <p className="composer__dictation-error" role="alert">{dictation.error}</p>}
        {dictation.downloads?.map(download => <a key={download.url} href={download.url} download={download.name}>Save audio part {download.part}</a>)}
        <p className="composer__command-status" role="status">{command.busy ? 'Starting Harness session…' : error || command.feedback || command.summary}</p>
        {command.sessionUrl && <a href={command.sessionUrl}>Open Harness to review</a>}
        <a href="/chatgpt/chat">Open ChatGPT</a>
      </form>
    </main>
  )
}

export default SpeechCommandPage
