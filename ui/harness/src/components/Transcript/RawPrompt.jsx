import { useState } from 'react'
import { Button, TextArea, writeClipboardText } from 'component-library'
import CopyButton from '../../common/CopyButton'
import { rawPrompt } from '../Session/runAfter'
import { RunLinks } from './RunLinks'

const RawPrompt = ({ runAfter, onSave }) => {
  const [draft, setDraft] = useState(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  if (!runAfter && !draft) return null

  const original = rawPrompt(runAfter)
  const revision = runAfter?.revision ?? null
  const changed = draft && runAfter && (draft.revision !== revision || draft.original !== original)
  const canSave = runAfter && draft && !pending && !changed && draft.text !== original
    && (draft.text.trim() || runAfter.images?.length)

  const edit = text => {
    setDraft({ text, original, revision })
    setError('')
  }

  const cancel = () => {
    setDraft(null)
    setError('')
  }

  const save = async () => {
    if (!canSave) return
    setPending(true)
    setError('')
    try {
      await onSave(draft.text, draft.revision)
      setDraft(null)
    } catch (err) {
      setError(err.message || 'Could not save the queued prompt. Try again.')
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="tx tx--user raw-prompt column" aria-label="Raw prompt" aria-busy={pending}>
      <div className="raw-prompt__header row">
        <span className="tx__user-tag">{runAfter ? 'Raw prompt' : 'Unsaved draft'}</span>
        <div className="tx__user-actions">
          <CopyButton
            className="tx__user-copy"
            text={draft?.text ?? original}
            writeText={writeClipboardText}
            label={draft ? 'Copy draft' : 'Copy raw prompt'}
          />
          {!draft && <Button type="button" variant="secondary" size="sm" onClick={() => edit(original)}>Edit</Button>}
        </div>
      </div>
      {draft ? (
        <>
          <TextArea
            className="raw-prompt__input"
            aria-label="Edit raw prompt"
            autoFocus
            rows={6}
            value={draft.text}
            readOnly={pending || !runAfter}
            onChange={event => {
              setDraft({ ...draft, text: event.target.value })
              setError('')
            }}
            onSubmit={save}
          />
          {changed && !pending && (
            <div className="raw-prompt__conflict column">
              <p className="hint hint--warn" role="alert">The queued prompt changed. Review the latest raw prompt before replacing it.</p>
              <div className="tx__user-body">{original || 'No prompt text'}</div>
              <Button type="button" size="sm" variant="secondary" onClick={() => edit(draft.text)}>Keep my draft</Button>
            </div>
          )}
          {!runAfter && !pending && <p className="hint hint--warn" role="status">This session is no longer queued. Copy your draft before dismissing it.</p>}
          {error && <p className="hint hint--error" role="alert">{error}</p>}
          <div className="raw-prompt__footer row">
            {runAfter && <span className="hint">Saving prepares the prompt again.</span>}
            <div className="tx__user-actions">
              <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={cancel}>{runAfter ? 'Cancel' : 'Dismiss'}</Button>
              {(runAfter || pending) && <Button type="button" size="sm" variant="primary" disabled={!canSave} onClick={save}>{pending ? 'Saving…' : 'Save'}</Button>}
            </div>
          </div>
        </>
      ) : original ? (
        <div className="tx__user-body"><RunLinks text={original} /></div>
      ) : (
        <p className="hint">No prompt text</p>
      )}
    </section>
  )
}

export default RawPrompt
