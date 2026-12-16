import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, DevScope } from 'component-library'
import createFilesApi from '../common/filesApi.js'

const formatSize = bytes => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const formatTime = ms => new Date(ms).toLocaleString()

const parentOf = path => path.split('/').slice(0, -1).join('/')

const Breadcrumbs = ({ path, onOpen }) => {
  const segments = path ? path.split('/') : []
  return (
    <div className="row file-explorer__crumbs">
      <DevScope id="akx5y8l" state={{ path: '' }}>
        <button type="button" className="file-explorer__crumb" onClick={() => onOpen('')}>Workspace files</button>
      </DevScope>
      {segments.map((segment, index) => {
        const crumbPath = segments.slice(0, index + 1).join('/')
        return (
          <DevScope id="475c0g3" key={crumbPath} state={{ path: crumbPath }}>
            <span className="row file-explorer__crumb-item">
              <span className="file-explorer__crumb-separator">/</span>
              <button type="button" className="file-explorer__crumb" onClick={() => onOpen(crumbPath)}>{segment}</button>
            </span>
          </DevScope>
        )
      })}
    </div>
  )
}

const FileRow = ({ entry, onOpen, onOpenFile, selectedPath }) => {
  const isDir = entry.type === 'dir'
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return undefined
    const timeout = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timeout)
  }, [copied])

  const copyPath = () => {
    if (!entry.absolute) return
    navigator.clipboard?.writeText(entry.absolute).then(() => {
      setCopied(true)
    }).catch(() => {})
  }

  return (
    <DevScope id="1b9tac5" state={{ path: entry.path, absolute: entry.absolute, type: entry.type }}>
      <li className={`row file-explorer__entry${isDir ? ' file-explorer__entry--dir' : ''}`}>
        {isDir
          ? <button type="button" className="file-explorer__name file-explorer__name--dir" onClick={() => onOpen(entry.path)}>{entry.name}/</button>
          : <button type="button" className="file-explorer__name file-explorer__name--file" aria-current={selectedPath === entry.path ? 'true' : undefined} onClick={() => onOpenFile?.(entry.path)}>{entry.name}</button>}
        <Button type="button" variant="ghost" size="sm" addClassName="file-explorer__copy" aria-label={copied ? 'Copied path' : `Copy path ${entry.absolute || entry.path}`} title={copied ? 'Copied' : entry.absolute || 'Copy path'} onClick={copyPath}>{copied ? 'Copied' : 'Copy'}</Button>
        <span className="file-explorer__size">{isDir ? '' : formatSize(entry.size)}</span>
        <span className="file-explorer__time">{formatTime(entry.mtime)}</span>
      </li>
    </DevScope>
  )
}

const ScopedFileExplorer = ({ active, accountId, workspaceId, conversationId, devId, onOpenFile, selectedPath, refreshVersion }) => {
  const api = useMemo(() => createFilesApi(accountId, workspaceId, conversationId), [accountId, workspaceId, conversationId])
  const [path, setPath] = useState('')
  const [entries, setEntries] = useState([])
  const [loading, setLoading] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [truncated, setTruncated] = useState(false)
  const input = useRef(null)
  const requests = useRef(null)
  const listing = useRef(0)

  useEffect(() => {
    const controller = new AbortController()
    requests.current = controller
    return () => controller.abort()
  }, [])

  const load = useCallback(async target => {
    const signal = requests.current.signal
    if (signal.aborted) return
    const version = ++listing.current
    setLoading(true)
    setError('')
    try {
      const result = await api.list(target, signal)
      if (signal.aborted || version !== listing.current) return
      setEntries(result.entries)
      setPath(result.path)
      setTruncated(result.truncated)
    } catch (failure) {
      if (!signal.aborted && version === listing.current) {
        setEntries([])
        setTruncated(false)
        setError(failure.message)
      }
    } finally {
      if (!signal.aborted && version === listing.current) setLoading(false)
    }
  }, [api])

  useEffect(() => {
    if (active) load(path)
  }, [active, load, refreshVersion])

  const open = target => {
    setNotice('')
    load(target)
  }

  const send = async files => {
    const signal = requests.current.signal
    if (!files.length || signal.aborted) return
    setUploading(true)
    setError('')
    setNotice('')
    try {
      const result = await api.upload(path, files, signal)
      if (signal.aborted) return
      setNotice(`Uploaded ${result.files.map(file => file.name).join(', ')}.`)
      await load(path)
    } catch (failure) {
      if (!signal.aborted) {
        await load(path)
        if (!signal.aborted) setError(failure.message)
      }
    } finally {
      if (!signal.aborted) setUploading(false)
    }
  }

  const choose = event => {
    const chosen = [...event.target.files]
    event.target.value = ''
    send(chosen)
  }

  const dragOver = event => {
    event.preventDefault()
    if (!dragging) setDragging(true)
  }

  const dragLeave = event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false)
  }

  const drop = event => {
    event.preventDefault()
    setDragging(false)
    if (!uploading) send([...event.dataTransfer.files])
  }

  return (
    <DevScope id={devId} state={{ path, loading, uploading, dragging }}>
      <section className="column file-explorer">
        <header className="row file-explorer__toolbar">
          <Breadcrumbs path={path} onOpen={open} />
          <div className="row file-explorer__actions">
            <Button devId="ckgf5op" type="button" variant="ghost" size="sm" disabled={!path || loading} onClick={() => open(parentOf(path))}>Up</Button>
            <Button devId="vedsd71" type="button" variant="ghost" size="sm" disabled={loading} onClick={() => load(path)}>Refresh</Button>
            <DevScope id="xm76dyy" state={{ uploading }}>
              <input ref={input} type="file" className="file-explorer__input" multiple onChange={choose} />
            </DevScope>
            <Button devId="1jtk1wr" type="button" variant="secondary" size="sm" disabled={uploading} loading={uploading} onClick={() => input.current?.click()}>Upload files</Button>
          </div>
        </header>
        {error && <DevScope id="y4n1pvk"><div className="file-explorer__alert file-explorer__alert--error" role="alert">{error}</div></DevScope>}
        {notice && <DevScope id="za7bl9f"><div className="file-explorer__alert">{notice}</div></DevScope>}
        {truncated && <div className="file-explorer__alert">This folder listing is limited. Chat uses the same listing limit.</div>}
        {loading && <p className="file-explorer__status" role="status">Loading files…</p>}
        <div
          className={`column file-explorer__list${dragging ? ' file-explorer__list--dragging' : ''}`}
          onDragOver={dragOver}
          onDragLeave={dragLeave}
          onDrop={drop}
        >
          {!loading && !error && !entries.length && <p className="file-explorer__empty">This folder is empty. Drop text files here to upload (up to 1 MiB each).</p>}
          {entries.length > 0 && (
            <ul className="column file-explorer__entries">
              {entries.map(entry => <FileRow entry={entry} onOpen={open} onOpenFile={onOpenFile} selectedPath={selectedPath} key={entry.path} />)}
            </ul>
          )}
        </div>
      </section>
    </DevScope>
  )
}

const FileExplorer = ({ active, accountId, workspaceId = null, conversationId = null, devId, onOpenFile, selectedPath, refreshVersion }) => {
  return <ScopedFileExplorer key={`${accountId}:${workspaceId || '_default'}:${conversationId || ''}`} active={active} accountId={accountId} workspaceId={workspaceId} conversationId={conversationId} devId={devId} onOpenFile={onOpenFile} selectedPath={selectedPath} refreshVersion={refreshVersion} />
}

export default FileExplorer
