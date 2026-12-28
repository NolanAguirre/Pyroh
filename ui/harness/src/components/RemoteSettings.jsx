import { useEffect, useState } from 'react'
import { Button, DevScope } from 'component-library'
import api from '../api'
import LanSearch from './LanSearch'
import PeerSettings from './PeerSettings'

const manualConfig = ({ self, resolver, machines }) => ({
  self: self || '',
  resolver: resolver || '',
  machines: machines || [],
})

const discoveryState = ({ discovered = [], lanEnabled = false }) => ({ discovered, lanEnabled })

const RemoteSettings = () => {
  const [config, setConfig] = useState(null)
  const [{ discovered, lanEnabled }, setDiscovery] = useState({})
  const [address, setAddress] = useState('')
  const [lookingUp, setLookingUp] = useState(false)
  const [saving, setSaving] = useState(false)
  const busy = lookingUp || saving
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [attempt, setAttempt] = useState(0)

  const loaded = !!config
  useEffect(() => {
    if (busy) return
    let cancelled = false
    let timer
    const refresh = async () => {
      try {
        const result = await api.getRemotes()
        if (cancelled) return
        if (!loaded) setConfig(manualConfig(result.config))
        setDiscovery(discoveryState(result))
      } catch (err) {
        if (!cancelled && !loaded) setError(err.message)
      }
      if (!cancelled && loaded) timer = setTimeout(refresh, 5000)
    }
    if (loaded) timer = setTimeout(refresh, 5000)
    else {
      setError('')
      refresh()
    }
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [attempt, busy, loaded])

  const change = (next) => {
    setConfig(next)
    setError('')
    setMessage('')
  }

  const updateMachine = (index, key, value) => {
    const previous = config.machines[index]
    change({
      ...config,
      self: key === 'name' && config.self && config.self === previous.name ? value : config.self,
      machines: config.machines.map((machine, i) => i === index ? { ...machine, [key]: value } : machine),
    })
  }

  const removeMachine = (index) => change({
    ...config,
    self: config.self === config.machines[index].name ? '' : config.self,
    machines: config.machines.filter((_, i) => i !== index),
  })

  const addMatch = ({ name, host, verified }) => {
    const existing = config.machines.find(machine => machine.host.trim() === host)
    if (existing) {
      setMessage(`${host} is already listed as ${existing.name || 'an unnamed remote'}.`)
      return
    }
    change({ ...config, machines: [...config.machines, { name, host }] })
    const trust = verified ? 'The discovery keys match.' : 'The identity is unverified. Only save a machine you trust.'
    setMessage(`Found ${name} at ${host}. ${trust} Select Save remotes to keep it.`)
  }

  const lookup = async () => {
    setLookingUp(true)
    setError('')
    setMessage('')
    try {
      addMatch(await api.lookupLan(address))
      setAddress('')
    } catch (err) {
      setError(err.message)
    } finally {
      setLookingUp(false)
    }
  }

  const save = async () => {
    setSaving(true)
    setError('')
    setMessage('')
    try {
      const result = await api.setRemotes({
        self: config.self.trim() || null,
        resolver: config.resolver.trim() || null,
        machines: config.machines.map(({ name, host }) => ({ name: name.trim(), host: host.trim() })),
      })
      setConfig(manualConfig(result.config))
      setDiscovery(discoveryState(result))
      setMessage(result.applied === false ? 'Saved. Start the local nginx service to use these routes.' : 'Remotes saved.')
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="ui-settings__remotes">
      <p className="hint">Connect this Pyroh to other running instances. Remote workspaces appear as workspace@name. Local workspaces stay available.</p>
      {!config && !error && <DevScope id="ek8gg23"><p className="hint" role="status">Loading remotes…</p></DevScope>}
      {config && <>
        <LanSearch machines={config.machines} discovered={discovered} onAdd={addMatch} busy={busy} />
        {message && <p className="hint" role="status">{message}</p>}
        {error && <p className="hint hint--error" role="alert">{error}</p>}
        <details>
          <summary>Find by IP address</summary>
          <fieldset className="ui-settings__remote" disabled={busy}>
            <label className="field">
              <strong>Private IPv4 address</strong>
              <input className="text-input" value={address} placeholder="10.0.0.20:6060" autoCapitalize="none" spellCheck={false} onChange={event => setAddress(event.target.value)} />
            </label>
            <Button type="button" variant="secondary" size="sm" disabled={busy || !address.trim()} loading={lookingUp} onClick={lookup}>Find machine</Button>
            {lookingUp && <p className="hint" role="status">Looking up the machine…</p>}
          </fieldset>
        </details>
        <fieldset className="ui-settings__remote-fields" disabled={busy}>
          <strong>Manual remotes</strong>
          <DevScope id="qmvt9vt" state={{ count: config.machines.length }}>
            <div className="ui-settings__remote-list">
              {!config.machines.length && <p className="hint">No manual remotes configured.</p>}
              {config.machines.map((machine, index) => (
                <DevScope id="s0s0whp" key={index} state={{ name: machine.name, host: machine.host }}>
                  <div className="ui-settings__remote">
                    <label className="field">
                      <span className="field__label">Name</span>
                      <input className="text-input" value={machine.name} placeholder="enclave-host" autoCapitalize="none" spellCheck={false} onChange={(event) => updateMachine(index, 'name', event.target.value)} />
                      <span className="hint">Lowercase letters, numbers, hyphens, and underscores.</span>
                    </label>
                    <label className="field">
                      <span className="field__label">Address</span>
                      <input className="text-input" value={machine.host} placeholder="10.0.0.20:6060" autoCapitalize="none" spellCheck={false} onChange={(event) => updateMachine(index, 'host', event.target.value)} />
                    </label>
                    <Button type="button" variant="ghost" size="sm" aria-label={`Remove ${machine.name || 'remote'}`} onClick={() => removeMachine(index)}>Remove</Button>
                  </div>
                </DevScope>
              ))}
            </div>
          </DevScope>
          <Button type="button" variant="secondary" size="sm" onClick={() => change({ ...config, machines: [...config.machines, { name: '', host: '' }] })}>Add remote</Button>
          <p className="hint">Use the remote nginx host and port, without http:// or a path. For an existing SSH tunnel, use its local address, such as 127.0.0.1:7060.</p>
          <DevScope id="p4bz2ag" state={{ resolver: config.resolver }}>
            <label className="field">
              <span className="field__label">DNS resolver (optional for IP addresses)</span>
              <input className="text-input" value={config.resolver} placeholder="10.0.0.1" spellCheck={false} onChange={(event) => change({ ...config, resolver: event.target.value })} />
              <span className="hint">Required for hostnames. Use a DNS server that can resolve your remote names.</span>
            </label>
          </DevScope>
          <DevScope id="0xlb04q" state={{ self: config.self }}>
            <label className="field">
              <span className="field__label">Local machine route (optional)</span>
              <select className="text-input" value={config.self} onChange={(event) => change({ ...config, self: event.target.value })}>
                <option value="">Use local services directly</option>
                {config.machines.filter(({ name }) => name).map(({ name }, index) => <option key={index} value={name}>{name}</option>)}
              </select>
              <span className="hint">Only select a route that points back to this machine.</span>
            </label>
          </DevScope>
        </fieldset>
        <Button type="button" variant="primary" disabled={busy} loading={saving} onClick={save}>Save remotes</Button>
        <section className="ui-settings__remote">
          <strong>Automatic remotes</strong>
          <p className="hint">Automatic pairing by multicast is {lanEnabled ? 'enabled' : 'disabled'}. It requires the same HARNESS_DISCOVERY_KEY (32 or more characters) on both machines. Find on LAN works without a key.</p>
          <p className="hint">SSH and SSM forwards to port 6060 also appear here.</p>
          {!discovered.length && <p className="hint">No remotes discovered.</p>}
          {discovered.map(({ name, host, source }) => (
            <p className="hint" key={name}>
              <strong>{name}</strong> · {host} · {source === 'lan' ? 'LAN' : 'Port forward'}
            </p>
          ))}
        </section>
      </>}
      {!config && error && <DevScope id="yhxeaqg"><p className="hint hint--error" role="alert">{error}</p></DevScope>}
      {!config && error && <Button type="button" variant="secondary" size="sm" onClick={() => setAttempt((value) => value + 1)}>Retry</Button>}
      <PeerSettings />
    </div>
  )
}

export default RemoteSettings
