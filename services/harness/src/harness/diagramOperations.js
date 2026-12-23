const { randomUUID } = require('node:crypto')
const config = require('../config')
const registry = require('../registry')
const { fields, invalid } = require('../registry/mcpValidation')
const { loadWorkspace } = require('../store/workspaceStore')
const { createDiagramStore, nodeKinds, edgeHandles } = require('../store/diagramStore')
const { arrange, placeNode, chooseHandles, checkConnections } = require('./diagramLayout')

const nodeFields = ['kind', 'label', 'x', 'y', 'referencedDiagramId']
const edgeFields = ['source', 'target', 'sourceHandle', 'targetHandle', 'label']
const mutations = new Map([
  ['update', ['title', 'nodes', 'edges']],
  ['delete', []],
  ['add_node', nodeFields],
  ['edit_node', ['nodeId', ...nodeFields]],
  ['move_node', ['nodeId', 'x', 'y']],
  ['remove_node', ['nodeId']],
  ['connect', edgeFields],
  ['edit_connection', ['edgeId', ...edgeFields]],
  ['remove_connection', ['edgeId']],
  ['auto_arrange', []],
  ['link_mode', ['modeId']],
  ['unlink_mode', []],
])

const modesFor = workspaceId => registry.listAllowed(loadWorkspace(workspaceId, config.writeDir)).modes
  .map(({ id, label }) => ({ id, label }))

const checkMode = (modes, modeId) => {
  if (!modes.some(mode => mode.id === modeId)) {
    throw invalid('Unknown workspace mode. Use discover for available mode IDs or unlink_mode to clear the link.')
  }
  return modeId
}

const discover = ({ workspaceId, writable }) => ({
  workspaceId, writable, modes: modesFor(workspaceId), nodeKinds, edgeHandles,
  instructions: 'Use list and read to find existing diagrams. Edits require diagramId and the latest revision. Use the saved UUIDs for subsequent edits.',
  ...(writable && {
    batchInstructions: 'For multiple flows call create_many with diagrams containing 1 to 100 create inputs like createExample. Keys are local to each flow. Results are summaries in input order. Read a saved ID for the full graph.',
    createExample: {
      title: 'Review a request',
      nodes: [
        { key: 'start', kind: 'start', label: 'Request received' },
        { key: 'check', kind: 'decision', label: 'Complete?' },
        { key: 'revise', kind: 'step', label: 'Request missing details' },
        { key: 'done', kind: 'end', label: 'Ready for review' },
      ],
      edges: [
        { source: 'start', target: 'check' },
        { source: 'check', target: 'done', label: 'Yes' },
        { source: 'check', target: 'revise', label: 'No' },
        { source: 'revise', target: 'check' },
      ],
    },
  }),
})

const positionProvided = node => {
  if ((node.x === undefined) !== (node.y === undefined)) throw invalid('Supply both x and y, or omit both for automatic placement')
  if (node.x === undefined) return false
  if (!Number.isFinite(node.x) || !Number.isFinite(node.y)) throw invalid('Coordinates must be finite numbers')
  return true
}

const graph = ({ nodes = [], edges = [] }) => {
  if (!Array.isArray(nodes) || !Array.isArray(edges)) throw invalid('nodes and edges must be arrays')
  const refs = new Map()
  const register = (key, id) => {
    if (typeof key !== 'string' || !key.trim() || key.length > 240) throw invalid('Use nonempty node keys of up to 240 characters')
    if (refs.has(key) && refs.get(key) !== id) throw invalid(`Duplicate node key "${key}". Give each node a unique key.`)
    refs.set(key, id)
  }
  const vertices = nodes.map((node, index) => {
    fields(node, ['id', 'key', ...nodeFields], `nodes[${index}]`)
    const { id = randomUUID(), kind = 'step', label, key = node.id ?? label, x, y, referencedDiagramId } = node
    if (typeof label !== 'string' || !label.trim()) throw invalid(`nodes[${index}].label is required`)
    register(id, id)
    register(key, id)
    positionProvided(node)
    return { id, kind, label, x, y, referencedDiagramId }
  })
  const endpoint = (key, name) => {
    if (!refs.has(key)) throw invalid(`${name} must reference a node key or UUID in nodes`)
    return refs.get(key)
  }
  const links = edges.map((edge, index) => {
    fields(edge, ['id', ...edgeFields], `edges[${index}]`)
    return { id: randomUUID(), ...edge, source: endpoint(edge.source, `edges[${index}].source`),
      target: endpoint(edge.target, `edges[${index}].target`) }
  })
  return arrange(vertices, links, { preservePositions: true })
}

const prepareDiagram = (args, modes) => {
  fields(args, ['title', 'modeId', 'nodes', 'edges'], 'argument')
  const modeId = args.modeId === undefined ? '' : checkMode(modes, args.modeId)
  const nodes = args.nodes === undefined ? [{ kind: 'start', label: 'Start' }] : args.nodes
  return { title: args.title, modeId, ...graph({ nodes, edges: args.edges }) }
}

const prepareBatch = (workspaceId, args) => {
  fields(args, ['diagrams'], 'argument')
  const { diagrams } = args
  if (!Array.isArray(diagrams) || diagrams.length < 1 || diagrams.length > 100) {
    throw invalid('Supply 1 to 100 diagrams')
  }
  const modes = diagrams.some(item => item?.modeId !== undefined) ? modesFor(workspaceId) : []
  return diagrams.map((item, index) => {
    try {
      return prepareDiagram(item, modes)
    } catch (error) {
      throw invalid(`diagrams[${index}]: ${error.message}`, error.status)
    }
  })
}

const find = (items, id, type) => {
  const item = items.find(item => item.id === id)
  if (!item) throw invalid(`Unknown ${type} ID. Read the diagram for current UUIDs.`, 404)
  return item
}

const edit = (item, patch) => {
  if (!Object.keys(patch).length) throw invalid('Provide at least one field to change')
  Object.assign(item, patch)
}

const applyChange = (diagram, operation, args, workspaceId) => {
  const { nodes, edges } = diagram
  const { nodeId, edgeId, ...patch } = args
  switch (operation) {
    case 'update':
      if (patch.nodes !== undefined || patch.edges !== undefined) {
        if (!patch.nodes || !patch.edges) throw invalid('To replace the graph supply both nodes and edges. Omit both to rename.')
        Object.assign(patch, graph(patch))
      }
      edit(diagram, patch)
      break
    case 'add_node': {
      const node = { id: randomUUID(), kind: 'step', ...patch }
      if (!positionProvided(node)) Object.assign(node, placeNode(nodes))
      nodes.push(node)
      break
    }
    case 'move_node':
    case 'edit_node':
      if (operation === 'move_node' && !positionProvided(patch)) throw invalid('Moving a node requires x and y')
      edit(find(nodes, nodeId, 'node'), patch)
      break
    case 'remove_node':
      find(nodes, nodeId, 'node')
      diagram.nodes = nodes.filter(node => node.id !== nodeId)
      diagram.edges = edges.filter(edge => edge.source !== nodeId && edge.target !== nodeId)
      break
    case 'connect': {
      const source = find(nodes, patch.source, 'source node')
      const target = find(nodes, patch.target, 'target node')
      edges.push({ id: randomUUID(), ...chooseHandles(source, target), ...patch })
      checkConnections(edges)
      break
    }
    case 'edit_connection':
      edit(find(edges, edgeId, 'connection'), patch)
      checkConnections(edges)
      break
    case 'remove_connection':
      find(edges, edgeId, 'connection')
      diagram.edges = edges.filter(edge => edge.id !== edgeId)
      break
    case 'auto_arrange':
      Object.assign(diagram, arrange(nodes, edges))
      break
    case 'link_mode':
      diagram.modeId = checkMode(modesFor(workspaceId), patch.modeId)
      break
    case 'unlink_mode':
      diagram.modeId = ''
      break
    default:
      throw invalid('Unknown diagram change')
  }
}

const diagramOperation = (context, operation, args) => {
  const { workspaceId, writable } = context
  const store = createDiagramStore(workspaceId)
  if (operation === 'discover') {
    fields(args, [], 'argument')
    return discover(context)
  }
  if (operation === 'list') {
    fields(args, ['offset', 'limit'], 'argument')
    const { offset = 0, limit = 50 } = args
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw invalid('Use a nonnegative offset and a limit from 1 to 100')
    }
    const diagrams = store.list()
    return { items: diagrams.slice(offset, offset + limit), next: offset + limit < diagrams.length ? { offset: offset + limit } : null }
  }
  if (operation === 'read') {
    fields(args, ['diagramId'], 'argument')
    return { diagram: store.get(args.diagramId) }
  }
  if (!writable) throw invalid('Diagram edits require a writable agent session', 403)
  if (operation === 'create') {
    const modes = args?.modeId === undefined ? [] : modesFor(workspaceId)
    return { diagram: store.create(prepareDiagram(args, modes)) }
  }
  if (operation === 'create_many') return store.createMany(prepareBatch(workspaceId, args))
  if (!mutations.has(operation)) throw invalid('Unknown Diagrams operation')
  fields(args, ['diagramId', 'revision', ...mutations.get(operation)], 'argument')
  const { diagramId, revision, ...patch } = args
  if (!Number.isSafeInteger(revision) || revision < 1) throw invalid('Supply the positive revision from read')
  const current = store.get(diagramId)
  if (revision !== current.revision) throw invalid(`Diagram revision conflict. Read again before editing. Current revision is ${current.revision}.`, 409)
  if (operation === 'delete') {
    store.remove(diagramId, revision)
    return { deleted: true, diagramId, revision }
  }
  applyChange(current, operation, patch, workspaceId)
  // The store checks the caller's revision again under its write lock.
  return { diagram: store.update(diagramId, current) }
}

module.exports = { diagramOperation }
