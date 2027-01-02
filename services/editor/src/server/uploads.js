const { randomUUID } = require('node:crypto')
const { httpError } = require('../store/fileSystem')
const { openUploadFile } = require('../store/uploadFile')

const IDLE_MS = 15 * 60 * 1000
const uploads = new Map()

const getUpload = (id) => {
  const upload = uploads.get(id)
  if (!upload) throw httpError(404, 'Upload not found or expired')
  return upload
}

const forget = (upload) => {
  clearTimeout(upload.timer)
  uploads.delete(upload.id)
}

const discard = async (upload) => {
  if (!uploads.has(upload.id)) return
  forget(upload)
  // A cancellation can interrupt a slow request body immediately. Let any
  // pending disk operation settle before releasing its file handles.
  if (upload.writing) await upload.writing.catch(() => {})
  await upload.file.dispose()
}

const startUpload = async ({ workspace, path, name, size }) => {
  if (!Number.isSafeInteger(size) || size < 0) throw httpError(400, 'Invalid file size')
  const id = randomUUID()
  const file = await openUploadFile({ workspace, path, name, size })
  const upload = { id, file, size, offset: 0, busy: false }
  upload.timer = setTimeout(() => discard(upload).catch(console.error), IDLE_MS).unref()
  uploads.set(id, upload)
  return id
}

const appendUpload = async (id, position, receive) => {
  const upload = getUpload(id)
  if (upload.busy) throw httpError(409, 'Upload in progress')
  if (typeof position !== 'string' || !/^\d+$/.test(position) || !Number.isSafeInteger(Number(position))) {
    throw httpError(400, 'Invalid upload offset')
  }
  if (Number(position) !== upload.offset) {
    throw httpError(409, 'Unexpected upload offset', { offset: upload.offset })
  }

  upload.busy = true
  upload.timer.refresh()
  try {
    const bytes = await receive()
    getUpload(id)
    if (!bytes.length && upload.size !== 0) throw httpError(400, 'Empty upload chunk')
    if (bytes.length > upload.size - upload.offset) throw httpError(400, 'Chunk exceeds file size')
    const offset = upload.offset + bytes.length
    const complete = offset === upload.size
    upload.writing = upload.file.append(bytes, complete)
    await upload.writing
    getUpload(id)
    if (complete) {
      // Claim the final commit before yielding again so DELETE cannot report
      // success while the link is in flight.
      forget(upload)
      try {
        await upload.file.publish()
      } finally {
        await upload.file.dispose()
      }
    } else {
      upload.offset = offset
      upload.writing = null
      upload.busy = false
      upload.timer.refresh()
    }
    return { offset, complete }
  } catch (err) {
    await discard(upload)
    throw err
  }
}

const cancelUpload = (id) => discard(getUpload(id))

module.exports = { startUpload, appendUpload, cancelUpload }
