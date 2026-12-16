import { useEffect, useState } from 'react'
import { Button, DevScope, SelectDisplay } from 'component-library'
import api from '../api'
import WorkDirPicker from './WorkDirPicker'

const NewWorkspaceForm = ({ devId, popup, onCreated }) => {
  const [name, setName] = useState('')
  const [routes, setRoutes] = useState(null)
  const { machines = [], self } = routes || {}
  const [{ machine, cwd }, setTarget] = useState({ machine: null, cwd: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => {
    let revision = 0
    const load = async () => {
      const current = ++revision
      const next = await api.loadMachines()
      if (current !== revision) return
      setRoutes(next)
      const local = next.machines.includes(next.self) ? next.self : null
      setTarget((target) => {
        if (target.machine === local || next.machines.includes(target.machine)) return target
        return { machine: local, cwd: '' }
      })
    }
    load()
    window.addEventListener('pyroh:remotes-changed', load)
    return () => {
      revision += 1
      window.removeEventListener('pyroh:remotes-changed', load)
    }
  }, [])

  const changeMachine = (next) => {
    setTarget({ machine: next || null, cwd: '' })
  }

  const setCwd = (path) => setTarget((target) => target.machine === machine ? { machine, cwd: path } : target)

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      const { workspace } = await api.createWorkspace({
        machine,
        name: name.trim() || undefined,
        cwd: cwd || undefined,
      })
      if (onCreated) onCreated(workspace)
      if (popup && popup.close) popup.close()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <DevScope id={devId} state={{ busy, error: Boolean(error), machine }}>
      <div className="new-session">
        <div className="new-session__header">
          <h2>New Workspace</h2>
          <p className="hint">Choose a root directory for your project sessions.</p>
        </div>

        {machines.length > 0 && (
          <DevScope id="hr4m7x2">
            <label className="field">
              <span className="field__label">Machine</span>
              <SelectDisplay
                selected={machine || ''}
                options={[
                  ...(!machines.includes(self) ? [{ value: '', displayValue: 'Local' }] : []),
                  ...machines.map((item) => ({ value: item })),
                ]}
                select={changeMachine}
              />
            </label>
          </DevScope>
        )}

        <DevScope id="hr7m3n9">
          <label className="field">
            <span className="field__label">Workspace Name</span>
            <input
              className="text-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Defaults to directory name"
            />
          </label>
        </DevScope>

        <DevScope id="hr2w8q4">
          <div className="field">
            <span className="field__label">Working Directory</span>
            {routes && <WorkDirPicker key={machine || ''} devId="hr8n4j6" machine={machine} onChange={setCwd} />}
          </div>
        </DevScope>

        {error && <p className="hint hint--error">{error}</p>}

        <div className="new-session__actions">
          {popup && (
            <Button variant="ghost" size="sm" onClick={() => popup.close()} devId="z8k2p7t">
              Cancel
            </Button>
          )}
          <Button variant="primary" onClick={submit} loading={busy} disabled={!cwd} devId="hr5c1p7">
            Create Workspace
          </Button>
        </div>
      </div>
    </DevScope>
  )
}

export default NewWorkspaceForm
