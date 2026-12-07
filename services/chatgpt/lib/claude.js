import { randomUUID, createHash } from 'node:crypto'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileTools, fileInstructions } from './files.js'
import { web, webTools, webInstructions } from './web.js'
import { chatTools, chatInstructions } from './chats.js'
import { createClaudeAccounts } from './claude-accounts.js'
import { createClaudeModels } from './claude-models.js'
import { createClaudeBridge } from './claude-bridge.js'
import { claudeError, runClaudeProcess } from './claude-process.js'
import { prepareClaudeInput, claudeReplayInstructions, claudeAssistantOutput, claudeToolName } from './claude-history.js'

const normalizeUsage = value => {
  if (!value || typeof value !== 'object') return null
  const number = key => Number.isSafeInteger(value[key]) && value[key] >= 0 ? value[key] : 0
  const cached = number('cache_read_input_tokens')
  const created = number('cache_creation_input_tokens')
  const input = number('input_tokens') + cached + created
  const output = number('output_tokens')
  return { input_tokens: input, output_tokens: output, total_tokens: input + output, input_tokens_details: { cached_tokens: cached, cache_creation_tokens: created } }
}

const signature = (name, args) => {
  // App tools have flat arguments. Sort keys to match MCP input to stream output
  // without depending on property order or the timing of the two transports.
  const entries = Object.keys(args || {}).sort().map(key => [key, args[key]])
  return createHash('sha256').update(JSON.stringify([name, entries])).digest('hex')
}

export const createClaude = ({ config, files }) => {
  const accounts = createClaudeAccounts({ stateDir: config.stateDir })
  const catalog = createClaudeModels()
  const disconnecting = new Set()
  const running = new Map()
  const status = async accountId => {
    const connection = (await accounts.inspect(accountId)).status
    if (!connection.connected) catalog.clear(accountId)
    return disconnecting.has(accountId) ? { ...connection, connected: false } : connection
  }
  const disconnect = async (accountId, beforeDisconnect = async () => {}) => {
    if (disconnecting.has(accountId)) throw claudeError('Claude is already disconnecting.', 'claude_disconnecting', 409)
    disconnecting.add(accountId)
    catalog.clear(accountId)
    try {
      for (const controller of running.get(accountId) || []) controller.abort()
      await beforeDisconnect()
      await accounts.disconnect(accountId)
    } finally {
      disconnecting.delete(accountId)
    }
  }
  const models = async accountId => {
    const connection = await accounts.inspect(accountId)
    if (!connection.status.connected || disconnecting.has(accountId)) {
      catalog.clear(accountId)
      return []
    }
    return catalog.models(accountId, connection.account)
  }
  const modelMetadata = catalog.modelMetadata
  const loginInstructions = async accountId => (await accounts.prepare(accountId)).login

  const run = async ({ model, input, signal, accountId, workspaceId = null, chatReader, filesEnabled = false, instructions = null, reasoningEffort = null, onDelta, onText, onState, onTool }) => {
    if (disconnecting.has(accountId)) throw claudeError('Claude is disconnecting.', 'claude_disconnecting', 409)
    if (typeof model !== 'string' || !model.startsWith('claude:')) throw claudeError('Choose an available Claude model', 'claude_invalid_model', 400)
    if (reasoningEffort && !['low', 'medium', 'high', 'xhigh'].includes(reasoningEffort)) throw claudeError('Choose a supported Claude reasoning effort', 'claude_invalid_effort', 400)
    if (instructions !== null && typeof instructions !== 'string') throw claudeError('Claude instructions must be text', 'invalid_input', 400)
    if (Buffer.byteLength(instructions || '') > 131072) throw claudeError('Claude instructions exceed 128 KiB', 'input_too_large', 413)
    // Validate all history and attachments before authentication probes or tools.
    const payload = prepareClaudeInput(input)
    if (signal?.aborted) throw claudeError('Claude request cancelled', 'aborted', 499)
    const controller = new AbortController()
    if (!running.has(accountId)) running.set(accountId, new Set())
    running.get(accountId).add(controller)
    const abort = () => controller.abort()
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    const runId = `claude_${randomUUID()}`
    const definitions = [...(filesEnabled ? fileTools : []), ...webTools, ...chatTools]
    const allowed = new Set(definitions.map(tool => tool.name))
    const sharedInstructions = [filesEnabled ? fileInstructions : null, webInstructions, chatInstructions].filter(Boolean).reduce((value, instruction) => value.includes(instruction) ? value : [value, instruction].filter(Boolean).join('\n\n'), instructions ?? '')
    const currentInstructions = [claudeReplayInstructions, sharedInstructions].filter(Boolean).join('\n\n')
    const requestContext = {
      model,
      reasoning: reasoningEffort ? { effort: reasoningEffort } : null,
      mode: 'replay',
      previous_response_id: null,
      instructions: sharedInstructions,
      files_enabled: Boolean(filesEnabled),
      tools: definitions
    }
    const contextOutput = []
    const activity = []
    const rounds = []
    const records = []
    const nativeCalls = new Map()
    const seenAssistant = new Set()
    const textByMessage = new Map()
    const outputByMessage = new Map()
    let currentMessageId = null
    let lastTextMessageId = null
    let visibleText = ''
    let usage = null
    let state = 'interrupted'
    let terminal = null
    let bridge
    let directory
    let session
    let snapshotQueue = Promise.resolve()
    const update = () => {
      const snapshot = structuredClone({
        raw: { id: runId, object: 'response', model, status: state, output: contextOutput, usage, request_context: requestContext, context_output: contextOutput, tool_activity: activity, tool_rounds: rounds },
        usage,
        status: state
      })
      const next = snapshotQueue.then(() => onState?.(snapshot))
      snapshotQueue = next.catch(() => {})
      return next
    }
    const notifyTool = async record => {
      await update()
      await onTool?.(structuredClone(record.item))
    }
    const appendText = async (id, text) => {
      if (!text) return
      if (lastTextMessageId && lastTextMessageId !== id && visibleText) {
        await onDelta?.('\n\n')
        visibleText += '\n\n'
      }
      lastTextMessageId = id
      textByMessage.set(id, (textByMessage.get(id) || '') + text)
      visibleText += text
      await onDelta?.(text)
    }
    const completeText = async (id, text) => {
      if (!text) return
      const previous = textByMessage.get(id) || ''
      if (text.startsWith(previous)) await appendText(id, text.slice(previous.length))
      else if (text !== previous) {
        if (lastTextMessageId !== id) throw claudeError('Claude returned out-of-order text', 'claude_protocol_error')
        if (onText) await onText(text, previous.length)
        else throw claudeError('Claude text correction requires an onText callback', 'claude_protocol_error')
        visibleText = visibleText.slice(0, visibleText.length - previous.length) + text
        textByMessage.set(id, text)
      }
    }
    const saveMessage = (id, text) => {
      if (!text) return
      let item = outputByMessage.get(id)
      if (!item) {
        item = { type: 'message', role: 'assistant', content: [] }
        outputByMessage.set(id, item)
        contextOutput.push(item)
      }
      item.content = [{ type: 'output_text', text, annotations: [] }]
    }
    const callRecord = (name, args, nativeId = null) => {
      if (!allowed.has(name)) throw claudeError('Claude requested a tool outside the app allowlist', 'claude_tool_not_allowed')
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw claudeError('Claude returned invalid tool arguments', 'claude_protocol_error')
      if (nativeId && nativeCalls.has(nativeId)) return nativeCalls.get(nativeId)
      const key = signature(name, args)
      let record = records.find(item => item.key === key && (nativeId ? !item.nativeId : !item.started && !item.result))
      if (!record) {
        if (records.length >= 32) throw claudeError('Claude tool call limit reached', 'tool_call_limit')
        const callId = `claude_call_${randomUUID()}`
        const call = { type: 'function_call', call_id: callId, name, arguments: JSON.stringify(args) }
        const item = {
          call_id: callId,
          name,
          path: typeof args.path === 'string' ? args.path.slice(0, 1024) : null,
          ...(typeof args.url === 'string' ? { url: args.url.slice(0, 8192) } : {}),
          ...(typeof args.query === 'string' ? { query: args.query.slice(0, 1024) } : {}),
          ...(typeof args.mode === 'string' ? { mode: args.mode.slice(0, 20) } : {}),
          status: 'running'
        }
        record = { key, call, item, started: false, nativeId, result: null }
        records.push(record)
        activity.push(item)
        contextOutput.push(call)
      }
      if (nativeId) {
        record.nativeId = nativeId
        nativeCalls.set(nativeId, record)
      }
      return record
    }
    const saveResult = async (record, result, interrupted = false) => {
      if (record.result) return
      record.result = { type: 'function_call_output', call_id: record.call.call_id, output: JSON.stringify(result) }
      contextOutput.push(record.result)
      const { content, ...metadata } = result
      record.item.status = interrupted ? 'interrupted' : result.ok ? 'completed' : 'failed'
      record.item.result = metadata
      await notifyTool(record)
    }
    const execute = async (name, args) => {
      const record = callRecord(name, args)
      record.started = true
      await notifyTool(record)
      try {
        controller.signal.throwIfAborted()
        const result = name === 'read_chat' ? await chatReader.execute(args, controller.signal)
          : name === 'fetch' ? await web.execute(name, args, controller.signal)
            : await session.execute(name, args, controller.signal)
        await saveResult(record, result)
        return result
      } catch (error) {
        const interrupted = controller.signal.aborted
        const result = { ok: false, error: interrupted ? 'The operation was interrupted. Read the file before retrying a write.' : 'The scoped tool could not complete this operation.' }
        await saveResult(record, result, interrupted)
        if (interrupted) throw claudeError('Claude request cancelled', 'aborted', 499)
        return result
      }
    }
    const onMessage = async event => {
      controller.signal.throwIfAborted()
      if (event.parent_tool_use_id) throw claudeError('Nested Claude agents are not available', 'claude_tool_not_allowed')
      if (event.type === 'system' && event.subtype === 'init') {
        const advertised = event.tools || []
        if (!Array.isArray(advertised) || advertised.some(name => !allowed.has(claudeToolName(name)))) throw claudeError('Claude loaded tools outside the app allowlist', 'claude_tool_not_allowed')
        return
      }
      if (event.type === 'control_request') throw claudeError('Claude requested interactive permission for an unavailable action', 'claude_permission_denied')
      if (event.type === 'stream_event') {
        const partial = event.event
        if (partial?.type === 'message_start') {
          currentMessageId = partial.message?.id || `claude_message_${randomUUID()}`
          textByMessage.set(currentMessageId, '')
        }
        if (partial?.type === 'content_block_delta' && partial.delta?.type === 'text_delta') {
          if (!currentMessageId || typeof partial.delta.text !== 'string') throw claudeError('Claude returned an invalid text delta', 'claude_protocol_error')
          await appendText(currentMessageId, partial.delta.text)
        }
        return
      }
      if (event.type === 'assistant') {
        const message = event.message
        if (!Array.isArray(message?.content)) throw claudeError('Claude returned an invalid assistant message', 'claude_protocol_error')
        const id = message.id || currentMessageId || `claude_message_${randomUUID()}`
        const fingerprint = createHash('sha256').update(JSON.stringify([id, message.content])).digest('hex')
        if (seenAssistant.has(fingerprint)) return
        if (seenAssistant.size >= 512) throw claudeError('Claude message limit reached', 'claude_output_limit')
        seenAssistant.add(fingerprint)
        const output = claudeAssistantOutput(message)
        const finalText = output.filter(item => item.type === 'message').flatMap(item => item.content).map(item => item.text).join('')
        await completeText(id, finalText)
        saveMessage(id, textByMessage.get(id))
        for (const item of output) {
          if (item.type === 'function_call') {
            if (typeof item.call_id !== 'string' || !item.call_id) throw claudeError('Claude returned an invalid tool call', 'claude_protocol_error')
            callRecord(item.name, JSON.parse(item.arguments), item.call_id)
          }
        }
        await update()
        return
      }
      if (event.type === 'user') {
        for (const part of Array.isArray(event.message?.content) ? event.message.content : []) {
          if (part.type !== 'tool_result') continue
          const record = nativeCalls.get(part.tool_use_id)
          if (!record || record.result || record.started) continue
          // Only the bridge's own results are trusted. A CLI-side result with no
          // bridge execution is a permission denial or protocol failure.
          await saveResult(record, { ok: false, error: 'Claude did not execute this app tool.' })
        }
        return
      }
      if (event.type === 'result') {
        if (terminal) throw claudeError('Claude returned more than one terminal result', 'claude_protocol_error')
        terminal = { subtype: event.subtype, isError: Boolean(event.is_error), denied: Array.isArray(event.permission_denials) && event.permission_denials.length > 0 }
        usage = normalizeUsage(event.usage)
        if (!terminal.isError && terminal.subtype === 'success' && typeof event.result === 'string' && event.result.trim()) {
          const id = lastTextMessageId || `claude_message_${randomUUID()}`
          await completeText(id, event.result)
          saveMessage(id, textByMessage.get(id))
        }
        return
      }
      if (event.type === 'error') throw claudeError('Claude could not complete this response', 'claude_response_failed')
    }

    try {
      const connection = await accounts.inspect(accountId, controller.signal)
      if (!connection.status.installed) throw claudeError('Install the native Claude CLI before using Claude', 'claude_not_installed', 503)
      if (!connection.status.connected) throw claudeError('Connect your personal Claude subscription in Settings using the native login command', 'claude_not_connected', 401)
      const selectedModel = (await catalog.models(accountId, connection.account)).find(item => item.id === model)
      if (!selectedModel) throw claudeError('Choose an available Claude model', 'claude_invalid_model', 400)
      if (selectedModel.supports_reasoning_effort && reasoningEffort && !selectedModel.reasoning_efforts.includes(reasoningEffort)) throw claudeError('Choose a supported Claude reasoning effort', 'claude_invalid_effort', 400)
      const effectiveEffort = selectedModel.supports_reasoning_effort ? reasoningEffort : null
      requestContext.reasoning = effectiveEffort ? { effort: effectiveEffort } : null
      controller.signal.throwIfAborted()
      session = filesEnabled ? files.createSession(accountId, workspaceId) : null
      directory = await mkdtemp(path.join(connection.account.cwd, 'turn-'))
      bridge = await createClaudeBridge({
        tools: definitions.map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.parameters })),
        execute,
        signal: controller.signal
      })
      const mcpPath = path.join(directory, 'mcp.json')
      const instructionsPath = path.join(directory, 'instructions.txt')
      await writeFile(mcpPath, JSON.stringify(bridge.config), { mode: 0o600, flag: 'wx' })
      await writeFile(instructionsPath, currentInstructions, { mode: 0o600, flag: 'wx' })
      const args = [
        ...connection.account.baseArgs,
        '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
        '--model', model.slice('claude:'.length),
        '--tools', '',
        '--strict-mcp-config', '--mcp-config', mcpPath,
        '--allowedTools', bridge.allowedTools.join(','),
        '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
        '--no-session-persistence', '--disable-slash-commands', '--no-chrome',
        '--max-turns', '30',
        '--system-prompt-file', instructionsPath,
        ...(effectiveEffort ? ['--effort', effectiveEffort] : [])
      ]
      await update()
      const result = await runClaudeProcess({ command: connection.account.command, env: connection.account.env, cwd: directory, args, input: payload, signal: controller.signal, onMessage })
      if (result.code !== 0 || !terminal) throw claudeError('Claude ended without a completed response. Check the native login and CLI version', 'claude_stream_interrupted')
      if (terminal.isError || terminal.subtype !== 'success' || terminal.denied) throw claudeError('Claude could not complete this response. Check tool activity and subscription limits before retrying', 'claude_response_failed')
      if (records.some(record => !record.result)) throw claudeError('Claude ended with an unfinished tool call', 'claude_stream_interrupted')
      if (!visibleText.trim()) throw claudeError('Claude returned no visible reply. Review tool activity before retrying', 'empty_response')
      state = 'completed'
      rounds.push({ id: runId, status: state, usage, completed_at: new Date().toISOString() })
      await update()
    } catch (error) {
      const cancelled = controller.signal.aborted || signal?.aborted
      controller.abort()
      state = cancelled ? 'interrupted' : 'failed'
      for (const record of records) {
        if (record.result) continue
        await saveResult(record, { ok: false, error: record.item.name === 'fetch' ? 'The web fetch was interrupted.' : 'The operation was interrupted. Read the file before retrying a write.' }, true).catch(() => {})
      }
      if (!rounds.length) rounds.push({ id: runId, status: state, usage, completed_at: new Date().toISOString() })
      await update().catch(() => {})
      throw cancelled ? claudeError('Claude request cancelled', 'aborted', 499) : error
    } finally {
      controller.abort()
      running.get(accountId)?.delete(controller)
      if (!running.get(accountId)?.size) running.delete(accountId)
      signal?.removeEventListener('abort', abort)
      await bridge?.close()
      if (directory) await rm(directory, { recursive: true, force: true })
    }
  }
  return { status, models, modelMetadata, run, loginInstructions, disconnect }
}
