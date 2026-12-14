import { useEffect, useRef, useState } from 'react'
import { Button } from 'component-library'
import createChatApi from './chatApi.js'
import './AttachmentList.css'

const api = createChatApi()

const formatSize = size => size >= 1024 * 1024 ? `${(size / (1024 * 1024)).toFixed(1)} MiB` : `${Math.max(1, Math.ceil(size / 1024))} KiB`

const AttachmentItem = ({ file, accountId, conversationId, onRemove, disabled }) => {
  const controller = useRef(null)
  const [downloading, setDownloading] = useState(false)
  const [error, setError] = useState('')
  const ready = Boolean(accountId && conversationId && file.id && (!file.status || file.status === 'ready'))

  useEffect(() => {
    return () => controller.current?.abort()
  }, [])

  const download = async () => {
    if (!ready || controller.current) return
    const request = new AbortController()
    controller.current = request
    setDownloading(true)
    setError('')
    try {
      const blob = await api.downloadAttachment(conversationId, file.id, accountId, { signal: request.signal })
      if (request.signal.aborted) return
      const url = URL.createObjectURL(new Blob([blob], { type: 'application/octet-stream' }))
      const link = document.createElement('a')
      try {
        link.href = url
        link.download = file.filename?.split(/[\\/]/).pop()?.replace(/[\u0000-\u001f\u007f]/g, '').trim() || 'attachment'
        link.hidden = true
        document.body.appendChild(link)
        link.click()
      } finally {
        link.remove()
        setTimeout(() => URL.revokeObjectURL(url), 60000)
      }
    } catch (failure) {
      if (!request.signal.aborted) setError(failure.message || 'Could not download the attachment.')
    } finally {
      if (!request.signal.aborted) {
        controller.current = null
        setDownloading(false)
      }
    }
  }

  return (
    <li className={`attachments__item row${file.error || error ? ' attachments__item--error' : ''}`}>
      <div className="attachments__details column">
        <button type="button" className="attachments__name attachments__download" disabled={!ready || downloading} onClick={download} aria-label={`Download ${file.filename}`} aria-busy={downloading}>{file.filename}</button>
        <span className="attachments__status">{formatSize(file.size)}{downloading ? ' · Downloading…' : file.status === 'uploading' ? ' · Uploading…' : file.status === 'ready' ? ' · Ready' : ''}</span>
        {file.error && <span className="attachments__error" role="alert">{file.error}</span>}
        {error && <span className="attachments__error" role="alert">{error}</span>}
      </div>
      {onRemove && <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => onRemove(file.key)} aria-label={`Remove ${file.filename}`}>Remove</Button>}
    </li>
  )
}

const AttachmentList = ({ attachments = [], accountId, conversationId, onRemove, disabled = false }) => {
  if (!attachments.length) return null
  return (
    <ul className="attachments column" aria-label="Attachments" aria-live="polite">
      {attachments.map(file => (
        <AttachmentItem key={JSON.stringify([accountId, conversationId || file.uploadConversationId, file.key || file.id])} file={file} accountId={accountId} conversationId={conversationId || file.uploadConversationId} onRemove={onRemove} disabled={disabled} />
      ))}
    </ul>
  )
}

export default AttachmentList
