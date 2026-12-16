import { useState } from 'react'
import { Button, DevScope, DropdownTypeahead, DropdownTypeaheadMenu, DropdownTypeaheadTrigger } from 'component-library'

const MergeBranchForm = ({ devId, popup, current, branches, busy, error, onMerge }) => {
  const [branch, setBranch] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const options = [
    ...branches.local.filter(({ name }) => name !== current).map(({ name }) => ({ value: name, displayValue: name })),
    ...branches.remote.map(({ name }) => ({ value: name, displayValue: `${name} (remote)` })),
  ]
  const canMerge = !busy && current && options.some(({ value }) => value === branch)

  const submit = async (event) => {
    event.preventDefault()
    if (!canMerge) return
    setSubmitted(true)
    const result = await onMerge(branch)
    if (result) popup.close()
  }

  return (
    <DevScope id={devId} state={{ current, branch }}>
      <form className="new-session" onSubmit={submit}>
        <div className="new-session__header">
          <h2>Merge Branch</h2>
          <p className="hint git-branch-form__target">Merge {branch ? <strong>{branch}</strong> : 'the selected branch'} into <strong>{current}</strong>.</p>
        </div>
        <div className="field">
          <span className="field__label">Source branch</span>
          <DropdownTypeahead defaultValue={branch} options={options} change={setBranch} filter>
            <DropdownTypeaheadTrigger aria-label="Source branch" placeholder="Choose a branch…" disabled={Boolean(busy)} />
            <DropdownTypeaheadMenu filterPlaceholder="Find a branch…" emptyMessage="No other branches" />
          </DropdownTypeahead>
        </div>
        {submitted && error && <p className="hint hint--error git-branch-form__error" role="alert">{error}</p>}
        <div className="new-session__actions">
          <Button devId="r67ndb8" variant="ghost" size="sm" type="button" onClick={() => popup.close()}>
            Cancel
          </Button>
          <Button devId="u47nt29" variant="primary" type="submit" loading={busy === 'merge'} disabled={!canMerge}>
            Merge
          </Button>
        </div>
      </form>
    </DevScope>
  )
}

export default MergeBranchForm
