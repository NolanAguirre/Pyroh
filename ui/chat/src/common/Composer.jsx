import { useEffect, useRef, useState } from 'react'
import AttachmentList from './AttachmentList.jsx'
import { ATTACHMENT_ACCEPT, attachmentType } from '../../../../services/chat/lib/attachmentTypes.js'
import { AudioDictationRecovery, Button, DevScope, TextArea } from 'component-library'
import { embedded } from './embeddedChat.js'
import { API_KEY_PROVIDERS } from './chatDefaults.js'

const PlayIcon = () => {
  return <svg className="composer__action-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4 2.5v11l10-5.5z" /></svg>
}

const PauseIcon = () => {
  return <svg className="composer__action-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M3.5 2.5h3v11h-3zM9.5 2.5h3v11h-3z" /></svg>
}

const StopIcon = () => {
  return <svg className="composer__action-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M3.5 3.5h9v9h-9z" /></svg>
}

const Composer = ({
  devId,
  draft,
  onDraft,
  onSend,
  dictation,
  speech,
  disabled,
  dictationDisabled = disabled,
  speechCommand,
  sending,
  modelConnected,
  modelName,
  filesEnabled,
  attachments = [],
  attachmentsBlocked = false,
  attachmentKinds,
  attachmentError = '',
  provider = 'openai',
  onAttach,
  onRemoveAttachment,
  accountId,
  attachmentScope,
}) => {
  const picker = useRef(null)
  const [dragging, setDragging] = useState(false)
  const uploadDisabled = disabled || sending || attachmentKinds?.length === 0
  const placeholder = modelConnected
    ? filesEnabled ? 'Ask anything or reference workspace files…' : 'Ask anything…'
    : embedded ? 'Choose an available model to chat…' : 'Connect a model to chat, or dictate a new Harness session…'
  const connectionHint = embedded ? 'Choose an available model to send messages'
    : API_KEY_PROVIDERS[provider] ? `Check ${API_KEY_PROVIDERS[provider].name} in Settings and refresh models`
    : provider === 'claude' ? 'Reconnect Claude Code in Settings to send messages'
    : accountId ? 'Choose an available model or check connections in Settings' : 'Sign in to send messages'
  const attachmentAccept = Array.isArray(attachmentKinds)
    ? ATTACHMENT_ACCEPT.split(',').filter(extension => attachmentKinds.includes(attachmentType(extension)?.kind)).join(',')
    : ATTACHMENT_ACCEPT
  const send = event => {
    event?.preventDefault()
    if (speechCommand?.active || !attachmentsBlocked) onSend(event)
  }
  const drop = event => {
    event.preventDefault()
    setDragging(false)
    if (!uploadDisabled && event.dataTransfer.files.length) onAttach?.(event.dataTransfer.files)
  }

  useEffect(() => {
    if (dictationDisabled || sending) dictation.discard()
  }, [dictationDisabled, sending, dictation.discard])

  const startDictationLabel = 'Start dictation'
  const speechLabel = speech.active ? speech.paused ? 'Resume reading' : 'Pause reading' : speech.canResume ? 'Resume reading' : 'Read last message'

  return (
    <DevScope id={devId} state={{ disabled, sending, modelConnected }}>
      <form
        className={`composer column card-section${dragging ? ' composer--dragging' : ''}${speechCommand?.active ? ' composer--speech-command' : ''}`}
        onSubmit={send}
        onDragOver={event => {
          if (!Array.from(event.dataTransfer.types).includes('Files')) return
          event.preventDefault()
          event.dataTransfer.dropEffect = uploadDisabled ? 'none' : 'copy'
          setDragging(!uploadDisabled)
        }}
        onDragLeave={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false)
        }}
        onDrop={drop}
      >
        <div className="row composer__top">
          <label htmlFor="chat-message" className="composer__label">Message</label>
          <span className="composer__shortcut">Enter to send · Shift+Enter for newline</span>
        </div>
        <DevScope id="cr6tudl">
          <TextArea id="chat-message" className="composer__input" value={draft} highlights={speechCommand?.highlights} onChange={event => onDraft(event.target.value)} onSubmit={send} placeholder={placeholder} rows={3} maxLength={100000} disabled={disabled || sending || speechCommand?.locked} />
        </DevScope>
        {speechCommand?.active && <div className="composer__command column">
          <p className="composer__command-status" role="status">{speechCommand.busy ? 'Starting Harness session…' : speechCommand.feedback || speechCommand.summary}</p>
          <p className="composer__command-hint">Say: new session in workspace name, then your prompt. Add “with mode Plan” before the prompt to choose a mode. Use a colon before a prompt that begins with “mode”.</p>
          <div className="row">
            {speechCommand.sessionUrl && <a href={speechCommand.sessionUrl}>Open Harness to review</a>}
            <Button type="button" variant="ghost" size="sm" disabled={speechCommand.busy} onClick={speechCommand.dismiss}>{speechCommand.locked ? 'Dismiss command recovery' : 'Use as ordinary chat'}</Button>
          </div>
        </div>}
        <AttachmentList key={attachmentScope} attachments={attachments} accountId={accountId} onRemove={onRemoveAttachment} disabled={sending} />
        {attachmentsBlocked && attachments.every(file => file.status === 'ready') && <p className="attachments__error" role="alert">{attachmentError || 'Attachments exceed this chat’s 20 MiB limit. Remove attachments or start a new chat.'}</p>}
        <input ref={picker} className="composer__file-picker" type="file" multiple accept={attachmentAccept} disabled={uploadDisabled} aria-label="Choose attachments" onChange={event => {
          const files = Array.from(event.target.files || [])
          event.target.value = ''
          if (files.length) onAttach?.(files)
        }} />
        <div className="row composer__footer">
          <div className="row composer__details">
            <span className={`composer__status-dot${modelConnected ? ' composer__status-dot--ready' : ''}`} aria-hidden="true" />
            <span>{modelConnected ? `Connected${modelName ? ` · ${modelName}` : ''}${filesEnabled ? ' · Files on' : ''}` : connectionHint}</span>
            {modelConnected && provider === 'openai' && <>
              <span className="composer__sep" aria-hidden="true">·</span>
              <DevScope id="g0kk4su"><a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">Manage usage</a></DevScope>
            </>}
          </div>
          <div className="row composer__actions">
            <Button type="button" variant="secondary" size="sm" disabled={uploadDisabled} onClick={() => picker.current?.click()}>Attach files</Button>
            {speech.active ? (
              <span className="composer__icon-btn">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={speech.paused ? speech.resume : speech.pause}
                  disabled={speech.disabled}
                  aria-label={speechLabel}
                  title={speechLabel}
                  aria-describedby="chat-speech-status chat-speech-error"
                >
                  {speech.paused ? <PlayIcon /> : <PauseIcon />}
                </Button>
              </span>
            ) : (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={speech.toggle}
                disabled={speech.disabled}
                aria-label={speechLabel}
                title={speechLabel}
                aria-describedby="chat-speech-status chat-speech-error"
              >
                {speech.canResume ? 'Resume reading' : 'Read'}
              </Button>
            )}
            {(speech.active || speech.canResume) && <Button type="button" variant="ghost" size="sm" onClick={speech.restart}>Restart from beginning</Button>}
            {speech.active && (
              <span className="composer__icon-btn">
                <Button type="button" variant="danger" size="sm" onClick={speech.stop} aria-label="Stop reading and save position" title="Stop reading and save position">
                  <StopIcon />
                </Button>
              </span>
            )}
            <span className="composer__icon-btn">
              <Button
                type="button"
                variant={dictation.recording ? 'danger' : 'secondary'}
                size="sm"
                onClick={dictation.toggle}
                onPointerDown={dictation.prepareMicrophone}
                disabled={dictationDisabled || sending || dictation.pending || dictation.recoverable || !dictation.supported}
                aria-label={dictation.pending ? dictation.status : dictation.recording ? 'Stop and transcribe' : startDictationLabel}
                aria-pressed={dictation.recording}
                aria-busy={dictation.pending}
                aria-describedby="chat-dictation-status"
                title={dictation.error || dictation.status || startDictationLabel}
              >
                <svg className={`composer__mic${dictation.recording ? ' composer__mic--recording' : ''}`} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M6 2.5h4v6.5h-4zM3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2M5.5 14h5" />
                </svg>
              </Button>
            </span>
            {(dictation.recording || dictation.pending) && <Button type="button" variant="ghost" size="sm" onClick={dictation.discard}>Cancel dictation</Button>}
            <Button devId="6rexqjb" type="submit" variant="primary" size="sm" disabled={disabled || sending || (attachmentsBlocked && !speechCommand?.active) || (speechCommand?.locked && !speechCommand.canRetry) || (!draft.trim() && !attachments.length && !dictation.recording && !dictation.pending)} loading={sending || speechCommand?.busy}>{speechCommand?.active ? speechCommand.canRetry ? 'Retry first prompt' : 'Start session' : 'Send message'}</Button>
          </div>
        </div>
        <p id="chat-dictation-status" className="composer__dictation-status" role="status">{dictation.status}</p>
        <p id="chat-speech-status" className="composer__speech-status" role="status">{speech.status}</p>
        <p id="chat-speech-error" className="composer__speech-error" role="alert">{speech.error}</p>
        {dictation.error && <p className="composer__dictation-error" role="alert">{dictation.error}</p>}
        {dictation.capture}
        <AudioDictationRecovery dictation={dictation} />
      </form>
    </DevScope>
  )
}

export default Composer
