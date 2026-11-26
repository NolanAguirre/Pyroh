const delegationTools = require('./delegationMcpTools')
const notesTools = require('./notesMcpTools')
const kanbanTools = require('./kanbanMcpTools')
const registryTools = require('./registryMcpTools')
const { validateArguments } = require('./mcpArguments')

// Feature modules register definitions and handlers here, with optional visibility.
const modules = [delegationTools, notesTools, kanbanTools, registryTools]
const tools = modules.flatMap(module => module.tools)
const availableTools = (context) => (context?.toolScope === 'kanban' ? [kanbanTools] : modules)
  .flatMap(module => module.availableTools ? module.availableTools(context) : module.tools)

const callTool = async (context, name, args) => {
  const tool = availableTools(context).find(item => item.name === name)
  if (!tool) throw new Error('Unknown or unavailable tool')
  validateArguments(tool.inputSchema, args)
  const module = modules.find(item => Object.hasOwn(item.handlers, name))
  const result = await module.handlers[name](context, args)
  return { ...(module.structuredTools?.includes(name) ? { structuredContent: result } : {}),
    content: [{ type: 'text', text: JSON.stringify(result) }] }
}

module.exports = { tools, availableTools, callTool }
