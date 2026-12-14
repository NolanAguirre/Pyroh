import { useEffect, useState } from 'react'
import { Button, Media } from 'component-library'
import createChatApi from '../common/chatApi.js'
import './GeneratedImages.css'

const api = createChatApi()
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

const GeneratedImage = ({ file, accountId, conversationId }) => {
  const [source, setSource] = useState(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    let url
    setSource(null)
    setError('')
    const load = async () => {
      try {
        const blob = await api.downloadAttachment(conversationId, file.id, accountId, { signal: controller.signal })
        if (controller.signal.aborted) return
        url = URL.createObjectURL(new Blob([blob], { type: file.mime }))
        setSource(url)
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure.message || 'Could not load the generated image.')
      }
    }
    load()
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [accountId, conversationId, file.id, file.mime, attempt])

  return (
    <figure className="generated-images__item column card-section" aria-busy={!source && !error}>
      {error ? (
        <div className="generated-images__error column">
          <span role="alert">{error}</span>
          <Button type="button" variant="secondary" size="sm" onClick={() => setAttempt(value => value + 1)}>Retry image</Button>
        </div>
      ) : source ? (
        <a href={source} target="_blank" rel="noopener noreferrer" aria-label={`Open ${file.filename}`} onErrorCapture={() => setError('Could not display the generated image.')}>
          <Media src={source} type="image" alt={file.filename || 'Generated image'} variant="full" magnify={false} className="generated-images__preview" />
        </a>
      ) : <span role="status">Loading image…</span>}
      <figcaption className="generated-images__caption">{file.filename}</figcaption>
    </figure>
  )
}

const GeneratedImages = ({ attachments = [], accountId, conversationId }) => {
  const images = attachments.filter(file => file.kind === 'image' && IMAGE_TYPES.has(file.mime) && file.id)
  if (!accountId || !conversationId || !images.length) return null
  return (
    <div className="generated-images column" aria-label="Generated images" data-speech-ignore>
      {images.map(file => <GeneratedImage key={JSON.stringify([accountId, conversationId, file.id])} file={file} accountId={accountId} conversationId={conversationId} />)}
    </div>
  )
}

export default GeneratedImages
