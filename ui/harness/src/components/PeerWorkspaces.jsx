import { useState } from 'react'
import { Button } from 'component-library'
import api from '../api'

const operations = ['spawn', 'status', 'follow_up', 'stop', 'cancel', 'answer', 'deliver_result']
const transferActions = ['replay', 'content_manifest', 'content_chunk', 'content_read', 'content_finalize', 'content_materialize']
const aliasPattern = '[a-z][a-z0-9_\\-]{0,63}'

const Operations = ({ defaults = [] }) => {
  return (
    <fieldset className="peer-settings__fields">
      <legend>Allowed operations</legend>
      <div className="row peer-settings__row">
        {operations.map(operation => (
          <label className="row peer-settings__choice" key={operation}>
            <input type="checkbox" name="operations" value={operation} defaultChecked={defaults.includes(operation)} />
            {operation.replaceAll('_', ' ')}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

const contentExports = (exports, localWorkspaceId, remoteWorkspaceId) => exports.filter(item =>
  item.enabled && item.localWorkspaceId === localWorkspaceId && item.remoteWorkspaceId === remoteWorkspaceId &&
  item.actions.includes('content_manifest'))

const readyForTarget = (exports, localId, remoteId) => {
  const matches = contentExports(exports, localId, remoteId)
  return matches.length === 1 && matches[0].allowPrivateContent &&
    transferActions.every(action => matches[0].actions.includes(action))
}

const PeerWorkspaces = ({ peerId, config, locals, save }) => {
  const exports = config.workspaces.filter(item => item.peerId === peerId)
  const targets = config.targets.filter(item => item.peerId === peerId)
  const [localWorkspaceId, setLocalId] = useState('')
  const [remoteWorkspaceId, setRemoteId] = useState('')
  const [exportAlias, setExportAlias] = useState('')
  const [targetAlias, setTargetAlias] = useState('')
  const localId = exports.find(item => item.localWorkspaceId === localWorkspaceId && item.workspaceId)?.workspaceId ||
    locals.find(item => item.id === localWorkspaceId)?.workspaceId
  const matches = contentExports(exports, localWorkspaceId, remoteWorkspaceId)
  const existing = exports.find(item => item.localWorkspaceId === localWorkspaceId &&
    item.remoteWorkspaceId === remoteWorkspaceId && item.alias === exportAlias)
  const target = targets.find(item => item.localWorkspaceId === localWorkspaceId && item.alias === targetAlias)
  const ready = readyForTarget(exports, localWorkspaceId, remoteWorkspaceId)

  const selectPair = item => {
    setLocalId(item.localWorkspaceId)
    setRemoteId(item.remoteWorkspaceId)
    setExportAlias(item.alias)
    setTargetAlias('')
  }

  const exportWorkspace = event => {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const allowPrivateContent = fields.has('private')
    if (allowPrivateContent && matches.some(item => item.alias !== exportAlias)) {
      window.alert('This pair already has a content export. Use the matching alias or disable conflicting exports first.')
      return
    }
    const actions = allowPrivateContent ? [...transferActions] : ['replay']
    if (allowPrivateContent && existing?.actions.includes('content_status')) actions.push('content_status')
    const mapping = {
      alias: exportAlias, peerId, remoteWorkspaceId, localWorkspaceId,
      operations: fields.getAll('operations'), actions, allowPrivateContent,
    }
    if (existing?.enabled && !window.confirm('Replace permissions for this workspace export?')) return
    save(() => api.exportPeerWorkspace(mapping), 'Workspace exported.')
  }

  const addTarget = event => {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const input = {
      alias: targetAlias, peerId, workspaceId: remoteWorkspaceId, workspaceAlias: fields.get('workspaceAlias'),
      localWorkspaceId, operations: fields.getAll('operations'), enabled: true,
    }
    if (target && !window.confirm('Update the permissions and enable this target?')) return
    save(() => api.setPeerTarget(input), 'Target saved.')
  }

  const disable = alias => {
    if (window.confirm('Disable this export? Targets that rely on it will lose access.')) {
      save(() => api.disablePeerWorkspace(alias), 'Export disabled.')
    }
  }

  return (
    <details className="peer-settings__details">
      <summary>Workspace exports and targets</summary>
      <div className="column peer-settings__form">
        {exports.filter(item => item.enabled).map(item => (
          <div className="column peer-settings__mapping" key={item.alias}>
            <strong>Export · {item.alias}</strong>
            <span>{item.localWorkspaceId} · {item.workspaceId || 'ID unavailable'}</span>
            <span>Peer workspace · {item.remoteWorkspaceId}</span>
            <span className="hint">{item.operations.join(', ') || 'No commands'} · {item.allowPrivateContent ? 'Private content allowed' : 'Private content blocked'}</span>
            <div className="row peer-settings__row">
              <Button type="button" size="sm" variant="secondary" onClick={() => selectPair(item)}>Use workspace pair</Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => disable(item.alias)}>Disable export</Button>
            </div>
          </div>
        ))}
        {targets.map(item => (
          <div className="column peer-settings__mapping" key={item.localWorkspaceId + ':' + item.alias}>
            <strong>Target · {item.alias} · {item.enabled ? 'Enabled' : 'Disabled'}</strong>
            <span>{item.localWorkspaceId} to {item.workspaceAlias} · {item.workspaceId}</span>
            <span className="hint">{item.operations.join(', ') || 'No commands'}</span>
            {item.enabled && !readyForTarget(exports, item.localWorkspaceId, item.workspaceId) &&
              <span className="hint hint--error">Needs one matching private content export.</span>}
          </div>
        ))}
        <p className="hint">Set up one export on each peer for the same workspace pair. Exchange workspace UUIDs and export aliases. Use lowercase aliases starting with a letter, up to 64 letters, digits, underscores or hyphens.</p>
        <form className="column peer-settings__form" onSubmit={exportWorkspace}>
          <label className="field">
            <span className="field__label">Local workspace</span>
            {locals.length ? (
              <select className="text-input" required value={localWorkspaceId} onChange={event => setLocalId(event.target.value)}>
                <option value="">Select a workspace</option>
                {locals.map(item => <option key={item.id} value={item.id}>{item.name} · {item.id}</option>)}
              </select>
            ) : (
              <input className="text-input" required pattern="w_[A-Za-z0-9_]+" placeholder="w_…" value={localWorkspaceId} onChange={event => setLocalId(event.target.value.trim())} />
            )}
            {localWorkspaceId && <span className="hint">{localId
              ? 'Local workspace UUID · ' + localId
              : 'Use Local workspace UUID above to register this workspace before exporting.'}</span>}
          </label>
          <label className="field">
            <span className="field__label">Workspace UUID on the other peer</span>
            <input className="text-input" required spellCheck={false} value={remoteWorkspaceId} onChange={event => setRemoteId(event.target.value.trim().toLowerCase())} />
          </label>
          <label className="field">
            <span className="field__label">Local export alias</span>
            <input className="text-input" required pattern={aliasPattern} value={exportAlias} onChange={event => setExportAlias(event.target.value)} />
          </label>
          <div className="column peer-settings__form" key={JSON.stringify(existing)}>
            <Operations defaults={existing?.operations} />
            <label className="row peer-settings__choice">
              <input type="checkbox" name="private" defaultChecked={existing?.allowPrivateContent || false} />
              Allow private content transfer for this pair
            </label>
            <p className="hint">Exports allow replay. Enable private content on both peers for inputs, questions and results. On the peer running the child, allow spawn, status, stop and answer for those controls.</p>
          </div>
          <Button type="submit" variant="secondary" size="sm">{existing?.enabled ? 'Update export' : 'Export workspace'}</Button>
        </form>
        {!ready && localWorkspaceId && remoteWorkspaceId && <p className="hint">To add a target, save exactly one export for this pair with private content enabled.</p>}
        {ready && (
          <form className="column peer-settings__form" onSubmit={addTarget} key={matches[0].alias}>
            <strong>Add a target for this pair</strong>
            <p className="hint">Use the local target alias when spawning. The other peer must allow the selected operations.</p>
            <label className="field">
              <span className="field__label">Local target alias</span>
              <input className="text-input" required pattern={aliasPattern} value={targetAlias} onChange={event => setTargetAlias(event.target.value)} />
            </label>
            <div className="column peer-settings__form" key={JSON.stringify(target)}>
              <label className="field">
                <span className="field__label">Export alias on the other peer</span>
                <input className="text-input" name="workspaceAlias" required pattern={aliasPattern} defaultValue={target?.workspaceAlias} />
              </label>
              <Operations defaults={target?.operations || ['spawn', 'status', 'stop', 'answer']} />
            </div>
            <Button type="submit" variant="secondary" size="sm">{target ? 'Update target' : 'Add target'}</Button>
          </form>
        )}
      </div>
    </details>
  )
}

export default PeerWorkspaces
