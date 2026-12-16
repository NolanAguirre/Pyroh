import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, DevScope, TextArea } from 'component-library'
import { splitId, tagId } from '../../../harness/src/common/serviceRoutes'
import createChatApi from '../common/chatApi.js'
import useDictation from '../common/useDictation.js'
import useSpeechSessionCommand from '../common/useSpeechSessionCommand.js'
import { ICONS, Icon } from '../../../harness/src/components/Sidebar/icons.jsx'
import DictateBox from '../../../harness/src/components/Dictate/DictateBox.jsx'
import './SpeechCommandPage.css'

const SessionCommandPage = ({ embedded = false, workspaceId, machine, onNavigate }) => {
  const defaultWorkspace = workspaceId ? splitId(workspaceId) : null
  const draftKey = tagId('harness-speech-command-draft', machine)
  const client = useMemo(() => createChatApi(machine), [machine])
  const [draft, setDraft] = useState(() => {
    try { return sessionStorage.getItem(draftKey) || '' } catch { return '' }
  })
  const draftRef = useRef(draft)
  const [error, setError] = useState('')
  const updateDraft = (value, requireSaved = false) => {
    try {
      if (value) sessionStorage.setItem(draftKey, value)
      else sessionStorage.removeItem(draftKey)
    } catch (failure) {
      if (requireSaved) throw failure
    }
    draftRef.current = value
    setDraft(value)
    setError('')
  }
  const command = useSpeechSessionCommand({
    draft,
    scope: draftKey,
    defaultWorkspace,
    onNavigate,
    onSubmitted: () => updateDraft(''),
  })
  const submit = async text => {
    command.markSpeech()
    if (!await command.submit(text)) setError('Select a Harness workspace before recording, or say “new session in workspace name” followed by your prompt.')
  }
  const appendDictation = text => {
    const current = draftRef.current
    if (!text.trim()) return current
    const combined = current && !/\s$/.test(current) ? `${current} ${text}` : `${current}${text}`
    command.markSpeech()
    updateDraft(combined, true)
    return combined
  }
  const dictation = useDictation({
    sessionId: draftKey,
    client,
    mode: 'speech-commands',
    deferRewrite: true,
    onProgress: appendDictation,
    onFinal: (text, delivery, { autoSubmit = true } = {}) => {
      const combined = appendDictation(text)
      if (delivery && autoSubmit) void submit(combined)
    },
  })

  useEffect(() => {
    if (command.locked || dictation.fileCapture) return
    const timer = setTimeout(() => dictation.toggle(), 0)
    return () => clearTimeout(timer)
  }, [])

  const send = event => {
    event?.preventDefault()
    if (command.busy || (command.locked && !command.canRetry)) return
    if (dictation.finishForSubmit('send')) return
    void submit(draftRef.current)
  }

  const Container = embedded ? 'section' : 'main'
  const prefix = embedded ? 'session-recording' : 'composer'
  const dictationLabel = dictation.recording ? 'Stop and start session' : dictation.fileCapture ? 'Record or choose audio' : 'Start dictation'

  return (
    <Container className={embedded ? 'session-recording column' : 'chatgpt__shell column'} role={embedded ? 'dialog' : undefined} aria-modal={embedded ? true : undefined} aria-labelledby="speech-command-title">
      <form className={`${embedded ? 'session-recording__form' : 'composer'} column card-section`} onSubmit={send}>
        <h1 id="speech-command-title">Record a new session</h1>
        <p className={`${prefix}__command-hint`}>Say your prompt to start a session with default settings in the selected workspace. To choose another workspace, say “new session in workspace name” followed by your prompt.</p>
        <label className={`${prefix}__label`} htmlFor="speech-command">Prompt</label>
        <TextArea id="speech-command" className={`${prefix}__input`} value={draft} highlights={command.highlights} onChange={event => {
          command.markSpeech()
          updateDraft(event.target.value)
        }} onSubmit={send} rows={3} maxLength={100000} disabled={command.busy || command.locked} />
        <div className={`row ${prefix}__actions`}>
          <Button type="button" variant={dictation.recording ? 'danger' : 'secondary'} size="sm" onClick={dictation.recording ? send : dictation.toggle} onPointerDown={dictation.prepareMicrophone} disabled={command.busy || command.locked || dictation.pending || dictation.recoverable || !dictation.supported} aria-label={dictationLabel} aria-pressed={dictation.recording}>
            <Icon d={ICONS.microphone} />
            {dictationLabel}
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
        {dictation.capture}
        <p className={`${prefix}__dictation-status`} role="status">{dictation.status}</p>
        {dictation.error && <p className={`${prefix}__dictation-error`} role="alert">{dictation.error}</p>}
        {dictation.downloads?.map(download => <a key={download.url} href={download.url} download={download.name}>Save audio part {download.part}</a>)}
        <p className={`${prefix}__command-status`} role="status">{command.busy ? 'Starting Harness session…' : error || command.feedback || command.summary}</p>
        {command.sessionUrl && <a href={command.sessionUrl} onClick={onNavigate ? event => {
          event.preventDefault()
          onNavigate(command.sessionUrl)
        } : undefined}>Open Harness to review</a>}
        {!embedded && <a href={machine ? `/chat/chat?${new URLSearchParams({ workspace: workspaceId })}` : '/chat/chat'}>Open Chat</a>}
      </form>
    </Container>
  )
}

const SpeechCommandPage = ({ workspaceId = new URLSearchParams(window.location.search).get('workspace'), machine = splitId(workspaceId).machine, ...props }) => {
  const [mode, setMode] = useState('dictate')
  return (
    <div className={`speech-window${props.embedded ? '' : ' speech-window--page'} column`}>
      <DevScope id="z11yb8p" state={{ mode }}>
        <nav className="speech-window__modes row" aria-label="Speech window mode">
          <Button type="button" size="sm" variant={mode === 'dictate' ? 'primary' : 'secondary'} aria-pressed={mode === 'dictate'} onClick={() => setMode('dictate')}>Dictate</Button>
          <Button type="button" size="sm" variant={mode === 'session' ? 'primary' : 'secondary'} aria-pressed={mode === 'session'} onClick={() => setMode('session')}>New session</Button>
        </nav>
      </DevScope>
      {mode === 'dictate' ? <DictateBox key={machine} machine={machine} /> : <SessionCommandPage key={workspaceId} {...props} workspaceId={workspaceId} machine={machine} />}
    </div>
  )
}

export default SpeechCommandPage
