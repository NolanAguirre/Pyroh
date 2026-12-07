import { failure, providerFailure } from './errors.js'
import { fileTools, fileInstructions } from './files.js'
import { web, webTools, webInstructions } from './web.js'
import { chatTools, chatInstructions } from './chats.js'

const ROUND_LIMIT = 30
const CALL_LIMIT = 32
const INPUT_LIMIT = 36 * 1024 * 1024
const generalInstructions = 'Before answering, carefully consider the user’s goal, relevant conversation context, and latest corrections. For questions that need reasoning, work through the constraints, check assumptions, consider plausible alternatives, and check your conclusion for consistency and factual support. Preserve established facts and relationships. Distinguish facts from guesses and state meaningful uncertainty. Match the depth of analysis to the task; do not rush a difficult question merely to answer quickly. Give a clear, direct answer with the key reasons needed to assess it.'

const addUsage = (total, value) => {
  const result = { ...total }
  for (const [key, item] of Object.entries(value || {})) {
    if (typeof item === 'number') result[key] = (typeof result[key] === 'number' ? result[key] : 0) + item
    else if (item && typeof item === 'object' && !Array.isArray(item)) result[key] = addUsage(result[key], item)
  }
  return result
}

export const createResponses = (provider, files) => {
  const run = async ({ token, model, input, signal, accountId, workspaceId, chatReader, filesEnabled, instructions = null, reasoningEffort = null, onDelta, onText, onState, onTool }) => {
    const session = filesEnabled ? files.createSession(accountId, workspaceId) : null
    const activity = []
    const rounds = []
    const seenCalls = new Set()
    const contextOutput = []
    const currentInstructions = [filesEnabled ? fileInstructions : null, webInstructions, chatInstructions, generalInstructions].filter(Boolean).reduce((value, instruction) => value.includes(instruction) ? value : [value, instruction].filter(Boolean).join('\n\n'), instructions ?? '')
    const requestContext = {
      model,
      reasoning: reasoningEffort ? { effort: reasoningEffort } : null,
      mode: 'replay',
      previous_response_id: null,
      instructions: currentInstructions,
      // Persisted definitions are historical context, not the current tool registry.
      tools: [...(filesEnabled ? fileTools : []), ...webTools, ...chatTools],
      files_enabled: filesEnabled
    }
    let usage = null
    let raw = null
    let status = 'interrupted'
    let continuedEmptyResponse = false
    const snapshot = () => ({ ...raw, request_context: requestContext, context_output: contextOutput, tool_activity: activity, tool_rounds: rounds })
    const update = async () => onState({ raw: snapshot(), usage, status })

    try {
      for (const round of Array.from({ length: ROUND_LIMIT + 1 }, (_, index) => index)) {
        signal.throwIfAborted()
        status = 'interrupted'
        let terminal
        let roundText = ''
        if (Buffer.byteLength(JSON.stringify(input)) > INPUT_LIMIT) throw failure(502, 'The response context limit was reached, including replayed attachments. Start a new chat with less content.', 'tool_context_limit')
        const options = {
          store: false,
          ...(requestContext.instructions !== null ? { instructions: requestContext.instructions } : {}),
          include: ['reasoning.encrypted_content'],
          tools: requestContext.tools,
          parallel_tool_calls: false,
          ...(continuedEmptyResponse || round === ROUND_LIMIT || seenCalls.size >= CALL_LIMIT ? { tool_choice: 'none' } : {})
        }
        if (requestContext.reasoning) options.reasoning = { ...requestContext.reasoning }
        const body = await provider.open(token, requestContext.model, input, signal, options)
        await provider.consume(body, async (type, event) => {
          signal.throwIfAborted()
          if (type === 'response.output_text.delta' && typeof event.delta === 'string') {
            roundText += event.delta
            await onDelta(event.delta)
          }
          if (event.response) raw = event.response
          if (type === 'error') raw = event
          if (['response.completed', 'response.incomplete', 'response.failed'].includes(type) && event.response) {
            const response = event.response
            usage = response.usage ? addUsage(usage, response.usage) : usage
            rounds.push({ id: response.id, status: response.status, usage: response.usage || null, completed_at: new Date().toISOString() })
            const finalText = (response.output || []).flatMap(item => item.type === 'message' ? item.content || [] : []).map(item => item.type === 'output_text' ? item.text || '' : item.type === 'refusal' ? item.refusal || '' : '').join('')
            if (finalText.trim()) {
              if (finalText.startsWith(roundText) && finalText.length > roundText.length) await onDelta(finalText.slice(roundText.length))
              else if (finalText !== roundText) await onText(finalText, roundText.length)
              roundText = finalText
            }
          }
          if (type === 'response.completed') {
            if (event.response?.status !== 'completed' || !Array.isArray(event.response.output)) throw failure(502, 'OpenAI did not confirm a completed response', 'stream_interrupted')
            terminal = event.response
            await update()
            return true
          }
          if (type === 'response.incomplete') {
            status = 'incomplete'
            throw failure(502, 'OpenAI returned an incomplete response.', event.response?.incomplete_details?.reason || 'response_incomplete')
          }
          if (type === 'response.failed' || type === 'error') {
            status = 'failed'
            throw providerFailure(event)
          }
          return false
        })
        signal.throwIfAborted()
        contextOutput.push(...terminal.output)
        const calls = terminal.output.filter(item => item.type === 'function_call')
        if (!calls.length) {
          if (!roundText.trim()) {
            if (continuedEmptyResponse || round === ROUND_LIMIT) {
              status = 'failed'
              throw failure(502, 'OpenAI returned no visible reply. Review any tool activity before retrying.', 'empty_response')
            }
            continuedEmptyResponse = true
            const continuation = {
              role: 'user',
              content: [{ type: 'input_text', text: 'Provide a visible answer to my request using the context and tool results already returned. State the outcome and any conflicts or remaining limitations. Do not repeat completed file operations or expose internal reasoning.' }]
            }
            input.push(...terminal.output, continuation)
            contextOutput.push(continuation)
            await update()
            continue
          }
          status = 'completed'
          await update()
          return
        }
        if (continuedEmptyResponse || round === ROUND_LIMIT || seenCalls.size + calls.length > CALL_LIMIT) throw failure(502, 'The tool call limit was reached. Send another message to continue.', 'tool_call_limit')
        for (const call of calls) {
          if (!call.call_id || typeof call.call_id !== 'string' || seenCalls.has(call.call_id) || typeof call.name !== 'string' || typeof call.arguments !== 'string' || (call.status && call.status !== 'completed')) throw failure(502, 'OpenAI returned an invalid or duplicate tool call', 'invalid_tool_call')
          seenCalls.add(call.call_id)
        }
        input.push(...terminal.output)
        for (const call of calls) {
          signal.throwIfAborted()
          let args
          try {
            args = JSON.parse(call.arguments)
          } catch {
            args = null
          }
          const item = {
            call_id: call.call_id,
            name: call.name.slice(0, 100),
            path: typeof args?.path === 'string' ? args.path.slice(0, 1024) : null,
            ...(typeof args?.url === 'string' ? { url: args.url.slice(0, 8192) } : {}),
            ...(typeof args?.query === 'string' ? { query: args.query.slice(0, 1024) } : {}),
            ...(typeof args?.mode === 'string' ? { mode: args.mode.slice(0, 20) } : {}),
            status: 'running'
          }
          activity.push(item)
          await update()
          await onTool(item)
          const available = requestContext.tools.some(tool => tool.name === call.name)
          const result = !available ? { ok: false, error: 'This tool is not available in this turn.' }
            : call.name === 'read_chat' ? await chatReader.execute(args, signal)
            : webTools.some(tool => tool.name === call.name) ? await web.execute(call.name, args, signal)
              : await session.execute(call.name, args, signal)
          const { content, ...metadata } = result
          item.status = result.ok ? 'completed' : 'failed'
          item.result = metadata
          await update()
          await onTool(item)
          const output = { type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(result) }
          input.push(output)
          contextOutput.push(output)
        }
        if (roundText) await onDelta('\n\n')
      }
    } catch (error) {
      for (const item of activity) {
        if (item.status !== 'running') continue
        item.status = 'interrupted'
        item.result = { ok: false, error: item.name === 'fetch' ? 'The web fetch was interrupted.' : 'The operation was interrupted. Read the file before retrying a write.' }
        await onTool(item).catch(() => {})
      }
      await update()
      throw error
    }
  }
  return { run }
}
