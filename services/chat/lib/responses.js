import { failure, providerFailure } from './errors.js'
import { integrationFor } from './integratedModels.js'
import { createTurnTools } from './turn-tools.js'
import { interruptionMessage, toolArguments, toolHistoryOutput, toolResultMetadata } from './tool-activity.js'

const INPUT_LIMIT = 36 * 1024 * 1024

const workspaceOutput = ({ text, images }) => {
  if (!images.length) return text
  return [
    ...(text ? [{ type: 'input_text', text }] : []),
    ...images.map(({ mimeType, data }) => ({ type: 'input_image', image_url: `data:${mimeType};base64,${data}`, detail: 'auto' }))
  ]
}

const addUsage = (total, value) => {
  const result = { ...total }
  for (const [key, item] of Object.entries(value || {})) {
    if (typeof item === 'number') result[key] = (typeof result[key] === 'number' ? result[key] : 0) + item
    else if (item && typeof item === 'object' && !Array.isArray(item)) result[key] = addUsage(result[key], item)
  }
  return result
}

export const createResponses = (provider, files) => {
  const run = async ({ token, model, input, signal, accountId, workspaceId, chatReader, filesEnabled, toolsEnabled = true, spawn, childMode, instructions = null, reasoningEffort = null, onDelta, onText, onState, onTool, onProgress }) => {
    const integration = integrationFor(model)
    const providerName = integration?.label ?? 'OpenAI'
    const turn = await createTurnTools({ files, accountId, workspaceId, chatReader, filesEnabled, toolsEnabled, instructions, spawn, childMode, signal })
    const activity = []
    const rounds = []
    const seenCalls = new Set()
    const contextOutput = []
    const requestContext = {
      model,
      reasoning: reasoningEffort ? { effort: reasoningEffort } : null,
      mode: 'replay',
      previous_response_id: null,
      instructions: turn.instructions,
      tools: turn.localTools,
      files_enabled: filesEnabled
    }
    let usage = null
    let raw = null
    let status = 'interrupted'
    let continuedEmptyResponse = false
    const snapshot = () => ({
      ...raw,
      ...(Array.isArray(raw?.tools) ? { tools: turn.localTools } : {}),
      ...(Array.isArray(raw?.output) ? { output: raw.output.map(turn.historyItem) } : {}),
      request_context: requestContext,
      context_output: contextOutput,
      tool_activity: activity,
      tool_rounds: rounds
    })
    const update = async () => onState({ raw: snapshot(), usage, status })

    try {
      for (const round of Array.from({ length: turn.roundLimit + 1 }, (_, index) => index)) {
        signal.throwIfAborted()
        status = 'interrupted'
        let terminal
        let roundText = ''
        if (Buffer.byteLength(JSON.stringify(input)) > INPUT_LIMIT) throw failure(502, 'The response context limit was reached, including replayed attachments. Start a new chat with less content.', 'tool_context_limit')
        const options = {
          store: false,
          ...(requestContext.instructions !== null ? { instructions: requestContext.instructions } : {}),
          ...(!integration || reasoningEffort ? { include: ['reasoning.encrypted_content'] } : {})
        }
        if (toolsEnabled) {
          options.tools = turn.tools
          options.parallel_tool_calls = false
          if (continuedEmptyResponse || round === turn.roundLimit || seenCalls.size >= turn.callLimit) options.tool_choice = 'none'
        }
        if (requestContext.reasoning) options.reasoning = { ...requestContext.reasoning }
        const body = await provider.open(token, requestContext.model, input, signal, options)
        await provider.consume(body, async (type, event) => {
          signal.throwIfAborted()
          if (type === 'response.output_text.delta' && typeof event.delta === 'string') {
            roundText += event.delta
            await onDelta(event.delta)
          } else if (type === 'response.output_item.added' || (typeof type === 'string' && type.endsWith('.delta') && event.delta)) {
            onProgress?.()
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
            if (event.response?.status !== 'completed' || !Array.isArray(event.response.output)) throw failure(502, `${providerName} did not confirm a completed response`, 'stream_interrupted')
            terminal = event.response
            await update()
            return true
          }
          if (type === 'response.incomplete') {
            status = 'incomplete'
            throw failure(502, `${providerName} returned an incomplete response.`, event.response?.incomplete_details?.reason || 'response_incomplete')
          }
          if (type === 'response.failed' || type === 'error') {
            status = 'failed'
            throw providerFailure(event, 502, `${providerName} could not complete this response.`, providerName)
          }
          return false
        })
        signal.throwIfAborted()
        contextOutput.push(...terminal.output.map(turn.historyItem))
        const calls = terminal.output.filter(item => item.type === 'function_call')
        if (!calls.length) {
          if (!roundText.trim()) {
            if (continuedEmptyResponse || round === turn.roundLimit) {
              status = 'failed'
              throw failure(502, `${providerName} returned no visible reply. Review any tool activity before retrying.`, 'empty_response')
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
        if (!toolsEnabled) throw failure(502, `${providerName} returned a tool call for a model without tools.`, 'invalid_tool_call')
        if (continuedEmptyResponse || round === turn.roundLimit || seenCalls.size + calls.length > turn.callLimit) throw failure(502, 'The tool call limit was reached. Send another message to continue.', 'tool_call_limit')
        for (const call of calls) {
          if (!call.call_id || typeof call.call_id !== 'string' || seenCalls.has(call.call_id) || typeof call.name !== 'string' || typeof call.arguments !== 'string' || (call.status && call.status !== 'completed')) throw failure(502, `${providerName} returned an invalid or duplicate tool call`, 'invalid_tool_call')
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
            ...(turn.isWorkspaceTool(call.name) ? {} : toolArguments(args)),
            status: 'running'
          }
          activity.push(item)
          await update()
          await onTool(item)
          const result = await turn.execute({ name: call.name, callId: call.call_id, args, signal })
          item.status = result.ok ? 'completed' : 'failed'
          item.result = toolResultMetadata(result)
          await update()
          await onTool(item)
          const output = { type: 'function_call_output', call_id: call.call_id, output: toolHistoryOutput(result) }
          input.push(result.workspaceMcp ? { ...output, output: workspaceOutput(result.workspaceMcp) } : output)
          contextOutput.push(output)
        }
        if (roundText) await onDelta('\n\n')
      }
    } catch (error) {
      for (const item of activity) {
        if (item.status !== 'running') continue
        item.status = 'interrupted'
        item.result = { ok: false, error: interruptionMessage(item) }
        await onTool(item).catch(() => {})
      }
      await update()
      throw error
    }
  }
  return { run }
}
