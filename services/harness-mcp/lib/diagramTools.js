const schema = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
const tool = (name, description, properties = {}, required) => ({ name, description, inputSchema: schema(properties, required) })
const uuid = { type: 'string', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' }
const diagramId = { ...uuid, description: 'Saved diagram ID from list, create or create_many.' }
const revision = { type: 'integer', minimum: 1, description: 'Current diagram revision. Read again on conflict.' }
const change = (name, description, properties = {}, required = []) => tool(name, description,
  { diagramId, revision, ...properties }, ['diagramId', 'revision', ...required])
const title = { type: 'string', minLength: 1, maxLength: 120 }
const modeId = { type: 'string', minLength: 1, description: 'Workspace mode ID from discover.' }
const position = { x: { type: 'number' }, y: { type: 'number' } }
const node = {
  kind: { type: 'string', enum: ['start', 'step', 'decision', 'end'] },
  label: { type: 'string', minLength: 1, maxLength: 240 },
  referencedDiagramId: {
    ...uuid, type: ['string', 'null'],
    description: 'UUID of a diagram in this workspace. Set referencedDiagramId to null to clear the link. Omit it on edit_node to keep the current link.',
  },
  ...position,
}
const handle = { type: 'string', enum: ['top', 'right', 'bottom', 'left'] }
const connection = {
  source: uuid, target: uuid, sourceHandle: handle, targetHandle: handle,
  label: { type: 'string', maxLength: 120, description: 'Branch text such as Yes or No. Use an empty string to clear.' },
}
const key = { type: 'string', minLength: 1, maxLength: 240, description: 'Unique local key for this graph. Defaults to the node ID if supplied, otherwise the label.' }
const endpoint = { type: 'string', minLength: 1, maxLength: 240, description: 'Node key or UUID in this graph.' }
const graph = {
  nodes: { type: 'array', items: schema({ key, id: uuid, ...node }, ['label']),
    description: 'Omit IDs to generate them. Kind defaults to step. Supply both x and y to position a node or omit both for layout.' },
  edges: { type: 'array', items: schema({ id: uuid, ...connection, source: endpoint, target: endpoint }, ['source', 'target']),
    description: 'Directed connections. IDs and handles are chosen automatically when omitted.' },
}
const createFields = { title, modeId, ...graph }
const reads = [
  tool('discover', 'Show workspace, write access, linkable modes, node kinds, handles and a complete create example. Use list to find saved diagrams.'),
  tool('list', 'List saved workspace diagrams, newest first, with ID, title, modeId and revision. Pass next.offset until next is null.',
    { offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 } }),
  tool('read', 'Read the current diagram, revision, node and connection UUIDs, labels and layout. Use these IDs for edits.',
    { diagramId }, ['diagramId']),
]
const writes = [
  tool('create', 'Save a complete flow in the workspace Diagrams UI in one call. Use short node keys and edges between keys. Omit coordinates for automatic layout. Omitting nodes creates a Start node. Returns the saved diagram with UUIDs and revision.',
    createFields, ['title']),
  tool('create_many', 'Save 1 to 100 independent workspace diagrams. Each uses the create format with its own node keys and automatic layout. All inputs are validated before saving. Returns items with IDs and revisions in input order. On write failure, items contains confirmed saves. Read failedDiagramId before retrying from the zero-based failedIndex to avoid duplicates.',
    { diagrams: { type: 'array', minItems: 1, maxItems: 100, items: schema(createFields, ['title']) } }, ['diagrams']),
  change('update', 'Rename with title alone. To replace the entire graph supply both nodes and edges, including existing UUIDs and referencedDiagramId values you want to keep. Other fields are preserved.', { title, ...graph }),
  change('delete', 'Permanently delete the saved diagram at this revision.'),
  change('add_node', 'Add a node. Kind defaults to step. Omit both coordinates for free space, or supply both x and y.', node, ['label']),
  change('edit_node', 'Change the label, kind, coordinates or diagram link of one node. Set referencedDiagramId to null to clear the link. Omitted fields and connections are preserved.', { nodeId: uuid, ...node }, ['nodeId']),
  change('move_node', 'Move one node to absolute x and y coordinates.', { nodeId: uuid, ...position }, ['nodeId', 'x', 'y']),
  change('remove_node', 'Delete one node and all its incoming and outgoing connections.', { nodeId: uuid }, ['nodeId']),
  change('connect', 'Connect two saved node UUIDs, optionally labeling the branch. Omit handles for automatic choices.', connection, ['source', 'target']),
  change('edit_connection', 'Change a branch label, handles or endpoint UUIDs. Preserves omitted fields.', { edgeId: uuid, ...connection }, ['edgeId']),
  change('remove_connection', 'Remove one connection by edge UUID. Both nodes remain.', { edgeId: uuid }, ['edgeId']),
  change('auto_arrange', 'Lay out the entire graph by flow, keeping node and edge IDs, labels and links.'),
  change('link_mode', 'Link this diagram to a workspace mode, replacing its previous link.', { modeId }, ['modeId']),
  change('unlink_mode', 'Clear the mode link, keeping the diagram and its graph.'),
]
const tools = [...reads, ...writes]
const availableTools = context => context.writable ? tools : reads

module.exports = { tools, availableTools }
