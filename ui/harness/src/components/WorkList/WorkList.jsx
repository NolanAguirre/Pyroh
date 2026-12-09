import { useEffect, useRef, useState } from 'react'
import { AudioDictationRecovery, Button, useAudioDictation, useAudioSpeech } from 'component-library'
import MarkdownPreview from '../../common/MarkdownPreview'
import useWorkList from './useWorkList'
import api from './api'
import './WorkList.css'

const DRAFT_KEY = 'harness.work-list.draft'
const normalize = text => text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim()
const readDraft = () => {
  try { return sessionStorage.getItem(DRAFT_KEY) || '' } catch { return '' }
}
const boardUrl = (boardId, itemId) => {
  const query = new URLSearchParams({ view: 'kanban', 'kanban-board': boardId, workspace: 'w_system' })
  if (itemId) query.set('kanban-task', itemId)
  return `/harness/?${query}`
}

const WorkList = ({ workspaceId: selectedWorkspaceId, onNavigate }) => {
  const [context] = useState(() => {
    const url = new URL(window.location.href)
    const workspaceId = selectedWorkspaceId === undefined ? url.searchParams.get('workspace') : selectedWorkspaceId
    const query = new URLSearchParams()
    if (workspaceId) query.set('workspace', workspaceId)
    if (url.pathname.startsWith('/harness')) {
      for (const key of ['session', 'view', 'kanban-board', 'kanban-task']) {
        if (url.searchParams.has(key)) query.set(key, url.searchParams.get(key))
      }
    }
    return { workspaceId, sourceUrl: query.size ? `/harness/?${query}` : null }
  })
  const work = useWorkList(context)
  const [draft, setDraft] = useState(readDraft)
  const draftRef = useRef(draft)
  const [listening, setListening] = useState(true)
  const [feedback, setFeedback] = useState('')
  const [showDone, setShowDone] = useState(false)
  const spokenRequest = useRef(false)
  const spokenResult = useRef(null)
  const speech = useAudioSpeech({ synthesizeSpeech: api.synthesizeSpeech, resetKey: 'work-list' })
  const columns = work.data?.columns || []
  const items = work.data?.items || []
  const activeColumn = columns.find(column => normalize(column.title) === 'in progress')
  const doneColumns = new Set(columns.filter(column => ['done', 'completed', 'complete'].includes(normalize(column.title))).map(column => column.id))
  const activeItems = items.filter(item => item.columnId === activeColumn?.id)
  const visibleColumns = [...columns.filter(column => column.id === activeColumn?.id), ...columns.filter(column => column.id !== activeColumn?.id)]
    .filter(column => showDone || !doneColumns.has(column.id))
  const visibleItems = visibleColumns.flatMap(column => items.filter(item => item.columnId === column.id))

  const updateDraft = text => {
    draftRef.current = text
    setDraft(text)
    try {
      if (text) sessionStorage.setItem(DRAFT_KEY, text)
      else sessionStorage.removeItem(DRAFT_KEY)
    } catch { /* The current input remains usable without draft storage. */ }
  }
  const speak = text => {
    speech.stop()
    void speech.toggle({ sources: [{ sourceId: 'work-list-summary', text }] })
  }
  const readActive = () => {
    dictation.discard()
    if (speech.active) return speech.paused ? speech.resume() : speech.pause()
    const text = activeItems.length
      ? `You are working on ${activeItems.length} ${activeItems.length === 1 ? 'item' : 'items'}. ${activeItems.map((item, index) => `${index + 1}. ${item.title}.`).join(' ')}`
      : 'You have no items in progress.'
    speak(text)
  }
  const navigate = href => {
    dictation.discard()
    speech.stop()
    if (onNavigate) {
      if (onNavigate(href) === false) setFeedback('Save or discard editor changes, then open the item again.')
    } else window.location.assign(href)
  }
  const submitText = async (text, spoken = false) => {
    if (work.locked || !text.trim()) return
    const command = normalize(text).replace(/^(?:hey|please) /, '')
    if (/^(?:read (?:my |the )?(?:active work|work|work list)|what am i (?:currently )?working on)$/.test(command)) {
      updateDraft('')
      if (!work.data || work.listError) {
        setFeedback('Refresh the work list before reading it.')
        return
      }
      readActive()
      return
    }
    if (/^(?:stop|pause) listening$/.test(command)) {
      setListening(false)
      updateDraft('')
      return
    }
    const open = /^(?:open|revisit) (.+)$/.exec(command)
    if (open && work.data && !work.listError) {
      const exact = visibleItems.filter(item => normalize(item.title) === open[1])
      const matches = exact.length ? exact : visibleItems.filter(item => normalize(item.title).includes(open[1]))
      if (matches.length === 1) {
        updateDraft('')
        navigate(boardUrl(work.data.board.id, matches[0].id))
        return
      }
      if (matches.length > 1) {
        const message = `More than one item matches. Say the full title: ${matches.map(item => item.title).join('. ')}.`
        setFeedback(message)
        if (spoken) speak(message)
        updateDraft('')
        return
      }
    }
    setFeedback('')
    spokenRequest.current = spoken
    if (await work.submit(text)) updateDraft('')
  }
  const dictation = useAudioDictation({
    scopeKey: DRAFT_KEY,
    contextKey: 'work-list',
    enabled: !work.locked && !speech.active,
    silenceMs: listening ? 4000 : 0,
    transcribeAudio: api.transcribeAudio,
    rewriteTranscript: api.rewriteTranscript,
    onFinal: (text, delivery, metadata) => {
      const combined = [draftRef.current.trim(), text].filter(Boolean).join(' ')
      updateDraft(combined)
      if (delivery || metadata?.autoSubmit) void submitText(combined, true)
    },
  })

  useEffect(() => {
    if (!listening || work.locked || speech.active || dictation.recording || dictation.pending || dictation.recoverable
      || dictation.error || work.error || !dictation.supported) return
    const timer = setTimeout(() => dictation.toggle(), 400)
    return () => clearTimeout(timer)
  }, [listening, work.locked, work.error, speech.active, dictation.recording, dictation.pending, dictation.recoverable, dictation.error, dictation.supported])

  useEffect(() => {
    const job = work.job
    if (!job || job.status === 'running' || spokenResult.current === job.id) return
    spokenResult.current = job.id
    if (spokenRequest.current && (job.result || job.error)) speak(job.result || job.error)
  }, [work.job])

  const send = event => {
    event?.preventDefault()
    if (work.locked) return
    if (dictation.finishForSubmit('send')) return
    void submitText(draftRef.current)
  }
  const followLink = event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const link = event.target.closest('a[href]')
    if (!link || link.target === '_blank') return
    const url = new URL(link.href, window.location.href)
    if (url.origin !== window.location.origin || url.pathname !== '/harness/') return
    event.preventDefault()
    navigate(`${url.pathname}${url.search}`)
  }

  return (
    <section className="work-list column card-section" aria-labelledby="work-list-title" onClick={followLink}>
      <header className="work-list__header column">
        <h1 id="work-list-title">My work</h1>
        <p>One high-level list across workspaces. Say “I’m working on…”, “I want to do…”, or “check up on…”.</p>
        <p>Pause for four seconds to send. Say “read my work”, “open” and an item title, or “stop listening”.</p>
      </header>
      <div className="work-list__actions row">
        <Button type="button" size="sm" variant="secondary" onClick={readActive} disabled={!speech.active && (!work.data || Boolean(work.listError))}>
          {speech.active ? speech.paused ? 'Resume reading' : 'Pause reading' : 'Read active work'}
        </Button>
        {speech.active && <Button type="button" size="sm" variant="secondary" onClick={speech.stop}>Stop reading</Button>}
        <Button type="button" size="sm" variant="ghost" onClick={work.refresh}>Refresh list</Button>
        {work.data?.board && <a href={boardUrl(work.data.board.id)}>Open _system board</a>}
      </div>
      {speech.status && <p role="status">{speech.status}</p>}
      {speech.error && <p className="work-list__error" role="alert">{speech.error}</p>}
      {work.listError && <p className="work-list__error" role="alert">Could not refresh the list: {work.listError}</p>}
      {!work.data && !work.listError && <p role="status">Loading work list…</p>}
      {work.data && !items.length && <p>Your work list is empty. Say what you’re working on to add it.</p>}
      <div className="work-list__items column">
        {visibleColumns.map(column => {
          const cards = items.filter(item => item.columnId === column.id)
          if (!cards.length) return null
          return (
            <section key={column.id} className="work-list__group column" aria-label={column.title}>
              <h2>{column.title}</h2>
              <ul className="work-list__cards column">
                {cards.map(item => <li key={item.id}><a href={boardUrl(work.data.board.id, item.id)}>{item.title}</a></li>)}
              </ul>
            </section>
          )
        })}
      </div>
      {items.some(item => doneColumns.has(item.columnId)) && <Button type="button" variant="ghost" size="sm" onClick={() => setShowDone(value => !value)}>{showDone ? 'Hide finished work' : 'Show finished work'}</Button>}
      <form className="work-list__form column" onSubmit={send}>
        <label htmlFor="work-list-request">Work request</label>
        <textarea id="work-list-request" rows={3} maxLength={20000} value={draft} disabled={work.locked}
          onChange={event => updateDraft(event.target.value)} placeholder="I’m working on…" />
        <div className="work-list__actions row">
          <Button type="button" size="sm" variant={dictation.recording ? 'danger' : 'secondary'}
            onPointerDown={dictation.prepareMicrophone} onClick={dictation.recording ? send : dictation.toggle}
            disabled={work.locked || speech.active || dictation.pending || dictation.recoverable || !dictation.supported} aria-pressed={dictation.recording}>
            {dictation.recording ? 'Stop and send' : 'Dictate request'}
          </Button>
          <Button type="button" size="sm" variant="ghost" aria-pressed={listening} onClick={() => {
            setListening(value => !value)
            if (listening) dictation.discard()
          }}>{listening ? 'Pause listening' : 'Hands-free listening'}</Button>
          <Button type="submit" size="sm" disabled={work.locked || dictation.recoverable || (!draft.trim() && !dictation.recording && !dictation.pending)}>Save request</Button>
          {(dictation.recording || dictation.pending) && <Button type="button" size="sm" variant="ghost" onClick={() => {
            setListening(false)
            dictation.discard()
          }}>Cancel dictation</Button>}
        </div>
        {dictation.status && <p role="status">{dictation.status}</p>}
        {dictation.error && <p className="work-list__error" role="alert">{dictation.error}</p>}
        <AudioDictationRecovery dictation={dictation} />
      </form>
      {work.locked && <p role="status">{work.sending ? 'Sending request…' : work.job?.status === 'running' ? 'Updating your work list…' : 'Checking request…'}</p>}
      {work.error && <div className="work-list__feedback column" role="alert">
        <p className="work-list__error">{work.error}</p>
        <div className="work-list__actions row">
          {work.rejected ? <Button type="button" size="sm" onClick={work.edit}>Edit request</Button> : <>
            <Button type="button" size="sm" disabled={work.sending} onClick={() => void work.submit(draftRef.current)}>Retry same request</Button>
            {work.submission && <Button type="button" size="sm" onClick={work.check}>Check status</Button>}
          </>}
        </div>
      </div>}
      {work.job?.error && <p className="work-list__error" role="alert">{work.job.error}</p>}
      {work.job?.result && <div className="work-list__result" role="status"><MarkdownPreview text={work.job.result} /></div>}
      {feedback && <p role="status">{feedback}</p>}
    </section>
  )
}

export default WorkList
