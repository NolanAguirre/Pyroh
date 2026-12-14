import { useEffect, useRef, useState } from 'react'
import createChatApi from './chatApi.js'
import { attachmentType, ATTACHMENT_FILE_LIMIT, ATTACHMENT_TOTAL_LIMIT, ATTACHMENT_COUNT_LIMIT } from '../../../../services/chatgpt/lib/attachmentTypes.js'

const api = createChatApi()

const useAttachments = ({ accountId, workspaceId, conversationId, messages }) => {
  const [drafts, setDrafts] = useState(() => new Map())
  const draftsRef = useRef(drafts)
  const controllers = useRef(new Map())
  const scope = JSON.stringify([accountId, workspaceId || null, conversationId || null])
  const historySize = messages.reduce((total, message) => total + (message.attachments || []).reduce((size, file) => size + file.size, 0), 0)
  const update = (key, change) => {
    const next = new Map(draftsRef.current)
    next.set(key, change(next.get(key) || []))
    draftsRef.current = next
    setDrafts(next)
  }
  useEffect(() => {
    return () => {
      for (const controller of controllers.current.values()) controller.abort()
      controllers.current.clear()
    }
  }, [accountId, workspaceId])

  const stage = files => {
    const entries = Array.from(files).map(file => ({ key: crypto.randomUUID(), filename: file.name, size: file.size, file, status: 'uploading', error: '' }))
    const previous = draftsRef.current.get(scope) || []
    let count = previous.filter(item => item.status !== 'error').length
    let size = historySize + previous.filter(item => item.status !== 'error').reduce((total, item) => total + item.size, 0)
    for (const item of entries) {
      if (!attachmentType(item.filename)) item.error = 'Unsupported type. Use images, documents, spreadsheets, text, or code.'
      else if (!item.size || item.size > ATTACHMENT_FILE_LIMIT) item.error = 'Each file must be nonempty and at most 8 MiB.'
      else if (count >= ATTACHMENT_COUNT_LIMIT) item.error = 'Attach at most 10 files per message.'
      else if (size + item.size > ATTACHMENT_TOTAL_LIMIT) item.error = 'This chat has a 20 MiB attachment limit, including earlier messages.'
      if (item.error) item.status = 'error'
      else {
        count += 1
        size += item.size
      }
    }
    update(scope, current => [...current, ...entries])
    return entries
  }
  const move = id => {
    const target = JSON.stringify([accountId, workspaceId || null, id])
    if (target !== scope) {
      update(target, current => [...current, ...(draftsRef.current.get(scope) || [])])
      update(scope, () => [])
    }
    return target
  }
  const fail = (key, entries, error) => {
    const keys = new Set(entries.map(item => item.key))
    update(key, current => current.map(item => keys.has(item.key) && item.status === 'uploading' ? { ...item, status: 'error', error, file: undefined } : item))
  }
  const upload = async (key, entries, id, signal) => {
    for (const item of entries.filter(entry => entry.status === 'uploading')) {
      if (signal.aborted) {
        fail(key, entries, 'Upload stopped. Remove the files and attach them again.')
        break
      }
      if (!(draftsRef.current.get(key) || []).some(entry => entry.key === item.key)) continue
      const controller = new AbortController()
      const abort = () => controller.abort()
      signal.addEventListener('abort', abort, { once: true })
      controllers.current.set(item.key, controller)
      try {
        const attachment = await api.uploadAttachment(id, accountId, item.file, { signal: controller.signal })
        if (controller.signal.aborted) throw new Error('Upload stopped. Remove the file and attach it again.')
        update(key, current => current.map(entry => entry.key === item.key ? { ...entry, ...attachment, uploadConversationId: id, file: undefined, status: 'ready' } : entry))
      } catch (failure) {
        fail(key, [item], controller.signal.aborted ? 'Upload stopped. Remove the file and attach it again.' : failure.message)
      } finally {
        signal.removeEventListener('abort', abort)
        controllers.current.delete(item.key)
      }
    }
  }
  const remove = key => {
    controllers.current.get(key)?.abort()
    update(scope, current => current.filter(item => item.key !== key))
  }
  const clear = (key, entries) => {
    const removed = new Set(entries.map(item => item.key))
    update(key, current => current.filter(item => !removed.has(item.key)))
  }
  const items = drafts.get(scope) || []
  const blocked = items.some(item => item.status !== 'ready') || historySize + items.reduce((total, item) => total + item.size, 0) > ATTACHMENT_TOTAL_LIMIT
  const snapshot = () => draftsRef.current.get(scope) || []
  return { items, blocked, scope, historySize, stage, move, upload, fail, remove, clear, snapshot }
}

export default useAttachments
