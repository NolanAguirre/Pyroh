import { useEffect, useId, useRef } from 'react'
import { Button, createSpeechSource } from 'component-library'
import MarkdownPreview from '../../common/MarkdownPreview'
import useSpeech from '../../common/useSpeech'
import { selectionFromUrl } from '../../appUrl'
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
  const pending = coverage?.pending || []
  return (
    <section className="briefing__coverage card-section">
      <h3 className="briefing__subtitle">{title}</h3>
      <p className="briefing__summary">{pending.length ? `${pending.length} session ${pending.length === 1 ? 'summary' : 'summaries'} pending.` : 'No session summaries pending.'}</p>
      {pending.length > 0 && (
        <ul className="briefing__sessions">
          {pending.map((session) => (
            <li key={session.sessionId}>
              <a href={session.url}>{session.title || session.sessionId}</a>
              {session.workspaceName && <span className="briefing__workspace"> — {session.workspaceName}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

const Briefing = ({ briefing, onOpenSession }) => {
  const titleId = useId()
  const container = useRef(null)
  const reportText = useRef(null)
  const { state, requesting, error, refresh, close } = briefing
  const report = state?.report
  const pending = state?.pending
  const sourceId = JSON.stringify(['briefing', report?.generatedAt, report?.snapshotAt])
  const speech = useSpeech({ resetKey: sourceId, readingStatus: 'Reading the briefing…' })
  const readReport = () => {
    if (speech.active) return speech.paused ? speech.resume() : speech.pause()
    const source = reportText.current ? createSpeechSource(reportText.current, sourceId) : { sourceId, text: report?.text || '' }
    return speech.toggle({ sources: [source] })
  }

  useEffect(() => {
    const trigger = document.activeElement
    container.current?.focus()
    return () => {
      if (trigger?.isConnected) trigger.focus()
    }
  }, [])

  const trapFocus = (event) => {
    if (event.key !== 'Tab') return
    const elements = [...container.current.querySelectorAll('a[href], button:not(:disabled), [tabindex="0"]')]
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

  const followSession = (event) => {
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
          <p className="briefing__summary">Across Harness workspaces</p>
        </div>
        <div className="briefing__actions row">
          <Button
            variant="secondary"
            size="sm"
            onClick={speech.active ? speech.paused ? speech.resume : speech.pause : readReport}
            disabled={!speech.active && !report?.text}
            aria-label={speech.active ? speech.paused ? 'Resume reading the briefing' : 'Pause reading the briefing' : 'Read briefing aloud'}
            title={speech.active ? speech.paused ? 'Resume reading the briefing' : 'Pause reading the briefing' : 'Read briefing aloud'}
          >
            {speech.active ? speech.paused ? 'Resume reading' : 'Pause reading' : <SpeakIcon />}
          </Button>
          {speech.active && (
            <Button type="button" variant="danger" size="sm" onClick={speech.stop} aria-label="Stop reading the briefing and discard playback">
              Stop reading
            </Button>
          )}
          <Button variant="secondary" size="sm" onClick={refresh} disabled={requesting || Boolean(pending)}>Refresh briefing</Button>
          <Button variant="secondary" size="sm" onClick={close} aria-label="Close briefing">Close</Button>
        </div>
      </header>
      <div className="briefing__status" role="status" aria-live="polite">
        {requesting ? <p>Requesting briefing…</p> : pending ? <p>Generating briefing… {report ? 'Showing the previous report.' : 'Your report will appear here.'}</p> : !state && !error ? <p>Loading briefing…</p> : null}
        {pending && <p>Requested: <Timestamp value={pending.createdAt} /> · Snapshot: <Timestamp value={pending.snapshotAt} /></p>}
        {state?.stale && <p>The report is out of date.{!pending && ' Refresh briefing to request an update.'}</p>}
        {speech.status && <p>{speech.status}</p>}
      </div>
      {speech.error && <p className="briefing__error hint hint--error" role="alert">Read aloud error: {speech.error}</p>}
      {error && <p className="briefing__error hint hint--error" role="alert">{error}</p>}
      {state?.lastError && <p className="briefing__error hint hint--error" role="alert">Last generation failed: {state.lastError}</p>}
      {report ? (
        <article className="briefing__report card-section">
          <h3 className="briefing__subtitle">Report</h3>
          <p className="briefing__times">Generated: <Timestamp value={report.generatedAt} /> · Snapshot: <Timestamp value={report.snapshotAt} /></p>
          {report.text ? <div ref={reportText}><MarkdownPreview text={report.text} /></div> : <p>The report has no text.</p>}
          <Coverage title="Pending summaries at report snapshot" coverage={report.coverage} />
        </article>
      ) : !requesting && !pending && <p className="briefing__empty">No briefing yet. Use Refresh briefing to request one.</p>}
      {state && <Coverage title="Current pending summaries" coverage={state.coverage} />}
    </section>
  )
}

export default Briefing
