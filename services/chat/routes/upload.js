import express from 'express'
import { route } from '../lib/errors.js'

const UPLOAD_TIMEOUT_MS = 30000

const upload = (sessions, uploads) => [
  express.raw({ type: () => true, limit: uploads.limit }),
  route(async (request, response) => {
    const account = await sessions.selected(request)
    const key = request.params.key
    const path = Array.isArray(key) ? key.join('/') : key
    const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0)
    response.json(await uploads.put(account.id, request.query.token, path, body, AbortSignal.timeout(UPLOAD_TIMEOUT_MS), request.pinnedWorkspaceId))
  })
]

export default upload
