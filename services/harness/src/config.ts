import path = require('node:path')
import os = require('node:os')
import fs = require('node:fs')
import './usage/config'

const HARNESS_DB_PATH = process.env.HARNESS_DB_PATH
const HARNESS_MEMORY_URL = process.env.HARNESS_MEMORY_URL
const HARNESS_MEMORY_TIMEOUT_MS = process.env.HARNESS_MEMORY_TIMEOUT_MS
const HARNESS_MCP_URL = process.env.HARNESS_MCP_URL
const HARNESS_FAL_MCP_URL = process.env.HARNESS_FAL_MCP_URL
const HARNESS_WORKSPACE_PARENT = process.env.HARNESS_WORKSPACE_PARENT

// Expand a leading `~` to the current user's home dir. Env-dir files are
// exported verbatim, so `~` would otherwise stay literal.
const expandHome = (raw: string): string => {
  if (raw === '~') return os.homedir()
  if (raw.startsWith('~/')) return path.join(os.homedir(), raw.slice(2))
  return raw
}

const resolveWriteDir = () => {
  const raw = process.env.HARNESS_WRITE_DIR || '~/.harness'
  return path.resolve(process.cwd(), expandHome(raw))
}

// Machine-local default work dir. Relative work dirs resolve against it; any
// dir under the home dir is allowed.
const resolveWorkBase = () => {
  const raw = process.env.HARNESS_BASE_PATH || os.homedir()
  return path.resolve(expandHome(raw))
}

// ChatGPT.app on macOS ships the CLI under Resources; the Linux desktop
// bundle puts the same binary at a fixed path outside PATH.
const codexBinFallbacks = (): string[] => {
  if (process.platform === 'linux') return ['/usr/lib/chatgpt/resources/codex']
  if (process.platform !== 'darwin') return []
  const relative = path.join('Contents', 'Resources', 'codex-cli', 'bin', 'codex')
  return [
    path.join('/Applications/ChatGPT.app', relative),
    path.join(os.homedir(), 'Applications', 'ChatGPT.app', relative),
  ]
}

const resolveBin = (envName: string, name: string, fallbacks: string[] = [], preferred: string[] = []): string => {
  const explicit = (process.env[envName] || '').trim()
  if (explicit) return expandHome(explicit)
  const executable = process.platform === 'win32' ? `${name}.exe` : name
  const candidates = (process.env.PATH || '').split(path.delimiter)
    .filter(Boolean).map((dir) => path.resolve(dir, executable))
  candidates.unshift(...preferred)
  candidates.push(...fallbacks)
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK)
      if (fs.statSync(candidate).isFile()) return candidate
    } catch {
      // Continue discovery; explicit overrides above never silently fall back.
    }
  }
  return executable
}

const positiveInteger = (raw: string | undefined, fallback: number, name: string): number => {
  const value = raw ? Number(raw) : fallback
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`)
  return value
}
const port = positiveInteger(process.env.PORT, 6000, 'PORT')
if (port > 65535) throw new Error('PORT must be at most 65535')

interface HarnessConfiguration {
  writeDir: string
  workBase: string
  workspaceParent: string
  dbPath: string
  cursorApiKey: string
  codexBin: string
  grokBin: string
  claudeBin: string | null
  codexHome: string | null
  codexSystemPromptFile: string | null
  codexApiKey: string | null
  codexRequestTelemetry: boolean
  host: string
  port: number
  categorizerUrl: string | null
  analyticsUrl: string | null
  spellcheckUrl: string | null
  spellcheckTimeoutMs: number
  memoryMcpUrl: string | null
  memoryUrl: string | null
  memorySearch: boolean
  memoryTimeoutMs: number
  devIdMcpUrl: string | null
  harnessMcpUrl: string | null
  falMcpUrl: string | null
  publicUrl: string
}

const writeDir = resolveWriteDir()
const codexSystemPromptFile = process.env.HARNESS_CODEX_SYSTEM_PROMPT_FILE?.trim()

const config: HarnessConfiguration = {
  writeDir,
  workBase: resolveWorkBase(),
  workspaceParent: path.resolve(expandHome(HARNESS_WORKSPACE_PARENT || os.homedir())),
  // Resolved from the source tree so daemons spawned with another cwd share it.
  dbPath: HARNESS_DB_PATH
    ? path.resolve(expandHome(HARNESS_DB_PATH))
    : path.resolve(__dirname, '..', '..', '..', 'db', 'harness', 'harness.sqlite'),
  cursorApiKey: (process.env.CURSOR_API_KEY || '').trim(),
  // Prefer the service-local CLI after an explicit override, before PATH and desktop bundles.
  codexBin: resolveBin('HARNESS_CODEX_BIN', 'codex', codexBinFallbacks(), [
    path.resolve(__dirname, '..', 'node_modules', '@openai', 'codex', 'bin', 'codex.js'),
  ]),
  grokBin: resolveBin('HARNESS_GROK_BIN', 'grok', [path.join(os.homedir(), '.local', 'bin', 'grok')]),
  // Unset uses the Claude Code binary bundled with the Agent SDK, which matches its protocol version.
  claudeBin: (process.env.HARNESS_CLAUDE_BIN || '').trim() ? expandHome(process.env.HARNESS_CLAUDE_BIN.trim()) : null,
  codexHome: process.env.HARNESS_CODEX_HOME ? path.resolve(expandHome(process.env.HARNESS_CODEX_HOME)) : null,
  codexSystemPromptFile: codexSystemPromptFile ? path.resolve(writeDir, expandHome(codexSystemPromptFile)) : null,
  codexApiKey: (process.env.HARNESS_CODEX_API_KEY || '').trim(),
  // Opt this harness's app-server processes into local request evidence export.
  // Uses the existing API via publicUrl/nginx; no separate listener or port.
  codexRequestTelemetry: process.env.HARNESS_CODEX_REQUEST_TELEMETRY !== '0',
  host: process.env.HOST || '0.0.0.0',
  port,
  // Unset disables automatic chat naming.
  categorizerUrl: (process.env.HARNESS_CATEGORIZER_URL || '').trim().replace(/\/+$/, '') || null,
  // Unset disables analytics (tool-stats and run notifications).
  analyticsUrl: (process.env.HARNESS_ANALYTICS_URL || '').trim().replace(/\/+$/, '') || null,
  // Spellcheck base URL. Unset disables spellchecking.
  spellcheckUrl: (process.env.HARNESS_SPELLCHECK_URL || '').trim().replace(/\/+$/, '') || null,
  spellcheckTimeoutMs: positiveInteger(process.env.HARNESS_SPELLCHECK_TIMEOUT_MS, 20000, 'HARNESS_SPELLCHECK_TIMEOUT_MS'),
  // mcp-memory base URL. Unset disables the create_memory tool.
  memoryMcpUrl: (process.env.HARNESS_MEMORY_MCP_URL || '').trim().replace(/\/+$/, '') || null,
  // Memory service base URL. Unset disables both memory writes and retrieval.
  // Writes come from the session summarizer and follow the Briefing agents setting.
  memoryUrl: (HARNESS_MEMORY_URL || '').trim().replace(/\/+$/, '') || null,
  // Memory search for queued messages. Off until written memories are validated.
  memorySearch: process.env.HARNESS_MEMORY_SEARCH === '1',
  memoryTimeoutMs: positiveInteger(HARNESS_MEMORY_TIMEOUT_MS, 75000, 'HARNESS_MEMORY_TIMEOUT_MS'),
  // mcpdevid base URL. Unset disables dev id allocation on prompts that ask for dev ids.
  devIdMcpUrl: (process.env.HARNESS_DEVID_MCP_URL || '').trim().replace(/\/+$/, '') || null,
  harnessMcpUrl: (HARNESS_MCP_URL || '').trim().replace(/\/+$/, '') || null,
  // An empty override disables the local fal MCP registration.
  falMcpUrl: (HARNESS_FAL_MCP_URL ?? 'http://localhost:6022/mcp').trim().replace(/\/+$/, '') || null,
  // Callbacks and MCP use nginx: Node fetch blocks the backend's port 6000.
  publicUrl: (process.env.HARNESS_PUBLIC_URL || '').trim().replace(/\/+$/, '') || 'http://localhost:6060',
}

export = config
