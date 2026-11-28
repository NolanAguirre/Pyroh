import { useEffect, useMemo, useState } from 'react'
import { FileLinkProvider, PopupDisplay } from 'component-library'
import createFilesApi, { fileLinkPath } from '../common/filesApi.js'

const FileView = ({ api, path }) => {
  const [file, setFile] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    api.read(path, controller.signal).then(result => {
      if (!controller.signal.aborted) setFile(result)
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure.message)
    })
    return () => controller.abort()
  }, [api, path])

  return (
    <section className="file-view column" role="dialog" aria-modal="true" aria-label={`File: ${path}`}>
      <h2 className="file-view__title">{path}</h2>
      {error ? <p className="file-explorer__alert file-explorer__alert--error" role="alert">{error}</p>
        : file ? <pre className="file-view__content">{file.content}</pre>
          : <p role="status">Loading file…</p>}
    </section>
  )
}

const ChatFileLinks = ({ accountId, workspaceId, conversationId, children }) => {
  const api = useMemo(() => createFilesApi(accountId, workspaceId, conversationId), [accountId, workspaceId, conversationId])
  const [path, setPath] = useState(null)
  const openFile = href => setPath(fileLinkPath(href))

  return (
    <FileLinkProvider onOpenFile={accountId ? openFile : null} fileLinkTitle="View workspace file">
      {children}
      <PopupDisplay isOpen={path !== null} close={() => setPath(null)} panelClassName="file-view__panel" lockScroll>
        {path !== null && <FileView key={path} api={api} path={path} />}
      </PopupDisplay>
    </FileLinkProvider>
  )
}

export default ChatFileLinks
