import { useRef, useState } from 'react'
import { Button } from 'component-library'
import { apiFor } from '../../api'

const SaveBriefNote = ({ brief }) => {
  const api = apiFor(brief.id)
  const file = useRef(null)
  const saving = useRef(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const save = async () => {
    if (saving.current || status === 'saved') return
    saving.current = true
    setStatus('saving')
    setError('')
    try {
      if (!file.current) file.current = (await api.createNoteFile()).file
      const url = new URL(brief.url || window.location.href, window.location.origin)
      await api.saveNote(`${brief.title || 'Task update'}\n\n${brief.brief}\n\nSession: ${url.href}\n`, file.current)
      setStatus('saved')
    } catch (err) {
      setStatus('')
      setError(err.message || 'Could not save the note. Try again.')
    } finally { saving.current = false }
  }
  return (
    <div className="briefing__note row">
      <Button size="sm" variant="secondary" disabled={status === 'saving' || status === 'saved'} onClick={save}>
        {status === 'saved' ? 'Saved to notes' : status === 'saving' ? 'Saving…' : 'Save to notes'}
      </Button>
      {error && <span className="hint hint--error" role="alert">{error}</span>}
    </div>
  )
}

export default SaveBriefNote
