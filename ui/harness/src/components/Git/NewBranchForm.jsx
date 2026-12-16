import { useState } from 'react'
import { Button, DevScope } from 'component-library'

const NewBranchForm = ({ devId, popup, current, busy, error, onCreate }) => {
  const [name, setName] = useState('')
  const [startPoint, setStartPoint] = useState('')
  const [prBranch, setPrBranch] = useState(false)
  const [submitted, setSubmitted] = useState(false)

  const submit = async (event) => {
    event.preventDefault()
    const branch = name.trim()
    if (!branch || busy) return
    setSubmitted(true)
    const result = await onCreate(branch, startPoint.trim(), prBranch)
    if (result) popup?.close()
  }

  return (
    <DevScope id={devId} state={{ busy: Boolean(busy) }}>
      <form className="new-session" onSubmit={submit}>
        <div className="new-session__header">
          <h2>New Branch</h2>
          <p className="hint">Creates the branch and switches to it. Uncommitted changes come along.</p>
        </div>
        <DevScope id="6u9kgy3">
          <label className="field">
            <span className="field__label">Branch name</span>
            <input
              className="text-input"
              value={name}
              autoFocus
              placeholder="feature/my-change"
              onChange={(event) => setName(event.target.value)}
            />
          </label>
        </DevScope>
        <DevScope id="jfgv8t6">
          <label className="field">
            <span className="field__label">Start from</span>
            <input
              className="text-input"
              value={startPoint}
              placeholder={current ? `${current} (current)` : 'HEAD'}
              onChange={(event) => setStartPoint(event.target.value)}
            />
          </label>
        </DevScope>
        <label className="row git-branch-form__pr">
          <input type="checkbox" checked={prBranch} onChange={(event) => setPrBranch(event.target.checked)} />
          PR branch
        </label>
        {submitted && error && <p className="hint hint--error git-branch-form__error" role="alert">{error}</p>}
        <div className="new-session__actions">
          {popup && (
            <Button devId="xfas6fn" variant="ghost" size="sm" type="button" onClick={() => popup.close()}>
              Cancel
            </Button>
          )}
          <Button devId="og76ww7" variant="primary" type="submit" loading={busy === 'checkout'} disabled={!name.trim() || Boolean(busy)}>
            Create Branch
          </Button>
        </div>
      </form>
    </DevScope>
  )
}

export default NewBranchForm
