import { fileTools, fileInstructions } from './files.js'
import { web, webTools, webInstructions } from './web.js'
import { chatTools, chatInstructions } from './chats.js'
import { subagentTool, parentInstructions, childInstructions } from './subagents.js'
import { applyStoryInstructions } from './story-instructions.js'

const readTools = new Set(['list_files', 'search_files', 'read_file'])

// Rebuild app policy from this turn's permissions, retaining custom instructions.
const customInstructions = instructions => {
  let saved = `\n\n${instructions ?? ''}\n\n`
  for (const block of [fileInstructions, webInstructions, chatInstructions, parentInstructions, childInstructions]) {
    saved = saved.replaceAll(`\n\n${block}\n\n`, '\n\n')
  }
  return saved.slice(2, -2)
}

export const createTurnTools = ({ files, accountId, workspaceId, chatReader, filesEnabled, instructions, spawn, childMode }) => {
  const session = filesEnabled ? files.createSession(accountId, workspaceId) : null
  const tools = []
  const policy = [applyStoryInstructions(customInstructions(instructions))]
  if (filesEnabled) {
    tools.push(...fileTools.filter(tool => !childMode || childMode === 'edit' || readTools.has(tool.name)))
    policy.push(fileInstructions)
  }
  if (childMode) {
    policy.push(childInstructions, childMode === 'edit' ? 'You are in edit mode.' : 'You are in read mode. Do not modify or delete files.')
  } else {
    tools.push(...webTools, ...chatTools)
    policy.push(webInstructions, chatInstructions)
    if (spawn && filesEnabled) {
      tools.push(subagentTool)
      policy.push(parentInstructions)
    }
  }

  const allowed = new Set(tools.map(tool => tool.name))
  const execute = async ({ name, callId, args, signal }) => {
    signal.throwIfAborted()
    if (!allowed.has(name)) return { ok: false, error: 'This tool is not available in this turn.' }
    if (name === subagentTool.name) return await spawn({ callId, args, signal })
    if (name === 'read_chat') return await chatReader.execute(args, signal)
    if (webTools.some(tool => tool.name === name)) return await web.execute(name, args, signal)
    const result = await session.execute(name, args, signal)
    if (name !== 'list_files' || !Array.isArray(result.results)) return result
    return {
      ...result,
      results: result.results.map(item => Array.isArray(item.entries) ? {
        ...item,
        entries: item.entries.map(entry => {
          const listed = { ...entry }
          delete listed.absolute
          return listed
        })
      } : item)
    }
  }
  return {
    tools,
    allowed,
    instructions: policy.join('\n\n'),
    roundLimit: childMode ? 8 : 30,
    callLimit: childMode ? 12 : 32,
    execute
  }
}
