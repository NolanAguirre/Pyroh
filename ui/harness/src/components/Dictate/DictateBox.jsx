import { useEffect, useMemo, useRef, useState } from 'react'
import { AudioDictationRecovery, Button, DevScope, TextArea, createSpeechSource, readDictationDraft, useAudioSpeech, writeDictationDraft } from 'component-library'
import useAudioDictation from '../../common/useAudioDictation'
import MarkdownPreview from '../../common/MarkdownPreview'
import { ICONS, Icon } from '../Sidebar/icons'
import useDictateNotes from './useDictateNotes'
import createDictateApi from './api'
import './DictateBox.css'

const MAX_NOTE_LENGTH = 20000

const formatTime = value => {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

const DictateBox = ({ machine }) => {
  const api = useMemo(() => createDictateApi(machine), [machine])
  const draftKey = `harness.dictate.draft${machine ? `@${machine}` : ''}`
  const notes = useDictateNotes(api)
  const [draft, setDraft] = useState(() => readDictationDraft(draftKey))
  const draftRef = useRef(draft)
  const [feedback, setFeedback] = useState('')
  const summary = notes.summary
  const summarySection = useRef(null)
  // A replaced or removed summary stops any reading of the old text.
  const speech = useAudioSpeech({ synthesizeSpeech: api.synthesizeSpeech, resetKey: summary?.createdAt || '' })

  useEffect(() => {
    const section = summarySection.current
    const popup = section.closest('.session-recording__popup')
    const boundary = popup || section
    if (boundary.hasAttribute('data-speech-scroll')) return
    boundary.dataset.speechScroll = popup ? '' : 'document'
    return () => {
      delete boundary.dataset.speechScroll
    }
  }, [])

  const updateDraft = text => {
    writeDictationDraft(draftKey, text)
    draftRef.current = text
    setDraft(text)
    if (text) setFeedback('')
  }
  const save = async text => {
    const value = text.trim()
    if (!value || value.length > MAX_NOTE_LENGTH) return
    if (!await notes.addNote(value)) return
    // Keep anything typed while the note was being saved.
    if (draftRef.current.trim() === value) updateDraft('')
    setFeedback('Note saved.')
  }
  const appendDictation = text => {
    const combined = [draftRef.current.trim(), text.trim()].filter(Boolean).join(' ')
    if (combined !== draftRef.current) updateDraft(combined)
    return combined
  }
  const dictation = useAudioDictation({
    scopeKey: draftKey,
    contextKey: 'dictate',
    transcribeAudio: api.transcribeAudio,
    onProgress: appendDictation,
    onFinal: (text, delivery) => {
      const combined = appendDictation(text)
      if (delivery) void save(combined)
    },
  })
  const recording = dictation.recording
  const transcribing = dictation.pending || dictation.recoverable
  const tooLong = draft.length > MAX_NOTE_LENGTH
  const list = [...notes.notes].reverse()

  const startDictation = () => {
    speech.stop()
    setFeedback('')
    dictation.toggle()
  }
  const submit = event => {
    event?.preventDefault()
    // While recording, saving first finishes the transcript, then stores the note.
    if (dictation.finishForSubmit('send')) return
    void save(draftRef.current)
  }
  const readAloud = () => {
    if (speech.active) {
      if (speech.paused) speech.resume()
      else speech.pause()
      return
    }
    if (!summary) return
    const preview = summarySection.current.querySelector('.dictate__summary')
    const source = createSpeechSource(preview, 'dictate-summary', summary.text)
    void speech.toggle({ sources: [source] })
  }
  const clearNotes = () => {
    if (!window.confirm(`Clear all ${list.length} notes and the summary?`)) return
    void notes.clearNotes()
  }

  return (
    <DevScope id="s8h3hp6" state={{ notes: list.length, recording, summary: Boolean(summary) }}>
      <section className="dictate column" aria-labelledby="dictate-title">
        <header className="dictate__header column">
          <h1 id="dictate-title" className="dictate__title">Dictate</h1>
          <p className="dictate__hint">Say what to check in on, the next step, or what to work on next. Read the summary back later.</p>
        </header>
        <form className="dictate__form column card-section" onSubmit={submit}>
          <label className="dictate__label" htmlFor="dictate-note">Note</label>
          <TextArea id="dictate-note" className="dictate__input" rows={4} value={draft} placeholder="Dictate or type a note"
            onChange={event => updateDraft(event.target.value)} onSubmit={submit} />
          <div className="dictate__actions row">
            <Button type="button" size="sm" variant={recording ? 'danger' : 'primary'} devId="zld6u2m"
              onPointerDown={dictation.prepareMicrophone} onClick={recording ? submit : startDictation}
              disabled={!recording && (transcribing || notes.saving || !dictation.supported)} aria-pressed={recording}>
              <Icon d={ICONS.microphone} />{recording ? 'Stop and save' : 'Dictate'}
            </Button>
            {!recording && <Button type="submit" size="sm" variant="secondary" devId="f5a0277" loading={notes.saving}
              disabled={!draft.trim() || tooLong || transcribing}>Save note</Button>}
            {(recording || dictation.pending) && <Button type="button" size="sm" variant="ghost" onClick={dictation.discard}>Cancel recording</Button>}
          </div>
          {(feedback || dictation.status) && <p className="dictate__status" role="status">{feedback || dictation.status}</p>}
          {dictation.error && <p className="dictate__error" role="alert">{dictation.error}</p>}
          {tooLong && <p className="dictate__error" role="alert">Shorten the note to 20,000 characters before saving.</p>}
          {notes.error && <p className="dictate__error" role="alert">{notes.error}</p>}
          {dictation.capture}
          <AudioDictationRecovery dictation={dictation} />
        </form>
        <section ref={summarySection} className="dictate__section column card-section" aria-labelledby="dictate-summary-title">
          <header className="dictate__section-header row">
            <h2 id="dictate-summary-title" className="dictate__subtitle">Summary</h2>
            <div className="dictate__actions row">
              <Button type="button" size="sm" variant="secondary" devId="t2qi7yf" loading={notes.summarizing}
                disabled={!list.length} onClick={() => void notes.summarize()}>{summary ? 'Update summary' : 'Summarize'}</Button>
              <Button type="button" size="sm" variant="secondary" devId="mw299rh" onClick={readAloud}
                disabled={!speech.active && (!summary || recording || dictation.pending)}>
                {speech.active ? speech.paused ? 'Resume' : 'Pause' : 'Read aloud'}
              </Button>
              {speech.active && <Button type="button" size="sm" variant="ghost" onClick={speech.stop}>Stop</Button>}
            </div>
          </header>
          {notes.summarizing && <p className="dictate__status" role="status">Writing the summary…</p>}
          {speech.status && <p className="dictate__status" role="status">{speech.status}</p>}
          {speech.warning && <p className="dictate__hint" role="status">{speech.warning}</p>}
          {speech.error && <p className="dictate__error" role="alert">{speech.error}</p>}
          {summary && <MarkdownPreview className="dictate__summary" text={summary.text} />}
          {summary && <p className="dictate__hint">
            Covers {summary.noteCount} {summary.noteCount === 1 ? 'note' : 'notes'}, written {formatTime(summary.createdAt)}.
            {summary.stale && ' Your notes changed since then. Update the summary to include them.'}
          </p>}
          {!summary && !notes.summarizing && <p className="dictate__hint">
            {list.length ? 'Summarize your notes to read them back.' : 'Save a note first. The summary groups your notes so you can read them back.'}
          </p>}
        </section>
        <section className="dictate__section column card-section" aria-labelledby="dictate-notes-title">
          <header className="dictate__section-header row">
            <h2 id="dictate-notes-title" className="dictate__subtitle">Notes{list.length ? ` (${list.length})` : ''}</h2>
            {list.length > 0 && <Button type="button" size="sm" variant="ghost" devId="hyp7rxg" disabled={notes.changing} onClick={clearNotes}>Clear all</Button>}
          </header>
          {!notes.loaded && !notes.loadError && <p className="dictate__status" role="status">Loading notes…</p>}
          {notes.loadError && <div className="dictate__actions row" role="alert">
            <p className="dictate__error">Could not load your notes: {notes.loadError}</p>
            <Button type="button" size="sm" variant="secondary" onClick={() => void notes.reload()}>Retry</Button>
          </div>}
          {notes.loaded && !list.length && <p className="dictate__hint">No notes yet.</p>}
          {list.length > 0 && <ul className="dictate__notes column">
            {list.map(note => (
              <li key={note.id} className="dictate__note row">
                <div className="dictate__note-body column">
                  <time className="dictate__note-time" dateTime={note.createdAt}>{formatTime(note.createdAt)}</time>
                  <p className="dictate__note-text">{note.text}</p>
                </div>
                <Button type="button" size="sm" variant="ghost" disabled={notes.changing} onClick={() => void notes.removeNote(note.id)}>Remove</Button>
              </li>
            ))}
          </ul>}
        </section>
      </section>
    </DevScope>
  )
}

export default DictateBox
