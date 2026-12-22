import { randomBytes } from 'node:crypto'
import { failure } from './errors.js'

const EXPIRES_SECONDS = 15 * 60
const TOKEN_LIMIT = 1000

const encodePath = path => path.split('/').map(encodeURIComponent).join('/')

// Local stand-in for S3 presigned PUT URLs: a single-use token bound to one account, workspace, and path.
export const createUploads = files => {
  const tokens = new Map()

  const prune = () => {
    const now = Date.now()
    for (const [token, entry] of tokens) if (entry.expiresAt <= now) tokens.delete(token)
  }

  const createPresignedPutUrl = (accountId, workspaceId, path, expiresIn = EXPIRES_SECONDS) => {
    if (typeof path !== 'string' || !path || path.length > 1024) throw failure(400, 'Choose a relative file path', 'file_error')
    prune()
    if (tokens.size >= TOKEN_LIMIT) throw failure(429, 'Too many pending uploads. Try again shortly.')
    const token = randomBytes(32).toString('base64url')
    const expiresAt = Date.now() + expiresIn * 1000
    tokens.set(token, { accountId, workspaceId, path, expiresAt })
    return { url: `/uploads/${encodePath(path)}?token=${token}`, workspace_id: workspaceId, path, expires_at: new Date(expiresAt).toISOString() }
  }

  const put = async (accountId, token, path, buffer, signal, pinnedWorkspaceId) => {
    const entry = typeof token === 'string' ? tokens.get(token) : null
    if (!entry) throw failure(403, 'Invalid upload token')
    if (entry.accountId !== accountId) throw failure(403, 'Upload token does not match the selected account')
    if (pinnedWorkspaceId && entry.workspaceId !== pinnedWorkspaceId) throw failure(409, 'Upload token does not match the workspace', 'workspace_mismatch')
    if (entry.expiresAt <= Date.now()) {
      tokens.delete(token)
      throw failure(403, 'Upload token expired')
    }
    if (entry.path !== path) throw failure(403, 'Upload token does not match path')
    tokens.delete(token)
    return files.upload(entry.accountId, entry.workspaceId, path, buffer, signal)
  }

  return { createPresignedPutUrl, put, limit: files.FILE_LIMIT }
}
