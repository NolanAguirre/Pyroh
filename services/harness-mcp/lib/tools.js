const delegation = require('./delegationTools')
const notes = require('./notesTools')
const kanban = require('./kanbanTools')
const registry = require('./registryTools')
const workspace = require('./workspaceTools')
const vision = require('./visionTools')
const { validateArguments } = require('./arguments')

const agentTools = [...delegation.tools, ...notes.tools, ...kanban.tools, ...registry.tools]
const structuredTools = new Set(['terminal_prepare', 'mcp_list', 'mcp_include', 'workspace_create', 'workspace_list'])

const availableTools = (scope, context) => {
  if (scope === 'vision') return vision.availableTools(context)
  if (scope === 'workspace') return workspace.tools
  const allowed = new Set(context.operations)
  return agentTools.filter(tool => allowed.has(tool.name)).map(tool => {
    if (tool.name === 'spawn') return { ...tool,
      description: `${tool.description} Your depth is ${context.depth}; the current maximum is ${context.maxSubagentDepth}.` }
    if (context.toolScope === 'kanban') return { ...tool,
      description: `${tool.description} This internal request is restricted to its selected board. Board listing returns only that board and workspace resolution never creates a board.` }
    return tool
  })
}

const callTool = async (backend, token, scope, context, name, args) => {
  const tool = availableTools(scope, context).find(item => item.name === name)
  if (!tool) throw new Error('Unknown or unavailable tool')
  validateArguments(tool.inputSchema, args)
  if (name === 'spawn' && args.topLevel !== true && args.agents.some(agent => Object.hasOwn(agent, 'workspaceId'))) {
    throw new Error('agents[].workspaceId requires topLevel to be true')
  }
  const request = input => backend.request(token, scope, name, input)
  const result = name === 'kanban_create_item' ? await kanban.createItems(args, request) : await request(args)
  return { ...(scope === 'vision' || structuredTools.has(name) ? { structuredContent: result } : {}),
    ...(name === 'kanban_create_item' && result.error !== undefined ? { isError: true } : {}),
    content: [{ type: 'text', text: JSON.stringify(result) }] }
}

module.exports = { availableTools, callTool }
