import { useEffect, useId, useRef } from 'react'
import { Button } from 'component-library'
import MarkdownPreview from '../../common/MarkdownPreview'
import { captureSpeechSource } from '../Transcript/speechSources'
import useBriefingPlayback from './useBriefingPlayback'
import SaveBriefNote from './SaveBriefNote'
import { useWorkspaceApi } from '../../common/workspaceApi'
import { useConversationActive } from '../../common/conversationContext'
import { selectionFromUrl, urlWithSelection } from '../../appUrl'
import './Briefing.css'

const SpeakIcon = () => {
  return (
    <svg className="briefing__speak-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7" />
      <path d="M18.5 5.5a9 9 0 0 1 0 13" />
    </svg>
  )
}

const Timestamp = ({ value }) => {
  const date = value ? new Date(value) : null
  if (!date || Number.isNaN(date.getTime())) return <span>Unknown</span>
  return <time dateTime={date.toISOString()}>{date.toLocaleString()}</time>
}

const Coverage = ({ title, coverage }) => {
  const api = useWorkspaceApi()
  const pending = coverage?.pending || []
  const sessionUrl = session => urlWithSelection(new URL(window.location.href),
    api.tag(session.workspaceId), api.tag(session.sessionId), null, null, null).href
  return (
    <section className="briefing__coverage card-section">
      <h3 className="briefing__subtitle">{title}</h3>
      <p className="briefing__summary">{pending.length ? `${pending.length} session ${pending.length === 1 ? 'summary' : 'summaries'} pending.` : 'No session summaries pending.'}</p>
      {pending.length > 0 && (
        <ul className="briefing__sessions">
          {pending.map(session => (
            <li key={session.sessionId}>
              <a href={sessionUrl(session)}>{session.title || session.sessionId}</a>
              {session.workspaceName && <span className="briefing__workspace"> — {session.workspaceName}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

const Acknowledgements = ({ ids, label, disabled, onAcknowledge }) => {
  return (
    <div className="briefing__acknowledgements row">
      <label className="briefing__checkbox row">
        <input type="checkbox" checked={false} disabled={disabled} aria-label={`Mark ${label} seen`} onChange={() => onAcknowledge(ids, 'seen')} />
        <span>Mark seen</span>
      </label>
      <Button type="button" variant="secondary" size="sm" disabled={disabled} aria-label={`Mark ${label} listened`} onClick={() => onAcknowledge(ids, 'listened')}>
        Mark listened
      </Button>
    </div>
  )
}

const Briefing = ({ briefing, onOpenSession }) => {
  const titleId = useId()
  const container = useRef(null)
  const { state, isOpen, requesting, pruning, pruneError, error, saves, completedIds, acknowledge, complete, retrySave, refresh, prune, close } = briefing
  const report = state?.report
  const agentsOff = state?.briefingAgentsEnabled === false
  const pending = !agentsOff && state?.pending
  const pruneJob = state?.prune
  const prunePending = !agentsOff && pruneJob?.status === 'pending'
  const topics = state?.topics || []
  const briefs = topics.flatMap(topic => topic.briefs)
  const savingIds = new Set(saves.flatMap(save => save.briefIds))
  const blockedIds = new Set([...savingIds, ...completedIds])
  const conversation = useConversationActive()
  const speech = useBriefingPlayback({
    briefs,
    blockedIds,
    complete,
    isOpen: isOpen && !conversation,
    getSource: (id, text) => captureSpeechSource(container.current, id, text),
  })
  const mark = (ids, kind) => {
    speech.stopFor(ids)
    acknowledge(ids, kind)
  }

  useEffect(() => {
    const trigger = document.activeElement
    const panel = container.current?.closest('.briefing__popup')
    panel?.setAttribute('data-speech-scroll', '')
    container.current?.focus()
    return () => {
      panel?.removeAttribute('data-speech-scroll')
      if (trigger?.isConnected) trigger.focus()
    }
  }, [])

  const trapFocus = event => {
    if (event.key !== 'Tab') return
    const elements = [...container.current.querySelectorAll('a[href], button:not(:disabled), input:not(:disabled), [tabindex="0"]')]
    const first = elements[0]
    const last = elements[elements.length - 1]
    if (event.shiftKey && (document.activeElement === first || document.activeElement === container.current)) {
      event.preventDefault()
      last?.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first?.focus()
    }
  }

  const followSession = event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const link = event.target.closest('a[href]')
    if (!link || link.target === '_blank' || link.hasAttribute('download')) return
    const target = new URL(link.href, window.location.href)
    if (target.origin !== window.location.origin || target.pathname !== window.location.pathname) return
    const { workspaceId, sessionId } = selectionFromUrl(target)
    if (!workspaceId || !sessionId) return
    event.preventDefault()
    onOpenSession(workspaceId, sessionId)
  }

  return (
    <section className="briefing column" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={container} onKeyDown={trapFocus} onClick={followSession}>
      <header className="briefing__header row">
        <div>
          <h2 id={titleId} className="briefing__title">Briefing</h2>
          <p className="briefing__summary">Requested task updates{state?.topics && ` · ${briefs.length} unread ${briefs.length === 1 ? 'brief' : 'briefs'}`}</p>
        </div>
        <div className="briefing__actions row">
          <Button
            variant="secondary"
            size="sm"
            onClick={speech.active ? speech.paused ? speech.resume : speech.pause : speech.start}
            disabled={conversation || (!speech.active && !briefs.some(brief => !blockedIds.has(brief.id)))}
            aria-label={speech.active ? speech.paused ? 'Resume reading the briefing' : 'Pause reading the briefing' : 'Read unread briefs aloud'}
            title={speech.active ? speech.paused ? 'Resume reading the briefing' : 'Pause reading the briefing' : 'Read unread briefs aloud'}
          >
            {speech.active ? speech.paused ? 'Resume reading' : 'Pause reading' : <SpeakIcon />}
          </Button>
          {speech.active && (
            <Button type="button" variant="danger" size="sm" onClick={speech.stop} aria-label="Stop reading the briefing">
              Stop reading
            </Button>
          )}
          <Button type="button" variant="secondary" size="sm" onClick={prune} disabled={agentsOff || requesting || pruning || prunePending || !state || (pruneJob?.status === 'failed' ? !pruneJob.retryable : !briefs.length || (briefs.length === 1 && briefs[0].id === pruneJob?.id))}>
            {pruning ? 'Requesting digest…' : prunePending ? 'Summarizing…' : pruneJob?.status === 'failed' ? 'Retry digest' : 'Prune and summarize'}
          </Button>
          <Button variant="secondary" size="sm" onClick={refresh} disabled={requesting || pruning}>Refresh briefing</Button>
          <Button variant="secondary" size="sm" onClick={close} aria-label="Close briefing">Close</Button>
        </div>
      </header>
      <div className="briefing__status" role="status" aria-live="polite">
        <p>Choose “Notify me when this task finishes” in a session to add its outcome here.</p>
        {state?.remoteError && <p className="hint hint--error">{state.remoteError}</p>}
        {briefs.some(brief => brief.id.includes('@')) && <p>Prune and summarize applies to this server’s briefs. Remote task updates stay separate.</p>}
        {agentsOff && <p>Background memory and digest agents are off. Requested completion updates still appear here.</p>}
        {requesting || (!state && !error) ? <p>Loading briefing…</p> : pending && <p>Generating briefing… Existing unread briefs remain below.</p>}
        {pending && <p>Requested: <Timestamp value={pending.createdAt} /> · Snapshot: <Timestamp value={pending.snapshotAt} /></p>}
        {pruning && <p>Requesting prune and summary…</p>}
        {prunePending && <p>{pruneJob.progress}… {pruneJob.count} captured {pruneJob.count === 1 ? 'brief' : 'briefs'}. New arrivals stay separate. Requested: <Timestamp value={pruneJob.requestedAt} /></p>}
        {!pruning && pruneJob?.status === 'completed' && <p>Prune and summary completed.{pruneJob.completedAt && <> <Timestamp value={pruneJob.completedAt} /></>}</p>}
        {!agentsOff && state?.stale && <p>The briefing is out of date.{!pending && ' Refresh briefing to request an update.'}</p>}
        {speech.status && <p>{speech.status}</p>}
        {saves.some(save => save.pending) && <p>Saving briefing progress…</p>}
      </div>
      {speech.warning && <p className="hint" role="status">{speech.warning}</p>}
      {speech.error && <p className="briefing__error hint hint--error" role="alert">Read aloud error: {speech.error}</p>}
      {error && <p className="briefing__error hint hint--error" role="alert">{error}</p>}
      {pruneError && <p className="briefing__error hint hint--error" role="alert">Prune and summarize request failed: {pruneError} Use Prune and summarize to retry.</p>}
      {!pruning && pruneJob?.status === 'failed' && <p className="briefing__error hint hint--error" role="alert">Digest failed: {pruneJob.error || 'The job could not finish.'} Originals were kept. {pruneJob.retryable ? 'Retry digest uses the same captured briefs.' : 'The saved conversation needs recovery before this job can continue.'}</p>}
      {state?.lastError && <p className="briefing__error hint hint--error" role="alert">Last generation failed: {state.lastError}</p>}
      {saves.filter(save => !save.pending).map(save => (
        <div className="briefing__save-error row" key={`${save.kind}:${save.briefIds.join(',')}`}>
          <p className="briefing__error hint hint--error" role="alert">Progress not saved for {save.briefIds.length} {save.briefIds.length === 1 ? 'brief' : 'briefs'} ({save.kind}): {save.error}</p>
          <Button type="button" variant="secondary" size="sm" onClick={() => retrySave(save)}>Retry saving</Button>
        </div>
      ))}
      {report && <p className="briefing__times">Generated: <Timestamp value={report.generatedAt} /> · Snapshot: <Timestamp value={report.snapshotAt} /></p>}
      {topics.map(topic => {
        const ids = topic.briefs.map(brief => brief.id)
        return (
          <section className="briefing__topic card-section column" key={topic.id} aria-label={topic.name}>
            <header className="briefing__topic-header row">
              <div>
                <h3 className="briefing__subtitle">{topic.name}</h3>
                <p className="briefing__summary">{topic.workspaceName && `${topic.workspaceName} · `}{ids.length} unread {ids.length === 1 ? 'brief' : 'briefs'}</p>
              </div>
              <Acknowledgements ids={ids} label={`all displayed briefs in ${topic.name}`} disabled={ids.some(id => savingIds.has(id))} onAcknowledge={mark} />
            </header>
            <div className="briefing__briefs">
              {topic.briefs.map(brief => (
                <article className={`briefing__brief column${speech.activeId === brief.id ? ' briefing__brief--active' : ''}`} key={brief.id} aria-current={speech.activeId === brief.id ? 'true' : undefined}>
                  <div className="briefing__brief-header row">
                    <div className="briefing__source">
                      {brief.url ? <a href={brief.url}>{brief.title || brief.sessionId || 'Open source session'}</a> : (
                        <Button type="button" variant="secondary" size="sm" onClick={() => onOpenSession(brief.workspaceId || topic.workspaceId, brief.sessionId)}>{brief.title || 'Open source session'}</Button>
                      )}
                      {(brief.workspaceName || topic.workspaceName) && <span className="briefing__workspace"> — {brief.workspaceName || topic.workspaceName}</span>}
                    </div>
                    {speech.activeId === brief.id && <span className="briefing__playing">{speech.paused ? 'Paused here' : 'Current brief'}</span>}
                  </div>
                  <div data-speech-source-id={brief.id}><MarkdownPreview text={brief.brief} /></div>
                  {brief.deliveryError && <p className="hint hint--error" role="alert">{brief.deliveryError}</p>}
                  <SaveBriefNote brief={brief} />
                  <Acknowledgements ids={[brief.id]} label={`brief from ${brief.title || brief.sessionId}`} disabled={savingIds.has(brief.id)} onAcknowledge={mark} />
                </article>
              ))}
            </div>
          </section>
        )
      })}
      {state?.topics && !briefs.length && <p className="briefing__empty card-section">No unread briefs. {saves.some(save => save.pending) ? 'Saving your progress…' : saves.length ? 'Some progress could not be saved. Retry saving above.' : pruning || prunePending ? 'Prune and summarize is still in progress.' : 'Your saved progress is up to date.'}{!agentsOff && !pending && !requesting && !pruning && !prunePending && ' Refresh briefing to look for updates.'}</p>}
      {state && !state.topics && (report?.text ? (
        <article className="briefing__report card-section"><MarkdownPreview text={report.text} /></article>
      ) : !requesting && !pending && !pruning && !prunePending && <p className="briefing__empty">No briefing yet.{!agentsOff && ' Use Refresh briefing to request one.'}</p>)}
      {report && <Coverage title="Pending summaries at report snapshot" coverage={report.coverage} />}
      {state && <Coverage title="Current pending summaries" coverage={state.coverage} />}
    </section>
  )
}

export default Briefing
