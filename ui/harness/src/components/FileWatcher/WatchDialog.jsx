import { useCallback, useState } from 'react'
import { Button, PopupDisplay } from 'component-library'
import GrepForm from './GrepForm'
import WatchForm from './WatchForm'
import useWatchData from './useWatchData'

const titles = { new: 'New watch', edit: 'Edit watch', delete: 'Delete watch?', grep: 'Grep file' }

const Matches = ({ api, id, revision, query, offset, go, onConflict }) => {
  const load = useCallback(signal => api.grepWatch(id, query, offset, signal, revision), [api, id, query, offset, revision])
  const { data, loading, error, refresh } = useWatchData(load, { onConflict })

  return (
    <>
      {loading && <p role="status">Searching file…</p>}
      {error && <p role="alert" className="file-watcher__error">{error}</p>}
      {data?.items.length === 0 && <p role="status">No matching lines.</p>}
      {data?.items.length > 0 && (
        <div className="file-watcher__matches">
          {data.items.map(({ line, text }) => (
            <div className="file-watcher__line" key={line}>
              <span>{line}</span>
              <code>{text}</code>
            </div>
          ))}
        </div>
      )}
      <div className="row">
        <Button size="sm" variant="secondary" onClick={refresh} disabled={loading}>Search again</Button>
        {offset > 0 && <Button size="sm" variant="secondary" onClick={() => go({ watchOffset: null })}>First matches</Button>}
        {data?.next != null && <Button size="sm" onClick={() => go({ watchOffset: data.next })}>Next matches</Button>}
      </div>
    </>
  )
}

const WatchDialog = ({ api, machineLabel, action, id, query, offset, go, onSaved, close, refreshList }) => {
  const load = useCallback(signal => api.getWatch(id, signal), [api, id])
  const { data: watch, error, refresh, loading } = useWatchData(action === 'new' || !id ? null : load)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [conflict, setConflict] = useState(false)
  const onConflict = useCallback(() => {
    setConflict(true)
    refresh()
    refreshList()
  }, [refresh, refreshList])
  const save = async config => {
    if (busy) return
    const origin = window.location.href
    setBusy(true)
    setFailure('')
    setConflict(false)
    try {
      if (action === 'delete') await api.deleteWatch(id, watch.revision)
      else if (action === 'edit') await api.updateWatch(id, config, watch.revision)
      else await api.createWatch(config)
      onSaved(window.location.href === origin)
    } catch (err) {
      if (err.status === 412 && action !== 'new') onConflict()
      else setFailure(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <PopupDisplay devId="fwpopup" isOpen lockScroll close={() => !busy && close()} panelClassName="file-watcher__popup">
      <div role="dialog" aria-modal="true" aria-labelledby="watch-title" className="file-watcher__dialog column">
        <div>
          <h2 id="watch-title">{titles[action]}</h2>
          <strong className="file-watcher__target">{machineLabel}</strong>
        </div>
        {action !== 'new' && !id && <p role="alert">Select a watch first.</p>}
        {conflict && (
          <p role="alert" className="file-watcher__error">
            This watch changed. {action === 'edit' && 'Your edits were not saved. '}Review the latest settings before trying again.
          </p>
        )}
        {id && loading && <p role="status">Loading watch…</p>}
        {error && (
          <div className="row">
            <p className="file-watcher__error" role="alert">{error}</p>
            <Button variant="secondary" onClick={refresh}>Retry</Button>
          </div>
        )}
        {(action === 'new' || (action === 'edit' && watch)) && (
          <WatchForm watch={watch} busy={busy} error={failure} save={save} cancel={close} />
        )}
        {watch && action === 'delete' && (
          <>
            <p>Stop watching <code>{watch.path}</code> and remove the configuration for <code>{watch.program}</code>? The file and program will stay on this machine.</p>
            {failure && <p className="file-watcher__error" role="alert">{failure}</p>}
            <div className="file-watcher__actions row">
              <Button variant="secondary" autoFocus disabled={busy} onClick={close}>Cancel</Button>
              <Button variant="danger" loading={busy} onClick={() => save()}>Delete watch</Button>
            </div>
          </>
        )}
        {watch && action === 'grep' && (
          <>
            <code>{watch.path}</code>
            <GrepForm key={query} label="Search file" value={query} onSearch={watchQuery => {
              setConflict(false)
              go({ watchQuery, watchOffset: null })
            }} />
            {query && !conflict && (
              <Matches key={JSON.stringify([query, offset])} api={api} id={id} revision={watch.revision}
                query={query} offset={offset} go={go} onConflict={onConflict} />
            )}
          </>
        )}
      </div>
    </PopupDisplay>
  )
}

export default WatchDialog
