import { useEffect, useState } from 'react'
import { Badge, Button, CardSection } from 'component-library'
import api from '../api'
import PeerWorkspaces from './PeerWorkspaces'
import usePeers from './usePeers'
import '../styles/peer-settings.css'

const CredentialForm = ({ peerId, rotate = false, save }) => {
  const enroll = !peerId
  const label = enroll ? 'Enroll peer' : rotate ? 'Rotate inbound credential' : 'Set outbound credential'
  const submit = event => {
    event.preventDefault()
    const form = event.currentTarget
    const { credential, endpoint, remoteId } = form.elements
    const secret = credential.value.toLowerCase()
    credential.value = ''
    if (enroll) {
      const input = { peerId: remoteId.value.trim().toLowerCase(), endpoint: endpoint.value.trim(), credential: secret }
      save(() => api.enrollPeer(input), 'Peer enrolled. Set the outbound credential on both peers.', form)
    } else if (rotate) {
      save(() => api.rotatePeerCredential(peerId, secret), 'Inbound credential rotated. Update the outbound credential on the other peer.')
    } else {
      save(() => api.setPeerCredential(peerId, secret), 'Outbound credential saved.')
    }
  }

  return (
    <details className="peer-settings__details">
      <summary>{label}</summary>
      <form className="column peer-settings__form" onSubmit={submit} autoComplete="off">
        {enroll && <>
          <label className="field">
            <span className="field__label">Other peer ID</span>
            <input className="text-input" name="remoteId" required placeholder="Peer UUID" spellCheck={false} />
          </label>
          <label className="field">
            <span className="field__label">HTTPS origin</span>
            <input className="text-input" name="endpoint" type="url" required placeholder="https://peer.example.org" spellCheck={false} />
          </label>
        </>}
        <label className="field">
          <span className="field__label">{enroll || rotate ? 'New inbound credential' : 'Outbound credential'}</span>
          <input className="text-input" type="password" name="credential" autoComplete="new-password"
            pattern="[0-9a-fA-F]{64}" required placeholder="64 hexadecimal characters" spellCheck={false} />
          <span className="hint">{enroll || rotate
            ? 'Use the same value for the outbound credential on the other peer.'
            : 'Enter the inbound credential configured on the other peer.'}</span>
        </label>
        <Button type="submit" variant="secondary" size="sm">{label}</Button>
      </form>
    </details>
  )
}

const WorkspaceIdentity = ({ locals, save }) => {
  const [selected, setSelected] = useState('')
  const workspaces = locals.filter(item => !item.builtin)
  const workspace = workspaces.find(item => item.id === selected)
  const register = event => {
    event.preventDefault()
    if (!workspace || workspace.workspaceId) return
    save(() => api.registerPeerWorkspace(workspace.id), 'Local workspace UUID registered.')
  }

  return (
    <details className="peer-settings__details">
      <summary>Local workspace UUID</summary>
      <form className="column peer-settings__form" onSubmit={register}>
        <p className="hint">Register a workspace on each installation, then exchange UUIDs to set up exports. Registration grants no access.</p>
        <label className="field">
          <span className="field__label">Local workspace</span>
          <select className="text-input" required value={selected} onChange={event => setSelected(event.target.value)}>
            <option value="">Select a workspace</option>
            {workspaces.map(item => <option key={item.id} value={item.id}>{item.name} · {item.id}</option>)}
          </select>
        </label>
        {workspace?.workspaceId
          ? <p role="status">Local workspace UUID · <code>{workspace.workspaceId}</code></p>
          : <Button type="submit" size="sm" variant="secondary" disabled={!workspace}>Register workspace UUID</Button>}
      </form>
    </details>
  )
}

const PeerSettings = () => {
  const { config, contacts, setConfig } = usePeers(api)
  const [locals, setLocals] = useState([])
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const localPeerId = config?.peerId
  useEffect(() => {
    if (!localPeerId) return
    let active = true
    api.listWorkspaces({ machines: [] }).then(({ workspaces }) => {
      if (active) setLocals(workspaces.map(({ id, name, builtin, distributedIdentity }) => ({
        id, name, builtin, workspaceId: distributedIdentity?.peerId === localPeerId ? distributedIdentity.workspaceId : null,
      })))
    }).catch(() => {})
    return () => { active = false }
  }, [localPeerId])

  const save = async (request, success, form) => {
    setMessage('')
    setError('')
    setSaving(true)
    try {
      const next = await request()
      setConfig(next)
      if (!next) return
      if (next.registeredWorkspace && next.peerId === localPeerId) {
        const { localWorkspaceId, workspaceId } = next.registeredWorkspace
        setLocals(items => items.map(item => item.id === localWorkspaceId ? { ...item, workspaceId } : item))
      }
      form?.reset()
      setMessage(success)
    } catch (err) {
      const reasons = {
        export_alias_conflict: 'This export alias already identifies another workspace.',
        target_alias_conflict: 'This target alias already points to another destination.',
        id_conflict: 'The peer or workspace ID conflicts with an existing registration.',
        invalid_endpoint: 'Use an HTTPS origin without a path, user name or password.',
        invalid_contract: 'Check the settings. Rotation requires a different credential.',
        workspace_denied: 'Check the local workspace and its permissions.',
        untrusted_peer: 'The peer is unknown or revoked.',
      }
      setError(Object.hasOwn(reasons, err.message) ? reasons[err.message] :
        err.status === 400 ? 'Check the peer and workspace IDs, aliases and required fields.' : 'Unable to save peer settings.')
    } finally {
      setSaving(false)
    }
  }

  if (!config) return null
  return (
    <section className="card peer-settings" aria-label="Peers">
      <CardSection>
        <fieldset className="column peer-settings__fields" disabled={saving}>
          <strong>Peers</strong>
          <p className="hint">Local peer ID · <code>{config.peerId}</code></p>
          <WorkspaceIdentity locals={locals} save={save} />
          <CredentialForm save={save} />
          {config.peers.map(({ peerId, endpoint, enabled }) => {
            const contact = contacts?.find(item => item.peerId === peerId)
            const lastContact = !contact ? 'Unavailable' : contact.lastContactAt == null ? 'No contact yet'
              : new Date(contact.lastContactAt).toLocaleString()
            const revoke = () => {
              if (window.confirm('Revoke this peer and disable its workspace exports and targets?')) {
                save(() => api.revokePeer(peerId), 'Peer revoked.')
              }
            }
            return (
              <section className="column peer-settings__peer" key={peerId}>
                <div className="row peer-settings__row">
                  <strong>{endpoint}</strong>
                  <Badge size="small" variant={enabled ? 'info' : 'neutral'}>{enabled ? 'Enrolled' : 'Revoked'}</Badge>
                </div>
                <code>{peerId}</code>
                <p className="hint">Last contact · {lastContact}</p>
                {enabled && <>
                  <CredentialForm peerId={peerId} save={save} />
                  <CredentialForm peerId={peerId} rotate save={save} />
                  <PeerWorkspaces peerId={peerId} locals={locals} config={config} save={save} />
                  <Button type="button" variant="danger" size="sm" onClick={revoke}>Revoke peer</Button>
                </>}
              </section>
            )
          })}
        </fieldset>
        {saving && <p className="hint" role="status">Saving peer settings…</p>}
        {message && <p className="hint" role="status">{message}</p>}
        {error && <p className="hint hint--error" role="alert">{error}</p>}
      </CardSection>
    </section>
  )
}

export default PeerSettings
