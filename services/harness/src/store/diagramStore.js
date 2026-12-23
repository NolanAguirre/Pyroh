const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const config = require('../config')
const paths = require('./paths')
const fileLock = require('./fileLock')
const { ensureDir, readJson, writeJson } = require('./jsonFile')
const { syncDirectorySync } = require('./storageFs')
const { loadWorkspace } = require('./workspaceStore')

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const KINDS = new Set(['start', 'step', 'decision', 'end'])
const HANDLES = new Set(['top', 'right', 'bottom', 'left'])
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }) }
const summary = ({ id, title, modeId, updatedAt, revision }) => ({ id, title, modeId, updatedAt, revision })

const diagramFields = body => {
  const { title, modeId, nodes, edges } = body || {}
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 120) {
    fail('title must be 1 to 120 characters')
  }
  if (typeof modeId !== 'string') fail('modeId must be a string')
  if (!Array.isArray(nodes) || !Array.isArray(edges)) fail('nodes and edges must be arrays')

  const ids = new Set()
  const addId = id => {
    if (typeof id !== 'string' || !UUID.test(id)) fail('node and edge IDs must be UUIDs')
    if (ids.has(id.toLowerCase())) fail('node and edge IDs must be unique')
    ids.add(id.toLowerCase())
  }

  const cleanNodes = nodes.map(node => {
    const { id, kind, label, x, y, referencedDiagramId } = node || {}
    addId(id)
    if (!KINDS.has(kind)) fail('invalid node kind')
    if (typeof label !== 'string' || !label.trim() || label.length > 240) {
      fail('node label must be 1 to 240 characters')
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) fail('node coordinates must be finite numbers')
    const cleanNode = { id, kind, label, x, y }
    if (referencedDiagramId != null) {
      if (typeof referencedDiagramId !== 'string' || !UUID.test(referencedDiagramId)) {
        fail('referencedDiagramId must be a UUID or null')
      }
      cleanNode.referencedDiagramId = referencedDiagramId.toLowerCase()
    }
    return cleanNode
  })

  const nodeIds = new Set(cleanNodes.map(node => node.id))
  const cleanEdges = edges.map(edge => {
    const { id, source, target, sourceHandle, targetHandle, label = '' } = edge || {}
    addId(id)
    if (!nodeIds.has(source) || !nodeIds.has(target)) fail('edge endpoints must reference existing nodes')
    if (!HANDLES.has(sourceHandle) || !HANDLES.has(targetHandle)) fail('invalid edge handle')
    if (typeof label !== 'string' || label.length > 120) fail('edge label must be a string of at most 120 characters')
    return { id, source, target, sourceHandle, targetHandle, label }
  })

  return { title: title.trim(), modeId, nodes: cleanNodes, edges: cleanEdges }
}

const createDiagramStore = (workspaceId, writeDir = config.writeDir) => {
  if (typeof workspaceId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(workspaceId)) {
    fail('invalid workspace ID')
  }
  const workspace = loadWorkspace(workspaceId, writeDir)
  if (!workspace || workspace.id !== workspaceId || workspace.deleted) fail('workspace not found', 404)
  const dir = path.join(paths.workspaceDir(workspaceId, writeDir), 'diagrams')

  const fileFor = id => {
    if (typeof id !== 'string' || !UUID.test(id)) fail('invalid diagram ID')
    return path.join(dir, `${id.toLowerCase()}.json`)
  }

  const list = () => {
    let files
    try {
      files = fs.readdirSync(dir, { withFileTypes: true })
    } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
    return files
      .filter(file => file.isFile() && file.name.endsWith('.json') && UUID.test(file.name.slice(0, -5)))
      .map(file => readJson(path.join(dir, file.name)))
      .filter(Boolean)
      .map(summary)
      .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
  }

  const get = id => {
    const diagram = readJson(fileFor(id))
    if (!diagram) fail('diagram not found', 404)
    return diagram
  }

  const write = change => {
    ensureDir(dir)
    const lock = fileLock.acquire(path.join(dir, 'write.lock'))
    try {
      return change()
    } finally {
      lock.release()
    }
  }

  const saveNew = (id, fields) => writeJson(fileFor(id), { id, ...fields, updatedAt: Date.now(), revision: 1 })

  const validateReferences = (nodes, previous = [], prefix = '') => {
    // Keep unrelated edits possible if a previously linked diagram was deleted.
    const existing = new Map(previous.map(node => [node.id, node.referencedDiagramId]))
    const checked = new Set()
    for (const [index, { id, referencedDiagramId: target }] of nodes.entries()) {
      if (!target || existing.get(id) === target || checked.has(target)) continue
      if (readJson(fileFor(target))?.id !== target) {
        fail(`${prefix}nodes[${index}].referencedDiagramId must reference a diagram in this workspace`)
      }
      checked.add(target)
    }
  }

  const create = body => {
    const fields = diagramFields(body)
    return write(() => {
      validateReferences(fields.nodes)
      return saveNew(crypto.randomUUID(), fields)
    })
  }

  const createMany = bodies => {
    const prepared = bodies.map((body, index) => {
      try {
        return diagramFields(body)
      } catch (error) {
        fail(`diagrams[${index}]: ${error.message}`, error.status)
      }
    })
    return write(() => {
      prepared.forEach(({ nodes }, index) => validateReferences(nodes, [], `diagrams[${index}].`))
      const items = []
      for (const fields of prepared) {
        const id = crypto.randomUUID()
        try {
          items.push(summary(saveNew(id, fields)))
        } catch (error) {
          // Directory sync can fail after rename, so the last file may already be visible.
          return { items, failedIndex: items.length, failedDiagramId: id, error: error.message }
        }
      }
      return { items }
    })
  }

  const modify = (id, revision, change) => {
    const file = fileFor(id)
    if (!Number.isSafeInteger(revision) || revision < 1) fail('revision must be a positive integer')
    return write(() => {
      const current = get(id)
      if (current.revision !== revision) fail('diagram revision conflict', 409)
      return change(file, current)
    })
  }

  const update = (id, body) => modify(id, body?.revision, (file, current) => {
    const fields = diagramFields(body)
    validateReferences(fields.nodes, current.nodes)
    return writeJson(file, {
      id: current.id,
      ...fields,
      updatedAt: Date.now(),
      revision: current.revision + 1,
    })
  })

  const remove = (id, revision) => modify(id, revision, file => {
    fs.unlinkSync(file)
    syncDirectorySync(dir)
  })

  return { list, get, create, createMany, update, remove }
}

module.exports = { createDiagramStore, nodeKinds: [...KINDS], edgeHandles: [...HANDLES] }
