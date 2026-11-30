import { Button } from 'component-library'
import './AttachmentList.css'

const formatSize = size => size >= 1024 * 1024 ? `${(size / (1024 * 1024)).toFixed(1)} MiB` : `${Math.max(1, Math.ceil(size / 1024))} KiB`

const AttachmentList = ({ attachments = [], onRemove, disabled = false }) => {
  if (!attachments.length) return null
  return (
    <ul className="attachments column" aria-label="Attachments" aria-live="polite">
      {attachments.map(file => (
        <li className={`attachments__item row${file.error ? ' attachments__item--error' : ''}`} key={file.key || file.id}>
          <div className="attachments__details column">
            <span className="attachments__name">{file.filename}</span>
            <span className="attachments__status">{formatSize(file.size)}{file.status === 'uploading' ? ' · Uploading…' : file.status === 'ready' ? ' · Ready' : ''}</span>
            {file.error && <span className="attachments__error" role="alert">{file.error}</span>}
          </div>
          {onRemove && <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => onRemove(file.key)} aria-label={`Remove ${file.filename}`}>Remove</Button>}
        </li>
      ))}
    </ul>
  )
}

export default AttachmentList
