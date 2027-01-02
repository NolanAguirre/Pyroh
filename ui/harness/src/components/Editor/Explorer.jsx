import { useEffect, useRef, useState } from 'react'
import api from '../../api'
import { joinPath } from './paths'

const fileDrag = (event) => event.dataTransfer.types.includes('Files')

const Explorer = ({ workspaceId, tree, children }) => {
  const target = useRef(null)
  const controller = useRef(null)
  const [progress, setProgress] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => () => controller.current?.abort(), [])

  const highlight = (element) => {
    if (target.current === element) return
    target.current?.classList.remove('explorer__drop-target')
    target.current = element
    element?.classList.add('explorer__drop-target')
  }

  const dragOver = (event) => {
    if (!fileDrag(event)) return
    event.preventDefault()
    event.stopPropagation()
    const element = controller.current ? null : event.target.closest('[data-upload-dir]')
    event.dataTransfer.dropEffect = element ? 'copy' : 'none'
    highlight(element)
  }

  const drop = async (event) => {
    if (!fileDrag(event)) return
    event.preventDefault()
    event.stopPropagation()
    highlight(null)
    const directory = event.target.closest('[data-upload-dir]')?.dataset.uploadDir
    if (directory == null || controller.current) return
    const files = Array.from(event.dataTransfer.files)
    const hasFolder = Array.from(event.dataTransfer.items || []).some(item => item.webkitGetAsEntry?.()?.isDirectory)
    if (!files.length || hasFolder) {
      setError('Drop individual files. Folder uploads are unsupported.')
      return
    }

    const batch = new AbortController()
    controller.current = batch
    setError('')
    const failures = []
    try {
      for (const [index, file] of files.entries()) {
        if (batch.signal.aborted) break
        const path = joinPath(directory, file.name)
        const label = files.length > 1 ? `${index + 1}/${files.length} · ${path}` : path
        const update = percent => setProgress({ label, percent })
        update(0)
        try {
          await api.fsUpload(workspaceId, directory, file, { signal: batch.signal, onProgress: update })
          if (batch.signal.aborted) break
          tree.expand(directory)
          await tree.load(directory, { fresh: true })
        } catch (err) {
          if (batch.signal.aborted) break
          failures.push(`${path} — ${err.message}`)
        }
      }
    } finally {
      controller.current = null
      setProgress(null)
      if (failures.length) setError(failures.join('\n'))
    }
  }

  return (
    <aside
      className="explorer"
      onDragEnter={dragOver}
      onDragOver={dragOver}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) highlight(null)
      }}
      onDrop={drop}
    >
      {children}
      {progress && (
        <div className="explorer__upload">
          <span className="explorer__upload-label" role="status" title={progress.label}>Uploading {progress.label}</span>
          <span>{progress.percent}%</span>
          <button type="button" className="file-tree__dismiss" onClick={() => controller.current?.abort()}>Cancel</button>
          <progress className="explorer__upload-progress" aria-label="File upload" max={100} value={progress.percent} />
        </div>
      )}
      {error && (
        <div className="file-tree__error explorer__upload-error" role="alert">
          <span>{error}</span>
          <button type="button" className="file-tree__dismiss" aria-label="Dismiss" onClick={() => setError('')}>×</button>
        </div>
      )}
    </aside>
  )
}

export default Explorer
