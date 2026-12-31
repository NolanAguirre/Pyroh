import { useEffect, useRef, useState } from 'react'
import { randomUUID } from 'component-library'
import api from '../../api'

const metadata = ({ id, sessionId, name, mimeType, size }) => ({ id, sessionId, name, mimeType, size })
const fileData = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(String(reader.result).split(',')[1])
  reader.onerror = () => reject(new Error('Could not read this image. Try attaching it again.'))
  reader.onabort = () => reject(new Error('Image reading was interrupted.'))
  reader.readAsDataURL(file)
})

// Clipboard and drag sources can label the same bytes differently.
const imageType = (data) => {
  const header = atob(data.slice(0, 16))
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (header.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) return 'image/gif'
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') return 'image/webp'
  return null
}

const imageName = (name, type) => {
  const extension = type === 'image/jpeg' ? 'jpg' : type.slice(6)
  return `${name.replace(/\.[^.]+$/, '')}.${extension}`
}

const encodeImage = async (file, type) => {
  const bitmap = await createImageBitmap(file)
  const canvas = document.createElement('canvas')
  try {
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    canvas.getContext('2d').drawImage(bitmap, 0, 0)
    return await new Promise((resolve) => canvas.toBlob(resolve, type, 0.95))
  } finally {
    bitmap.close()
    canvas.width = 0
  }
}

const uploadImage = async (sessionId, file) => {
  const data = await fileData(file)
  const mimeType = imageType(data) || file.type
  const name = mimeType === file.type ? file.name : imageName(file.name, mimeType)
  try {
    return await api.uploadSessionImage(sessionId, { name, mimeType, data })
  } catch (err) {
    if (err.status !== 400 || err.message !== 'invalid image bytes or MIME type') throw err
  }

  // Some browser-readable images contain extra data after the end of the image.
  const type = mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/png'
  const copy = await encodeImage(file, type).catch(() => null)
  if (!copy?.size) throw new Error('Could not decode this image. Export it as PNG or JPEG and try again.')
  if (copy.size > 10 * 1024 * 1024) throw new Error('Converted image exceeds 10 MiB. Try a smaller image.')
  return api.uploadSessionImage(sessionId, {
    name: copy.type === mimeType ? name : imageName(name, copy.type),
    mimeType: copy.type,
    data: await fileData(copy),
  })
}

const useSessionImages = (sessionId, initial) => {
  const [items, setItems] = useState(() => initial.attachments.map((entry) => entry.image
    ? { ...entry, image: metadata(entry.image), status: 'ready', error: '' }
    : { ...entry, status: 'failed', error: entry.error || 'Upload interrupted. Remove this image and attach it again.' }))
  const [error, setError] = useState(initial.imageError || '')
  const current = useRef(items)
  const files = useRef(new Map())
  const previews = useRef(new Map())
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      for (const url of previews.current.values()) URL.revokeObjectURL(url)
      previews.current.clear()
      files.current.clear()
    }
  }, [])

  const update = (next) => {
    current.current = next
    if (mounted.current) setItems(next)
  }
  const patch = (key, changes) => {
    if (mounted.current) update(current.current.map((entry) => entry.key === key ? { ...entry, ...changes } : entry))
  }
  const upload = async (key, file) => {
    patch(key, { status: 'uploading', error: '' })
    try {
      const { image } = await uploadImage(sessionId, file)
      if (!image?.id) throw new Error('Upload returned no image reference. Retry the upload.')
      patch(key, { name: image.name, mimeType: image.mimeType, size: image.size, image: metadata(image), status: 'ready', error: '' })
    } catch (err) {
      patch(key, { status: 'failed', error: err.message || 'Image upload failed.' })
    }
  }
  const add = (incoming) => {
    if (current.current.length + incoming.length > 5) {
      setError('Attach at most 5 images.')
      return
    }
    const entries = incoming.map((file) => {
      const key = randomUUID()
      files.current.set(key, file)
      previews.current.set(key, URL.createObjectURL(file))
      return { key, name: file.name, mimeType: file.type, size: file.size, status: 'uploading' }
    })
    update([...current.current, ...entries])
    entries.forEach((entry, index) => { void upload(entry.key, incoming[index]) })
  }
  const remove = (key) => {
    const url = previews.current.get(key)
    if (url) URL.revokeObjectURL(url)
    previews.current.delete(key)
    files.current.delete(key)
    update(current.current.filter((entry) => entry.key !== key))
  }
  const clear = () => {
    for (const url of previews.current.values()) URL.revokeObjectURL(url)
    previews.current.clear()
    files.current.clear()
    update([])
    setError('')
  }
  return {
    draftItems: items,
    images: items.filter((entry) => entry.image).map((entry) => entry.image),
    items: items.map((entry) => ({
      ...entry,
      src: entry.image ? api.sessionImageUrl(sessionId, entry.image) : previews.current.get(entry.key),
      canRetry: entry.status === 'failed' && files.current.has(entry.key),
    })),
    blocked: Boolean(error) || items.some((entry) => entry.status !== 'ready'),
    error,
    setError,
    add,
    remove,
    retry: (key) => {
      const file = files.current.get(key)
      if (file && current.current.some((entry) => entry.key === key && entry.status === 'failed')) void upload(key, file)
    },
    clear,
  }
}

export default useSessionImages
