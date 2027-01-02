import { useCallback, useEffect, useState } from 'react'
import { Button, DevScope, FormSelect, useBrowserLocation } from 'component-library'
import { apiFor } from '../api'
import { useWorkspaceApi } from '../common/workspaceApi'
import GrepForm from '../components/FileWatcher/GrepForm'
import WatchCard from '../components/FileWatcher/WatchCard'
import WatchDialog from '../components/FileWatcher/WatchDialog'
import useWatchData from '../components/FileWatcher/useWatchData'
import './FileWatcherView.css'

const closed = { watchAction: null, watchId: null, watchQuery: null, watchOffset: null }

const WatchList = ({ api, machineLabel, params, grep, go }) => {
  const load = useCallback(signal => api.listWatches(grep, signal), [api, grep])
  const { data, error, loading, refresh } = useWatchData(load, { interval: 15000 })
  const [change, setChange] = useState({})
  const action = params.get('watchAction')
  const id = params.get('watchId')
  const open = (watchAction, watchId) => {
    if (change.conflict) setChange({})
    go({ ...closed, watchAction, watchId })
  }
  const close = () => go(closed)
  const toggle = async watch => {
    setChange({ id: watch.id, busy: true })
    try {
      await api.updateWatch(watch.id, { enabled: !watch.enabled }, watch.revision)
      setChange({})
      refresh()
    } catch (err) {
      if (err.status === 412) {
        setChange({ conflict: `The watch for ${watch.path} changed. Review its current settings before trying again.` })
        refresh()
      } else setChange({ id: watch.id, error: err.message })
    }
  }
  const saved = stillOpen => {
    setChange({})
    refresh()
    if (stillOpen) go({ ...closed, watchGrep: action === 'new' ? null : grep })
  }

  return (
    <>
      <div className="file-watcher__tools row">
        <GrepForm label="Grep config" value={grep} onSearch={watchGrep => watchGrep === grep ? refresh() : go({ watchGrep })} />
        <Button size="sm" variant="secondary" onClick={refresh} disabled={loading}>Refresh</Button>
        <Button size="sm" onClick={() => open('new')}>New watch</Button>
      </div>
      {loading && !data && <p role="status">Loading watches…</p>}
      {change.conflict && <p role="alert" className="file-watcher__error">{change.conflict}</p>}
      {error && (
        <p className="file-watcher__error" role="alert">Could not load watches. {error}{data && ' Showing the last available results.'}</p>
      )}
      {data && (
        <>
          <div className="file-watcher__summary row">
            <strong>{data.length} {grep ? 'matching ' : ''}{data.length === 1 ? 'watch' : 'watches'} · {data.filter(w => w.enabled).length} enabled · {data.filter(w => w.running).length} running</strong>
            <span>Refreshes every 15 seconds</span>
          </div>
          {!data.length && (
            <div role="status" className="file-watcher__empty">
              <h2>{grep ? 'No matching watches' : 'No watches on this machine'}</h2>
              <p>{grep ? 'Try another expression or clear the filter.' : 'Create a watch to run a program when a file changes.'}</p>
            </div>
          )}
          <div className="file-watcher__grid">
            {data.map(watch => (
              <WatchCard key={watch.id} watch={watch} open={next => open(next, watch.id)}
                busy={change.busy} toggle={() => toggle(watch)} error={change.id === watch.id && change.error} />
            ))}
          </div>
        </>
      )}
      {['new', 'edit', 'delete', 'grep'].includes(action) && (
        <WatchDialog key={`${action}/${id}`} api={api} machineLabel={machineLabel} action={action} id={id}
          query={params.get('watchQuery') || ''} offset={Number(params.get('watchOffset')) || 0}
          go={go} close={close} onSaved={saved} refreshList={refresh} />
      )}
    </>
  )
}

const FileWatcherView = ({ onBack }) => {
  const { url, navigate } = useBrowserLocation()
  const workspaceApi = useWorkspaceApi()
  const [{ self, machines }, setRoutes] = useState(() => workspaceApi.cachedMachines())
  useEffect(() => {
    const update = () => setRoutes(workspaceApi.cachedMachines())
    window.addEventListener('pyroh:remotes-changed', update)
    return () => window.removeEventListener('pyroh:remotes-changed', update)
  }, [workspaceApi])

  const params = url.searchParams
  const localRoute = self || '~local'
  const requested = params.get('watchMachine')
  const machine = requested ?? workspaceApi.machine ?? localRoute
  const grep = params.get('watchGrep') || ''
  const options = [
    { value: localRoute, displayValue: self ? `Local · ${self}` : 'Local machine' },
    ...machines.filter(item => item !== self).map(value => ({ value, displayValue: `Remote · ${value}` })),
  ]
  const target = options.find(option => option.value === machine)
  if (!target) options.push({ value: machine, displayValue: `Unavailable · ${machine}` })
  const go = changes => {
    const next = new URL(url)
    for (const [key, value] of Object.entries(changes)) {
      if (value == null || value === '') next.searchParams.delete(key)
      else next.searchParams.set(key, value)
    }
    navigate(next.href)
  }

  useEffect(() => {
    if (requested !== null) return
    const next = new URL(window.location.href)
    next.searchParams.set('watchMachine', machine)
    navigate(next.href, { replace: true })
  }, [machine, requested, navigate])

  return (
    <DevScope id="fwpanel" state={{ machine }}>
      <div className="file-watcher">
        <header className="file-watcher__topbar row">
          <Button variant="secondary" size="sm" onClick={onBack}>Back</Button>
          <h1>File Watcher</h1>
          <label className="file-watcher__machine row">
            Machine
            <FormSelect field={{ value: machine, options, onChange: event => go({ ...closed, watchGrep: null, watchMachine: event.target.value }) }} />
          </label>
        </header>
        <main className="file-watcher__body column">
          {target ? (
            <WatchList key={JSON.stringify([machine, grep])} api={apiFor(machine === localRoute ? null : `@${machine}`)}
              machineLabel={target.displayValue} params={params} grep={grep} go={go} />
          ) : (
            <p role="alert" className="file-watcher__error">Machine “{machine}” is unavailable. Choose another machine to continue.</p>
          )}
        </main>
      </div>
    </DevScope>
  )
}

export default FileWatcherView
