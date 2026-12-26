import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button, CodeEditor, SplitPaneDisplay, useMediaQuery } from 'component-library'
import createFilesApi from '../common/filesApi.js'
import FileExplorer from './FileExplorer.jsx'
import './FileWorkspace.css'

const defaultRatios = { horizontal: 0.4, vertical: 0.35 }

const FileSplit = ({ open, children }) => {
  const container = useRef(null)
  const vertical = useMediaQuery('(max-width: 60rem)')
  const [bounds, setBounds] = useState({ width: 0, height: 0, rem: 16 })
  const [ratios, setRatios] = useState(defaultRatios)
  const [dragging, setDragging] = useState(false)
  const direction = vertical ? 'vertical' : 'horizontal'

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
      setBounds({ width, height, rem })
    })
    observer.observe(container.current)
    return () => observer.disconnect()
  }, [])

  const extent = vertical ? bounds.height : bounds.width
  const available = Math.max(0, extent - 0.5 * bounds.rem)
  const minSize = Math.min((vertical ? 12 : 18) * bounds.rem, available / 2)
  const maxSize = Math.max(minSize, available - (vertical ? 24 : 20) * bounds.rem)
  const size = Math.min(maxSize, Math.max(minSize, available * ratios[direction]))
  const setRatio = ratio => setRatios(current => ({ ...current, [direction]: ratio }))

  return (
    <div className={`file-workspace${open ? ' file-workspace--open' : ''}`}>
      <div ref={container} className="file-workspace__split">
        <SplitPaneDisplay
          direction={direction}
          fixedSize={open ? null : extent}
          size={size}
          minSize={minSize}
          maxSize={maxSize}
          resize={value => available && setRatio(value / available)}
          reset={() => setRatio(defaultRatios[direction])}
          dragging={dragging}
          drag={setDragging}
        >
          {children}
        </SplitPaneDisplay>
      </div>
    </div>
  )
}

const FileWorkspace = ({ active, accountId, workspaceId, navigationGuard }) => {
  const api = useMemo(() => createFilesApi(accountId, workspaceId), [accountId, workspaceId])
  const [document, setDocument] = useState(null)
  const [reading, setReading] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [refreshVersion, setRefreshVersion] = useState(0)
  const current = useRef(null)
  const requests = useRef(null)
  const readVersion = useRef(0)
  const savePending = useRef(false)
  const dirty = Boolean(document && document.content !== document.saved)

  const updateDocument = value => {
    current.current = value
    setDocument(value)
  }

  const canLeave = () => {
    if (savePending.current) {
      setError('Wait for the file to finish saving before leaving it.')
      return false
    }
    const file = current.current
    return !file || file.content === file.saved || window.confirm(`Discard unsaved changes to ${file.path}?`)
  }

  useLayoutEffect(() => {
    const controller = new AbortController()
    requests.current = controller
    if (navigationGuard) navigationGuard.current = canLeave
    return () => {
      controller.abort()
      if (navigationGuard) navigationGuard.current = null
    }
  }, [navigationGuard])

  useEffect(() => {
    if (!dirty && !saving) return
    const protect = event => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', protect)
    return () => window.removeEventListener('beforeunload', protect)
  }, [dirty, saving])

  const open = async (path, reload = false) => {
    if (!reload && current.current?.path === path) {
      readVersion.current += 1
      setReading('')
      return
    }
    if (!canLeave()) return
    const signal = requests.current.signal
    const version = ++readVersion.current
    setReading(path)
    setError('')
    setNotice('')
    try {
      const result = await api.read(path, signal)
      if (signal.aborted || version !== readVersion.current) return
      if (result.workspace_id !== workspaceId || result.path !== path || typeof result.revision !== 'string') throw new Error('The file scope changed. Reopen the file to continue.')
      updateDocument({ path, content: result.content, saved: result.content, revision: result.revision, id: `${accountId}:${workspaceId || '_default'}:${path}:${version}` })
    } catch (failure) {
      if (!signal.aborted && version === readVersion.current) setError(failure.message)
    } finally {
      if (!signal.aborted && version === readVersion.current) setReading('')
    }
  }

  const close = () => {
    if (!canLeave()) return
    readVersion.current += 1
    updateDocument(null)
    setReading('')
    setError('')
    setNotice('')
  }

  const save = async () => {
    const file = current.current
    const signal = requests.current.signal
    if (!file || file.content === file.saved || saving || savePending.current || reading || signal.aborted) return
    savePending.current = true
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const result = await api.save(file.path, file.content, file.revision, signal)
      if (signal.aborted || current.current?.id !== file.id) return
      if (result.workspace_id !== workspaceId || result.path !== file.path || typeof result.revision !== 'string') throw new Error('The save result could not be confirmed. Your edits are kept. Reload to check the saved file.')
      updateDocument({ ...current.current, saved: file.content, revision: result.revision })
      setNotice('Saved.')
      setRefreshVersion(version => version + 1)
    } catch (failure) {
      if (!signal.aborted && current.current?.id === file.id) {
        setError(failure.code === 'file_conflict'
          ? 'This file changed since you opened it. Your edits are kept here. Copy them before choosing Reload, then apply them to the latest file.'
          : failure.message)
      }
    } finally {
      savePending.current = false
      if (!signal.aborted) setSaving(false)
    }
  }

  const change = (content, id) => {
    if (current.current?.id !== id || savePending.current || reading) return
    updateDocument({ ...current.current, content })
    setNotice('')
  }

  const saveKey = () => {
    save()
    return true
  }

  const editorOpen = Boolean(document || reading || error)

  return (
    <FileSplit open={editorOpen}>
      <FileExplorer active={active} accountId={accountId} workspaceId={workspaceId} devId="6fhk8tz" onOpenFile={open} selectedPath={document?.path} refreshVersion={refreshVersion} />
      {editorOpen && (
        <section className="column file-editor" aria-label="File editor" aria-busy={Boolean(reading || saving)}>
          <header className="row file-editor__toolbar">
            <div className="column file-editor__heading">
              <strong className="file-editor__path">{document?.path || reading || 'File editor'}</strong>
              <span className="file-editor__status" role="status">{saving ? 'Saving…' : reading ? `Opening ${reading}…` : dirty ? 'Unsaved changes' : notice || (document ? 'No unsaved changes' : '')}</span>
            </div>
            <div className="row file-editor__actions">
              <Button type="button" size="sm" variant="ghost" disabled={!document || Boolean(reading) || saving} onClick={() => open(document.path, true)}>Reload</Button>
              <Button type="button" size="sm" variant="primary" disabled={!dirty || Boolean(reading) || saving} loading={saving} onClick={save}>Save</Button>
              <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={close}>Close</Button>
            </div>
          </header>
          {error && <p className="file-explorer__alert file-explorer__alert--error" role="alert">{error}</p>}
          {document && <CodeEditor key={document.id} docId={document.id} filename={document.path} value={document.content} readOnly={Boolean(reading || saving)} onChange={change} keys={[{ key: 'Mod-s', preventDefault: true, run: saveKey }]} className="file-editor__code" />}
        </section>
      )}
    </FileSplit>
  )
}

export default FileWorkspace
