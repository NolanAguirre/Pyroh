import { useState } from 'react'
import { Button, Card, CardHeader, CardSection } from 'component-library'

const MemoryForm = ({ memory, onSave, onCancel, onSavingChange }) => {
  const [draft, setDraft] = useState(() => ({
    title: memory?.title || '',
    content: memory?.content || '',
    evidence: memory?.evidence || '',
  }))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)

  const field = (name) => ({
    name,
    value: draft[name],
    disabled: saving,
    onChange: (event) => setDraft((prev) => ({ ...prev, [name]: event.target.value })),
  })

  const save = async (event) => {
    event.preventDefault()
    if (saving || !draft.title.trim() || !draft.content.trim()) return
    setSaving(true)
    setError(null)
    onSavingChange(true)
    try {
      await onSave({ ...draft, title: draft.title.trim(), content: draft.content.trim() })
    } catch (err) {
      setError(err.message || 'Could not save memory. Try again.')
    } finally {
      setSaving(false)
      onSavingChange(false)
    }
  }

  return (
    <form className="memories__form" onSubmit={save} aria-busy={saving}>
      <Card>
        <CardHeader>
          <span className="memories__detail-title">{memory ? 'Edit memory' : 'Add memory'}</span>
        </CardHeader>
        <CardSection>
          <label className="field">
            <span className="field__label">Title (required)</span>
            <input className="form__input memories__title-input" required autoFocus {...field('title')} />
          </label>
        </CardSection>
        <CardSection>
          <label className="field">
            <span className="field__label">Content (required)</span>
            <textarea className="form__textarea memories__textarea" rows={8} required {...field('content')} />
          </label>
        </CardSection>
        <CardSection>
          <label className="field">
            <span className="field__label">Evidence (optional)</span>
            <textarea className="form__textarea memories__textarea" rows={5} {...field('evidence')} />
          </label>
        </CardSection>
        <CardSection>
          {error && <p className="memories__error" role="alert">{error}</p>}
          <div className="memories__actions">
            <Button devId="m8c3v5j" type="submit" variant="primary" size="sm" disabled={saving || !draft.title.trim() || !draft.content.trim()}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
            <Button devId="m4t7y1p" type="button" variant="secondary" size="sm" onClick={onCancel} disabled={saving}>
              Cancel
            </Button>
          </div>
        </CardSection>
      </Card>
    </form>
  )
}

export default MemoryForm
