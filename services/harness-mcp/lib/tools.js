const delegation = require('./delegationTools')
const notes = require('./notesTools')
const fileWatcher = require('./fileWatcherTools')
const kanban = require('./kanbanTools')
const registry = require('./registryTools')
const workspace = require('./workspaceTools')
const diagrams = require('./diagramTools')
const vision = require('./visionTools')
const { validateArguments } = require('./arguments')

const agentTools = [...delegation.tools, ...notes.tools, ...fileWatcher.tools, ...kanban.tools, ...registry.tools]
const structuredTools = new Set(['terminal_prepare', 'mcp_list', 'mcp_include', 'workspace_create', 'workspace_list', 'image_list',
  ...fileWatcher.tools.map(tool => tool.name)])

const availableTools = (scope, context) => {
  if (scope === 'diagrams') return diagrams.availableTools(context)
  if (scope === 'vision') return vision.availableTools(context)
  if (scope === 'workspace') return workspace.tools
  const allowed = new Set(context.operations)
  return [...agentTools, ...(context.pluginTools || [])].filter(tool => allowed.has(tool.name)).map(tool => {
    if (tool.name === 'kanban_add_item_comment' && !allowed.has('kanban_add_blocker')) {
      const { isBlocker, ...properties } = tool.inputSchema.properties
      return { ...tool, inputSchema: { ...tool.inputSchema, properties } }
    }
    if (tool.name === 'spawn') return { ...tool,
      description: `${tool.description} Your depth is ${context.depth}; the current maximum is ${context.maxSubagentDepth}.` }
    if (context.toolScope === 'kanban') return { ...tool,
      description: `${tool.description} This internal request is restricted to its selected board. Board listing returns only that board and workspace resolution never creates a board.` }
    return tool
  })
}

const callTool = async (backend, token, scope, context, name, args) => {
  const tool = availableTools(scope, context).find(item => item.name === name)
  if (!tool && scope === 'diagrams' && !context.writable && diagrams.tools.some(item => item.name === name)) {
    throw new Error('Diagram edits require a writable agent session. Use list or read to inspect this workspace.')
  }
  if (!tool) throw new Error('Unknown or unavailable tool')
  validateArguments(tool.inputSchema, args)
  if (scope === 'vision') vision.validateAttachmentArguments(name, args)
  const request = input => backend.request(token, scope, name, input)
  const result = name === 'kanban_create_item' ? await kanban.createItems(args, request) : await request(args)
  if (scope === 'vision' && name === 'read_attachment' && result.format === 'image') {
    const { content: data, ...metadata } = result
    return {
      structuredContent: metadata,
      content: [
        { type: 'image', data, mimeType: metadata.attachment.mimeType },
        { type: 'text', text: JSON.stringify(metadata) },
      ],
    }
  }
  const pluginResult = scope === 'agent' && context.pluginTools?.some(tool => tool.name === name)
    && result && typeof result === 'object' && !Array.isArray(result)
  return { ...(scope === 'vision' || scope === 'diagrams' || structuredTools.has(name) || pluginResult ? { structuredContent: result } : {}),
    ...((name === 'kanban_create_item' || (scope === 'diagrams' && name === 'create_many')) && result.error !== undefined ? { isError: true } : {}),
    content: [{ type: 'text', text: JSON.stringify(result) }] }
}

module.exports = { availableTools, callTool }
