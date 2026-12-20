const fs = require('fs/promises')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const config = require('../config')
const { loadSdk } = require('./providers/claude')
const { killTree } = require('../harness/processTree')

const ENV = process.env
const MAX_OUTPUT_BYTES = 1024 * 1024
const unsupported = {
  cursor: 'Cursor SDK cannot replace its agent system prompt with caller-only instructions',
  codex: 'Codex app-server integration cannot disable every built-in tool for an isolated text query',
  grok: 'Grok ACP integration cannot disable its agent prompt, ambient context, and every built-in tool',
  google: 'Google via Antigravity CLI does not support isolated text queries',
}

const failure = (status, message) => Object.assign(new Error(message), { status })

const prepare = ({ provider, model, messages, max_new_tokens }) => {
  if (Object.hasOwn(unsupported, provider)) throw failure(501, `${unsupported[provider]}. Bare-text generation is unavailable.`)
  if (provider !== 'claude') throw failure(400, `Unknown provider: ${provider}`)
  const user = messages.at(-1)
  if (user?.role !== 'user' || messages.slice(0, -1).some(message => message.role !== 'system')) {
    throw failure(422, 'Claude bare-text queries require leading system messages followed by exactly one user message. Supplied conversation history is not supported by this SDK.')
  }
  return { model, prompt: user.content, system: messages.slice(0, -1).map(message => message.content), maxTokens: max_new_tokens }
}

// Keep the existing login and provider credentials, without inheriting session,
// prompt, plugin, or tool configuration from the service's environment.
const environment = maxTokens => ({
  ...Object.fromEntries(Object.entries(ENV).filter(([key]) =>
    (process.platform === 'win32' && /^(PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|USERPROFILE|USERNAME|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMFILES|PROGRAMFILES\(X86\))$/i.test(key)) ||
    /^(PATH|HOME|USER|LOGNAME|TMPDIR|TMP|TEMP|SYSTEMROOT|SystemRoot|WINDIR|COMSPEC|PATHEXT|LANG|LC_ALL|XDG_CONFIG_HOME|XDG_CACHE_HOME|SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|https?_proxy|all_proxy|no_proxy|ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_BASE_URL|CLAUDE_CONFIG_DIR|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CODE_USE_BEDROCK|CLAUDE_CODE_USE_VERTEX|CLAUDE_CODE_USE_FOUNDRY)$/.test(key) ||
    /^(AWS_|GOOGLE_|AZURE_|ANTHROPIC_(BEDROCK|VERTEX|FOUNDRY)_)/.test(key))),
  CLAUDE_AGENT_SDK_CLIENT_APP: 'harness/0.1.0',
  CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(maxTokens),
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
  CLAUDE_CODE_MAX_RETRIES: '0',
  DISABLE_AUTO_COMPACT: '1',
  DISABLE_AUTOUPDATER: '1',
  DISABLE_NONESSENTIAL_TRAFFIC: '1',
})

const generate = async ({ model, prompt, system, maxTokens }, controller) => {
  const { signal } = controller
  let directory = null
  let stream = null
  let child = null
  let exited = Promise.resolve()
  let killTimer = null
  let stopping = false

  const kill = signalName => {
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
    try {
      killTree(child.pid, signalName)
    } catch (err) {
      if (err.code !== 'ESRCH') throw err
    }
  }

  const stop = () => {
    if (stopping) return
    stopping = true
    try { stream?.close() } catch { /* The SDK may already have closed its transport. */ }
    kill('SIGTERM')
    killTimer = setTimeout(() => kill('SIGKILL'), 1000)
  }

  const spawnProcess = options => {
    signal.throwIfAborted()
    child = spawn(options.command, options.args, {
      cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32', windowsHide: true,
    })
    child.stderr.resume()
    exited = new Promise(resolve => {
      child.once('close', resolve)
      child.once('error', resolve)
    })
    return child
  }

  signal.addEventListener('abort', stop, { once: true })
  try {
    signal.throwIfAborted()
    const sdk = await loadSdk()
    signal.throwIfAborted()
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'harness-run-'))
    signal.throwIfAborted()
    // Managed context cannot be removed through settingSources. Refuse it
    // instead of silently running a request with additional instructions.
    if (typeof sdk.resolveSettings !== 'function') throw failure(501, 'Claude SDK cannot establish bare-text settings isolation')
    const settings = await sdk.resolveSettings({ cwd: directory, settingSources: [] })
    signal.throwIfAborted()
    if (settings.machinePolicy?.didNotLoad !== false ||
      settings.sources.some(source => source.source === 'managed' && Object.keys(source.settings).length)) {
      throw failure(501, 'Claude managed settings prevent guaranteed bare-text isolation')
    }
    stream = sdk.query({ prompt, options: {
      ...(config.claudeBin ? { pathToClaudeCodeExecutable: config.claudeBin } : {}),
      model,
      cwd: directory,
      env: environment(maxTokens),
      abortController: controller,
      spawnClaudeCodeProcess: spawnProcess,
      systemPrompt: { type: 'custom', prompt: system.length ? system : '', snapshot: false },
      persistSession: false,
      settingSources: [],
      tools: [],
      allowedTools: [],
      mcpServers: {},
      strictMcpConfig: true,
      skills: [],
      plugins: [],
      agents: {},
      hooks: {},
      extraArgs: { 'disable-slash-commands': null },
      settings: { disableAllHooks: true, autoMemoryEnabled: false, autoDreamEnabled: false,
        autoCompactEnabled: false, claudeMdExcludes: ['**'] },
      permissionMode: 'dontAsk',
      canUseTool: async () => ({ behavior: 'deny', message: 'Tools are disabled', interrupt: true }),
      thinking: { type: 'disabled' },
      maxTurns: 1,
      promptSuggestions: false,
      agentProgressSummaries: false,
    } })
    let outputBytes = 0
    for await (const message of stream) {
      signal.throwIfAborted()
      if (message.type === 'assistant') {
        if (message.error) throw failure(502, `Claude generation failed: ${message.error}`)
        for (const block of message.message?.content || []) {
          if (block.type === 'tool_use' || block.type === 'server_tool_use') throw failure(502, 'Claude attempted a tool call in bare-text mode')
          if (block.type === 'text') outputBytes += Buffer.byteLength(block.text || '')
        }
        if (outputBytes > MAX_OUTPUT_BYTES) throw failure(502, 'Claude output exceeded the 1 MiB limit')
      }
      if (message.type !== 'result') continue
      if (message.is_error || message.subtype !== 'success') throw failure(502, `Claude generation failed: ${message.subtype || 'unknown error'}`)
      if (typeof message.result !== 'string') throw failure(502, 'Claude returned no text result')
      if (Buffer.byteLength(message.result) > MAX_OUTPUT_BYTES) throw failure(502, 'Claude output exceeded the 1 MiB limit')
      return message.result
    }
    throw failure(502, 'Claude ended without a text result')
  } finally {
    signal.removeEventListener('abort', stop)
    stop()
    await exited
    clearTimeout(killTimer)
    if (directory) await fs.rm(directory, { recursive: true, force: true })
  }
}

module.exports = { prepare, generate, failure }
