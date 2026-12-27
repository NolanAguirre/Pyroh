const fs = require('node:fs')
const path = require('node:path')
const config = require('../config')
const { loadWorkspaceAsync } = require('./workspaceStore')

const MAX_BYTES = 1024 * 1024
const fail = (message, status = 503) => Object.assign(new Error(message), { status })
const validTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
const validLabel = value => typeof value === 'string' && Boolean(value.trim())

const parseDeployments = text => {
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw fail('Deployment metadata contains invalid JSON')
  }
  if (!data || !Array.isArray(data.deployments)) throw fail('Deployment metadata must contain a deployments array')
  return data.deployments.map(record => {
    if (!record || !validLabel(record.service) || !validLabel(record.remote) ||
        !(record.commit === null || (typeof record.commit === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(record.commit))) ||
        !(record.dirty === null || typeof record.dirty === 'boolean') ||
        !(record.capturedAt === null || validTime(record.capturedAt)) || !validTime(record.deployedAt) ||
        !(record.reason === undefined || typeof record.reason === 'string')) {
      throw fail('Deployment metadata contains an invalid deployment record')
    }
    return {
      service: record.service,
      remote: record.remote,
      commit: record.commit,
      dirty: record.dirty,
      capturedAt: record.capturedAt,
      deployedAt: record.deployedAt,
      reason: record.reason || null,
    }
  }).sort((left, right) => Date.parse(right.deployedAt) - Date.parse(left.deployedAt))
}

const readMetadata = async root => {
  let file
  try {
    file = await fs.promises.realpath(path.join(root, '.runtime', 'deployed.json'))
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw fail('Deployment metadata is unavailable or unreadable')
  }
  const relative = path.relative(root, file)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw fail('Deployment metadata must be inside the selected workspace')
  }
  let handle
  try {
    handle = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    const stat = await handle.stat()
    if (!stat.isFile()) throw fail('Deployment metadata must be a regular file')
    if (stat.size > MAX_BYTES) throw fail('Deployment metadata exceeds the 1 MiB limit')
    const buffer = Buffer.alloc(MAX_BYTES + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length > MAX_BYTES) throw fail('Deployment metadata exceeds the 1 MiB limit')
    return buffer.toString('utf8', 0, length)
  } catch (error) {
    if (error.status) throw error
    throw fail('Deployment metadata is unavailable or unreadable')
  } finally {
    await handle?.close()
  }
}

const getWorkspaceDeployments = async workspaceId => {
  if (typeof workspaceId !== 'string' || !/^w_[A-Za-z0-9_]+$/.test(workspaceId)) {
    throw fail('Invalid workspace id', 400)
  }
  const workspace = await loadWorkspaceAsync(workspaceId, config.writeDir)
  if (!workspace || workspace.id !== workspaceId || workspace.deleted) throw fail('Workspace not found', 404)
  let root
  try {
    root = await fs.promises.realpath(workspace.cwd)
    if (!(await fs.promises.stat(root)).isDirectory()) throw fail('Workspace directory is unavailable')
  } catch {
    throw fail('Workspace directory is unavailable')
  }
  const text = await readMetadata(root)
  const deployments = text === null ? [] : parseDeployments(text)
  return { status: text === null ? 'missing' : deployments.length ? 'available' : 'empty', deployments }
}

module.exports = { getWorkspaceDeployments }
