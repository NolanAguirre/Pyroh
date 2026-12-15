const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const config = require('../config')
const paths = require('./paths')
const { readJson, readJsonAsync, writeJson, ensureDir } = require('./jsonFile')
const fileLock = require('./fileLock')
const visionStore = require('./visionStore')

const SYSTEM_WORKSPACE_ID = 'w_system'
const KANBAN_WORKSPACE_ID = 'w_kanban'

const ensureBuiltinWorkspace = (id, name, writeDir) => {
  const dir = paths.workspaceDir(id, writeDir)
  ensureDir(dir)
  const lock = fileLock.acquire(path.join(dir, 'bootstrap.lock'))
  try {
    const file = paths.workspaceFile(id, writeDir)
    const existing = readJson(file, null)
    const now = Date.now()
    const workspace = {
      ...existing,
      id,
      name,
      builtin: true,
      cwd: path.join(dir, 'workdir'),
      favorite: existing?.favorite || false,
      createdAt: existing?.createdAt || now,
      updatedAt: existing?.updatedAt || now,
      summaryActivatedAt: existing?.summaryActivatedAt || now,
    }
    ensureDir(workspace.cwd)
    ensureDir(paths.sessionsDir(workspace.id, writeDir))
    if (JSON.stringify(existing) !== JSON.stringify(workspace)) writeJson(file, workspace)
    return workspace
  } finally { lock.release() }
}

const ensureSystemWorkspace = (writeDir = config.writeDir) => ensureBuiltinWorkspace(SYSTEM_WORKSPACE_ID, '_system', writeDir)
const ensureKanbanWorkspace = (writeDir = config.writeDir) => ensureBuiltinWorkspace(KANBAN_WORKSPACE_ID, '_kanban', writeDir)

const genId = (prefix) => `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`

const pidAlive = (pid) => {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err.code === 'EPERM'
  }
}

const defaultNameForCwd = (cwd) => {
  const base = path.basename(cwd || '')
  return base || 'Workspace'
}

const createWorkspace = ({ name, cwd }, writeDir) => {
  if (!cwd) throw new Error('cwd is required')
  const id = genId('w')
  const now = Date.now()
  const workspace = {
    id,
    name: (name && String(name).trim()) || defaultNameForCwd(cwd),
    cwd,
    favorite: false,
    createdAt: now,
    updatedAt: now,
  }
  visionStore.initialize(id, writeDir)
  writeJson(paths.workspaceFile(id, writeDir), workspace)
  ensureDir(paths.sessionsDir(id, writeDir))
  return workspace
}

const createWorkspaceWithRetry = (args, workspaceId, writeDir = config.writeDir) => {
  const { prepareWorkDir, resolveWorkspaceDir } = require('./workDir')
  const key = crypto.createHash('sha256').update(JSON.stringify([workspaceId, args.retryKey])).digest('hex')
  const file = path.join(writeDir, 'workspace-operations', `${key}.json`)
  // Keep explicit-cwd requests in the same format as legacy receipts.
  const request = { name: args.name, cwd: args.cwd, createDirectory: args.createDirectory ?? (args.cwd === undefined) }
  ensureDir(path.dirname(file))
  const lock = fileLock.acquire(`${file}.lock`)
  try {
    let receipt = readJson(file)
    if (receipt && JSON.stringify(receipt.request) !== JSON.stringify(request)) {
      throw Object.assign(new Error('retryKey was already used with different arguments'), { status: 409 })
    }
    if (receipt?.result) {
      visionStore.initialize(receipt.result.id, writeDir)
      return receipt.result
    }
    if (!receipt) {
      const cwd = resolveWorkspaceDir(args.name, args.cwd)
      const now = Date.now()
      // Save the exact record before provisioning or publishing it. Recovery
      // always uses this ID, including a crash after workspace.json is written.
      receipt = { request, workspace: { id: genId('w'), name: args.name.trim(), cwd,
        favorite: false, createdAt: now, updatedAt: now } }
      writeJson(file, receipt)
    }
    const workspace = receipt.workspace
    prepareWorkDir(workspace.cwd, receipt.request.createDirectory)
    const existing = loadWorkspace(workspace.id, writeDir)
    if (existing && (existing.cwd !== workspace.cwd || existing.name !== workspace.name)) {
      throw Object.assign(new Error('Reserved workspace record changed'), { status: 409 })
    }
    ensureDir(paths.sessionsDir(workspace.id, writeDir))
    visionStore.initialize(workspace.id, writeDir)
    if (!existing) writeJson(paths.workspaceFile(workspace.id, writeDir), workspace)
    receipt.result = existing || workspace
    writeJson(file, receipt)
    return receipt.result
  } finally { lock.release() }
}

const loadWorkspace = (workspaceId, writeDir) =>
  readJson(paths.workspaceFile(workspaceId, writeDir), null)

const listWorkspaces = (writeDir) => {
  const dir = paths.workspacesDir(writeDir)
  let names
  try {
    names = fs.readdirSync(dir, { withFileTypes: true })
  } catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }
  const workspaces = []
  for (const entry of names) {
    if (!entry.isDirectory()) continue
    const workspace = loadWorkspace(entry.name, writeDir)
    if (workspace) workspaces.push(workspace)
  }
  workspaces.sort((a, b) => a.name.localeCompare(b.name) || b.createdAt - a.createdAt)
  return workspaces
}

const backfillWorkspaceDocuments = (writeDir = config.writeDir) => {
  const counts = { workspaces: 0, skippedBuiltins: 0, documentsCreated: 0, documentsExisting: 0 }
  // Include deleted user records so restoring a workspace needs no repair.
  for (const workspace of listWorkspaces(writeDir)) {
    if (workspace.builtin || [SYSTEM_WORKSPACE_ID, KANBAN_WORKSPACE_ID].includes(workspace.id)) {
      counts.skippedBuiltins += 1
      continue
    }
    const documents = visionStore.initialize(workspace.id, writeDir)
    counts.workspaces += 1
    counts.documentsCreated += documents.created
    counts.documentsExisting += documents.existing
  }
  return counts
}

const loadWorkspaceAsync = (workspaceId, writeDir) =>
  readJsonAsync(paths.workspaceFile(workspaceId, writeDir), null)

const listWorkspacesAsync = async (writeDir) => {
  let names
  try {
    names = await fs.promises.readdir(paths.workspacesDir(writeDir), { withFileTypes: true })
  } catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }
  const workspaces = (await Promise.all(names
    .filter((entry) => entry.isDirectory())
    .map((entry) => loadWorkspaceAsync(entry.name, writeDir))))
    .filter(Boolean)
  workspaces.sort((a, b) => a.name.localeCompare(b.name) || b.createdAt - a.createdAt)
  return workspaces
}

const updateWorkspace = (workspaceId, patch, writeDir) => {
  if (Object.hasOwn(patch, 'distributedIdentity') || Object.hasOwn(patch, 'distributedIdentityHistory')) {
    throw Object.assign(new Error('Distributed workspace identities require the explicit identity binding API'), { code: 'id_conflict', status: 409 })
  }
  const lock = fileLock.acquire(path.join(paths.workspaceDir(workspaceId, writeDir), 'bootstrap.lock'))
  try {
    const workspace = loadWorkspace(workspaceId, writeDir)
    if (!workspace) throw new Error(`workspace not found: ${workspaceId}`)
    const next = { ...workspace, ...patch, id: workspace.id, updatedAt: Date.now() }
    writeJson(paths.workspaceFile(workspaceId, writeDir), next)
    return next
  } finally { lock.release() }
}

// Opt-in projection of the durable identity registry. Native w_* IDs and cwd
// stay unchanged. Moving cwd never allocates a different distributed UUID.
const ensureDistributedWorkspace = (workspaceId, writeDir = config.writeDir, options = {}) => {
  require('../distributed/contracts/protocol').validateContract('localId', workspaceId)
  const dir = paths.workspaceDir(workspaceId, writeDir)
  const lock = fileLock.acquire(path.join(dir, 'bootstrap.lock'))
  try {
    const file = paths.workspaceFile(workspaceId, writeDir)
    const workspace = readJson(file)
    if (!workspace) throw new Error(`workspace not found: ${workspaceId}`)
    const identities = require('../distributed/identity').createIdentityService({ ...options, writeDir })
    const distributedIdentity = identities.ensureWorkspace(workspaceId)
    const previous = workspace.distributedIdentity
    if (previous && JSON.stringify(previous) === JSON.stringify(distributedIdentity)) return workspace
    if (previous && !identities.isRetiredPeer(previous.peerId)) {
      throw Object.assign(new Error('Workspace distributed identity conflict'), { code: 'id_conflict', status: 409 })
    }
    const next = { ...workspace, distributedIdentity,
      ...(previous ? { distributedIdentityHistory: [...(workspace.distributedIdentityHistory || []), previous] } : {}) }
    writeJson(file, next)
    return next
  } finally { lock.release() }
}

const resolveSessionCwd = (session, writeDir) => {
  if (!session) return config.workBase
  if (session.fork?.kind === 'native' && session.fork.cwd) return session.fork.cwd
  if (session.workspaceId) {
    const workspace = loadWorkspace(session.workspaceId, writeDir)
    if (workspace && workspace.cwd) return workspace.cwd
  }
  return session.cwd || config.workBase
}

// `workspaces` memoizes workspace loads across a batch of sessions.
const resolveSessionCwdAsync = async (session, writeDir, workspaces = new Map()) => {
  if (!session) return config.workBase
  if (session.fork?.kind === 'native' && session.fork.cwd) return session.fork.cwd
  if (session.workspaceId) {
    if (!workspaces.has(session.workspaceId)) {
      workspaces.set(session.workspaceId, loadWorkspaceAsync(session.workspaceId, writeDir))
    }
    const workspace = await workspaces.get(session.workspaceId)
    if (workspace && workspace.cwd) return workspace.cwd
  }
  return session.cwd || config.workBase
}

const findWorkspaceByCwd = (cwd, writeDir) =>
  listWorkspaces(writeDir).find((workspace) => workspace.cwd === cwd) || null

const daemonAliveAt = (sessionDir) => {
  const record = readJson(path.join(sessionDir, 'daemon.pid'), null)
  return record && pidAlive(record.pid)
}

const listDirNames = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }
}

// Move idle sessions from <write-dir>/sessions into workspaces grouped by cwd.
// Sessions with a live daemon stay in place so open log paths keep working.
const migrateLegacySessions = (writeDir) => {
  const legacyDir = paths.legacySessionsDir(writeDir)
  const names = listDirNames(legacyDir)
  if (names.length === 0) return { moved: 0, skipped: 0 }

  let moved = 0
  let skipped = 0
  for (const name of names) {
    const fromDir = path.join(legacyDir, name)
    const file = path.join(fromDir, 'session.json')
    const session = readJson(file, null)
    if (!session) continue

    let workspace = session.workspaceId
      ? loadWorkspace(session.workspaceId, writeDir)
      : findWorkspaceByCwd(session.cwd, writeDir)
    if (!workspace) {
      workspace = createWorkspace(
        { name: defaultNameForCwd(session.cwd), cwd: session.cwd || config.workBase },
        writeDir,
      )
    }

    if (daemonAliveAt(fromDir)) {
      paths.rememberLegacySession(name, writeDir)
      skipped += 1
      continue
    }

    if (!session.workspaceId || session.workspaceId !== workspace.id) {
      writeJson(file, { ...session, workspaceId: workspace.id, updatedAt: Date.now() })
    }

    const toDir = path.join(paths.sessionsDir(workspace.id, writeDir), name)
    if (fromDir === toDir) {
      paths.rememberSession(name, workspace.id, writeDir)
      continue
    }
    ensureDir(path.dirname(toDir))
    try {
      fs.renameSync(fromDir, toDir)
    } catch (err) {
      if (err.code === 'ENOENT') continue
      if (err.code === 'EEXIST' || err.code === 'ENOTEMPTY') {
        paths.rememberSession(name, workspace.id, writeDir)
        continue
      }
      throw err
    }
    writeJson(path.join(toDir, 'session.json'), {
      ...session,
      workspaceId: workspace.id,
      updatedAt: Date.now(),
    })
    paths.rememberSession(name, workspace.id, writeDir)
    moved += 1
  }

  try {
    if (listDirNames(legacyDir).length === 0) fs.rmdirSync(legacyDir)
  } catch {
    // leftover files are fine
  }

  return { moved, skipped }
}

const ensureLayout = (writeDir = config.writeDir) => {
  ensureDir(paths.workspacesDir(writeDir))
  ensureSystemWorkspace(writeDir)
  ensureKanbanWorkspace(writeDir)
  return migrateLegacySessions(writeDir)
}

module.exports = {
  SYSTEM_WORKSPACE_ID,
  KANBAN_WORKSPACE_ID,
  ensureSystemWorkspace,
  ensureKanbanWorkspace,
  genId,
  defaultNameForCwd,
  createWorkspace,
  createWorkspaceWithRetry,
  backfillWorkspaceDocuments,
  loadWorkspace,
  loadWorkspaceAsync,
  listWorkspaces,
  listWorkspacesAsync,
  updateWorkspace,
  ensureDistributedWorkspace,
  resolveSessionCwd,
  resolveSessionCwdAsync,
  findWorkspaceByCwd,
  migrateLegacySessions,
  ensureLayout,
}
