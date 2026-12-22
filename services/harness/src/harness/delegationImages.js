const config = require('../config')
const store = require('../store/sessionStore')
const eventLog = require('../store/eventLog')
const imageStore = require('../store/imageStore')
const { invalid } = require('../registry/mcpValidation')

const validateIds = ids => {
  if (!Array.isArray(ids) || !ids.length || ids.length > imageStore.MAX_IMAGES ||
    ids.some(id => typeof id !== 'string' || !imageStore.imageIdPattern.test(id)) ||
    new Set(ids).size !== ids.length) throw invalid('Expected one to five distinct chat image IDs')
}

// Only images supplied to this chat are eligible. Neither a pending upload
// nor knowledge of another session's UUID grants access to its images.
const catalog = ({ sessionId, runId }, history, requested) => {
  const refs = new Map()
  const add = images => {
    for (const image of images || []) refs.set(image.id, image)
  }
  const run = store.loadRun(sessionId, runId, config.writeDir)
  add(run?.images)
  for (const { state } of history) add(state.visionImages)
  // Most spawns share images from the current turn. Only consult earlier
  // captures for older references, steers, fork history or explicit listing.
  if (requested?.every(id => refs.has(id))) return refs
  let offset = 0
  while (true) {
    const page = eventLog.readFrom(sessionId, offset, config.writeDir, { maxBytes: 1024 * 1024 })
    if (page.offset === offset) break
    offset = page.offset
    for (const event of page.events) {
      if (event.type === 'provider_prompt' || (event.type === 'user' && event.steer && !event.undelivered)) add(event.images)
    }
    if (requested?.every(id => refs.has(id))) break
  }
  return refs
}

const list = (context, history, { limit = 50, offset = 0 } = {}) => {
  const refs = catalog(context, history)
  const items = [...refs.values()].slice(offset, offset + limit)
    .map(({ id, name, mimeType, size }) => ({ id, name, mimeType, size }))
  return { items, next: offset + limit < refs.size ? offset + limit : null }
}

const prepare = (context, parent, history, requests) => {
  const ids = [...new Set(requests.flatMap(request => request.args.imageIds || []))]
  if (!ids.length) return
  if (!parent.workspaceId || requests.some(request => request.args.imageIds && request.workspaceId !== parent.workspaceId)) {
    throw invalid('Chat images can only be shared within the same workspace', 403)
  }
  const refs = catalog(context, history, ids)
  const selected = ids.map(id => {
    const image = refs.get(id)
    if (!image) throw invalid('Image ID unavailable in this chat. Use image_list to find available images.')
    return image
  })
  // Preflight each unique file once before reserving any member of the batch.
  for (const image of selected) {
    if (image.visionWorkspaceId) imageStore.cacheVisionImage(parent.id, image.visionWorkspaceId, image.id, config.writeDir)
    imageStore.normalizeImages(parent.id, [image], config.writeDir)
  }
  for (const request of requests) {
    request.images = request.args.imageIds?.map(id => ({ id, sessionId: refs.get(id).sessionId || parent.id }))
  }
}

module.exports = { validateIds, list, prepare }
