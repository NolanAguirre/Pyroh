import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from 'component-library'
import createEditorApi from '../common/editorApi.js'

const api = createEditorApi()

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
      <button type="button" className="file-explorer__crumb" onClick={() => onOpen('')}>{api.root}</button>
      {segments.map((segment, index) => (
        <span className="row file-explorer__crumb-item" key={segments.slice(0, index + 1).join('/')}>
          <span className="file-explorer__crumb-separator">/</span>
          <button type="button" className="file-explorer__crumb" onClick={() => onOpen(segments.slice(0, index + 1).join('/'))}>{segment}</button>
        </span>
      ))}
    </div>
  )
}

const FileRow = ({ entry, onOpen }) => {
  const isDir = entry.type === 'dir'
  return (
    <li className={`row file-explorer__entry${isDir ? ' file-explorer__entry--dir' : ''}`}>
      {isDir
        ? <button type="button" className="file-explorer__name file-explorer__name--dir" onClick={() => onOpen(entry.path)}>{entry.name}/</button>
        : <span className="file-explorer__name">{entry.name}</span>}
      <span className="file-explorer__size">{isDir ? '' : formatSize(entry.size)}</span>
      <span className="file-explorer__time">{formatTime(entry.mtime)}</span>
    </li>
  )
}

const FileExplorer = ({ active }) => {
  const [path, setPath] = useState('')
  const [entries, setEntries] = useState([])
  const [loading, setLoading] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const input = useRef(null)

  const load = useCallback(async target => {
    setLoading(true)
    setError('')
    try {
      const result = await api.list(target)
      setEntries(result.entries)
      setPath(result.path)
    } catch (failure) {
      setError(failure.message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (active) load(path)
  }, [active])

  const open = target => {
    setNotice('')
    load(target)
  }

  const send = async files => {
    if (!files.length) return
    setUploading(true)
    setError('')
    setNotice('')
    try {
      const result = await api.upload(path, files)
      setNotice(`Uploaded ${result.files.map(file => file.name).join(', ')}.`)
      await load(path)
    } catch (failure) {
      setError(failure.message)
    } finally {
      setUploading(false)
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
    <section className="column file-explorer">
      <header className="row file-explorer__toolbar">
        <Breadcrumbs path={path} onOpen={open} />
        <div className="row file-explorer__actions">
          <Button type="button" variant="ghost" size="sm" disabled={!path || loading} onClick={() => open(parentOf(path))}>Up</Button>
          <Button type="button" variant="ghost" size="sm" disabled={loading} onClick={() => load(path)}>Refresh</Button>
          <input ref={input} type="file" className="file-explorer__input" multiple onChange={choose} />
          <Button type="button" variant="secondary" size="sm" disabled={uploading} loading={uploading} onClick={() => input.current?.click()}>Upload files</Button>
        </div>
      </header>
      {error && <div className="file-explorer__alert file-explorer__alert--error" role="alert">{error}</div>}
      {notice && <div className="file-explorer__alert">{notice}</div>}
      <div
        className={`column file-explorer__list${dragging ? ' file-explorer__list--dragging' : ''}`}
        onDragOver={dragOver}
        onDragLeave={dragLeave}
        onDrop={drop}
      >
        {!loading && !entries.length && <p className="file-explorer__empty">This folder is empty. Drop files here to upload.</p>}
        {entries.length > 0 && (
          <ul className="column file-explorer__entries">
            {entries.map(entry => <FileRow entry={entry} onOpen={open} key={entry.path} />)}
          </ul>
        )}
      </div>
    </section>
  )
}

export default FileExplorer
