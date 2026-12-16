import { Button, DevScope, DropdownTypeahead, DropdownTypeaheadMenu, DropdownTypeaheadTrigger, Popup, SelectDisplay } from 'component-library'
import MergeBranchForm from './MergeBranchForm'
import NewBranchForm from './NewBranchForm'

const GitTopbar = ({
  workspaceId,
  workspace,
  workspaces,
  status,
  branches,
  busy,
  root,
  hasRemote,
  ahead,
  behind,
  onBack,
  embedded,
  onFullPage,
  onSelectWorkspace,
  repo,
}) => {
  const localOptions = branches.local.map((branch, index) => ({ value: `l${index}`, displayValue: branch.name, branch }))
  const remoteOnly = branches.remote.filter((remote) => {
    const short = remote.name.slice(remote.name.indexOf('/') + 1)
    return !branches.local.some((local) => local.name === short)
  })
  const remoteOptions = remoteOnly.map((branch, index) => ({ value: `r${index}`, displayValue: `${branch.name} (remote)`, branch }))
  const detachedOption = status && status.detached ? [{ value: 'detached', displayValue: `(detached ${String(status.oid || '').slice(0, 7)})` }] : []
  const branchOptions = [...detachedOption, ...localOptions, ...remoteOptions]
  const currentOption = status?.detached ? 'detached' : (localOptions.find((option) => option.branch.name === status?.branch)?.value || '')

  const switchBranch = (value) => {
    const option = branchOptions.find((item) => item.value === value)
    if (!option || !option.branch || option.value === currentOption) return
    const target = option.branch.ref.startsWith('refs/remotes/')
      ? option.branch.name.slice(option.branch.name.indexOf('/') + 1)
      : option.branch.name
    repo.checkout(target)
  }

  const workspaceOptions = workspaces.length
    ? workspaces.map((item) => ({ value: item.id, displayValue: item.name }))
    : [{ value: '', displayValue: 'Base directory' }]

  const switchWorkspace = (value) => {
    const next = workspaces.find((item) => item.id.toLowerCase() === value)
    if (next && next.id !== workspaceId) onSelectWorkspace(next.id)
  }

  return (
    <DevScope id="9f1uqju" state={{ workspace: workspaceId, branch: status?.branch || null, busy: busy || null }}>
      <header className="editor-topbar git-topbar">
        <Button devId="g3xfcks" variant="secondary" size="sm" onClick={onBack}>
          {embedded ? 'Close' : '← Sessions'}
        </Button>
        {embedded && <Button variant="secondary" size="sm" onClick={onFullPage}>Full page</Button>}
        <div className="editor-topbar__title">
          <strong>{workspace?.name || 'Base directory'}</strong>
          <span className="editor-topbar__root" title={root}>{root}</span>
        </div>
        {status && (
          <div className="git-topbar__branch">
            <DevScope id="8f1tz86" state={{ branch: status.branch || null, count: branchOptions.length }}>
              <div className="git-topbar__branch-select">
                <DropdownTypeahead
                  key={busy === 'checkout' ? 'switching' : 'current'}
                  defaultValue={currentOption}
                  options={branchOptions}
                  change={switchBranch}
                  filter
                >
                  <DropdownTypeaheadTrigger aria-label="Branch" disabled={Boolean(busy)} />
                  <DropdownTypeaheadMenu filterPlaceholder="Find a branch…" emptyMessage="No branches" />
                </DropdownTypeahead>
              </div>
            </DevScope>
            <Popup devId="4d3lhkv" panelClassName="new-session-panel">
              <NewBranchForm
                devId="ervsdf2"
                current={status.branch}
                busy={busy}
                error={repo.error}
                onCreate={(name, startPoint, prBranch) => repo.checkout(name, { create: true, startPoint, prBranch })}
              />
              <Button devId="kf57qnr" variant="secondary" size="sm" title="Create a new branch" disabled={Boolean(busy)}>
                + Branch
              </Button>
            </Popup>
            <Popup key={status.branch} devId="z1tmw7c" panelClassName="new-session-panel">
              <MergeBranchForm
                devId="n7wmx9c"
                current={status.branch}
                branches={branches}
                busy={busy}
                error={repo.error}
                onMerge={repo.merge}
              />
              <Button devId="rs53c4k" variant="secondary" size="sm" title="Merge another branch into the current branch" disabled={Boolean(busy) || !status.branch || status.detached}>
                Merge…
              </Button>
            </Popup>
          </div>
        )}
        {status && (
          <div className="git-topbar__sync">
            <Button devId="5t95o0v" variant="ghost" size="sm" title="Fetch from all remotes" loading={busy === 'fetch'} disabled={Boolean(busy) || !hasRemote} onClick={repo.fetchRemotes}>
              Fetch
            </Button>
            <Button devId="7di69ic" variant="secondary" size="sm" title="Pull (fast-forward only)" loading={busy === 'pull'} disabled={Boolean(busy) || !status.upstream} onClick={repo.pull}>
              Pull{behind ? ` ↓${behind}` : ''}
            </Button>
            <Button devId="f8j2b4w" variant="secondary" size="sm" title="Pull and merge upstream into the current branch" loading={busy === 'pull with merge'} disabled={Boolean(busy) || !status.upstream || !status.branch} onClick={repo.pullMerge}>
              Pull with merge
            </Button>
            <Button devId="w6p3n8c" variant="secondary" size="sm" title="Pull with rebase onto upstream" loading={busy === 'rebase'} disabled={Boolean(busy) || !status.upstream || !status.branch} onClick={repo.rebase}>
              Rebase
            </Button>
            <Button
              devId="bzzdqr8"
              variant={ahead || (!status.upstream && status.branch) ? 'primary' : 'secondary'}
              size="sm"
              title={status.upstream ? `Push to ${status.upstream}` : 'Publish branch to remote'}
              loading={busy === 'push'}
              disabled={Boolean(busy) || !hasRemote || !status.branch}
              onClick={repo.push}
            >
              {status.upstream ? `Push${ahead ? ` ↑${ahead}` : ''}` : 'Publish'}
            </Button>
          </div>
        )}
        <DevScope id="pbi9d8j" state={{ workspace: workspaceId, count: workspaces.length }}>
          <SelectDisplay
            className="editor-topbar__workspace"
            aria-label="Workspace"
            selected={(workspaceId || '').toLowerCase()}
            options={workspaceOptions}
            select={switchWorkspace}
            disabled={workspaces.length === 0}
          />
        </DevScope>
      </header>
    </DevScope>
  )
}

export default GitTopbar
