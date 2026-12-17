import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from 'component-library'
import api from '../api'
import Report from '../components/RunAnalytics/Report'
import './RunAnalyticsDialog.css'

const failureMessage = error => {
  if ([401, 403].includes(error.status)) return 'Access to this report was denied.'
  if (error.status === 404) return 'This run or its report provider is unavailable.'
  if (error.status === 409) return 'This report version or provider is incompatible.'
  return 'Could not load analytics. Refresh to try again.'
}

const ReportPage = ({ workspaceId, mode, groupId, active, onOpen, onBack }) => {
  const scroll = useRef(null)
  const previous = useRef(null)
  const nested = Boolean(onBack)
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!loading || !active) return
    const controller = new AbortController()
    const { signal } = controller
    api.getModeReport(workspaceId, mode, groupId, { signal }).then(data => {
      if (signal.aborted) return
      setReport(data.report)
      setLoading(false)
    }).catch(reason => {
      if (signal.aborted) return
      setReport(null)
      setError(failureMessage(reason))
      setLoading(false)
    })
    return () => controller.abort()
  }, [workspaceId, mode, groupId, active, loading])

  // Keep the parent tree mounted so every expanded branch survives a drill-down.
  const open = (event, target) => {
    previous.current = { top: scroll.current.scrollTop, trigger: event.currentTarget }
    setLoading(false)
    onOpen({ mode: target.mode, groupId: target.groupId })
  }

  useLayoutEffect(() => {
    if (!active) return
    const saved = previous.current
    if (saved) {
      scroll.current.scrollTop = saved.top
      const target = saved.trigger.isConnected ? saved.trigger : scroll.current
      target.focus({ preventScroll: true })
      previous.current = null
    } else if (nested) scroll.current.focus()
  }, [active, nested])

  return (
    <section className="run-analytics__page" hidden={!active}>
      <div className="run-analytics__toolbar">
        {onBack && <Button type="button" variant="secondary" size="sm" onClick={onBack}>Back</Button>}
        <span className="run-analytics__identity">{mode} · {groupId}</span>
        <Button type="button" variant="secondary" size="sm" disabled={loading} onClick={() => {
          setError('')
          setLoading(true)
        }}>Refresh</Button>
      </div>
      <div className="run-analytics__scroll" ref={scroll} tabIndex={0} role="region" aria-label={`${mode} report`}>
        {loading && <p role="status">{report ? 'Refreshing analytics…' : 'Loading analytics…'}</p>}
        {error && <p role="alert">{error}</p>}
        {!report && !loading && !error && <p role="status">No report data is available.</p>}
        {report && <Report report={report} workspaceId={workspaceId} onOpen={open} />}
      </div>
    </section>
  )
}

const ReportStack = ({ workspaceId, mode, groupId }) => {
  const [pages, setPages] = useState([{ mode, groupId }])
  const back = () => setPages(items => items.slice(0, -1))
  const open = target => setPages(items => [...items, target])
  return pages.map((page, index) => (
    <ReportPage
      key={index}
      workspaceId={workspaceId}
      mode={page.mode}
      groupId={page.groupId}
      active={index === pages.length - 1}
      onOpen={open}
      onBack={index ? back : null}
    />
  ))
}

const RunAnalyticsDialog = ({ workspaceId, mode, groupId, onClose }) => {
  const dialog = useRef(null)
  const title = useId()
  useLayoutEffect(() => {
    const element = dialog.current
    const trigger = document.activeElement
    element.showModal()
    return () => {
      element.close()
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [])

  return createPortal(
    <dialog
      ref={dialog}
      className="run-analytics"
      aria-labelledby={title}
      onCancel={event => {
        event.preventDefault()
        onClose()
      }}
      onKeyDown={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()}
    >
      <header className="run-analytics__toolbar">
        <h2 id={title}>Run analytics</h2>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>Close</Button>
      </header>
      <ReportStack key={JSON.stringify([workspaceId, mode, groupId])} workspaceId={workspaceId} mode={mode} groupId={groupId} />
    </dialog>,
    document.body,
  )
}

export default RunAnalyticsDialog
