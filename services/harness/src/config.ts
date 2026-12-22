import path = require('node:path')
import os = require('node:os')
import fs = require('node:fs')
import './usage/config'

const {
  HARNESS_WRITE_DIR, HARNESS_BASE_PATH, HARNESS_CODEX_BIN, HARNESS_GROK_BIN, HARNESS_GOOGLE_BIN, HARNESS_CLAUDE_BIN,
  HARNESS_CODEX_HOME, HARNESS_CODEX_SYSTEM_PROMPT_FILE, HARNESS_CODEX_API_KEY, HARNESS_CODEX_REQUEST_TELEMETRY,
  HARNESS_CATEGORIZER_URL, HARNESS_ANALYTICS_URL, HARNESS_SPELLCHECK_URL, HARNESS_SPELLCHECK_TIMEOUT_MS,
  HARNESS_MEMORY_MCP_URL, HARNESS_MEMORY_SEARCH, HARNESS_DEVID_MCP_URL, HARNESS_PUBLIC_URL,
  PATH, PORT, HOST, CURSOR_API_KEY,
} = process.env
const HARNESS_DB_PATH = process.env.HARNESS_DB_PATH
const HARNESS_MEMORY_URL = process.env.HARNESS_MEMORY_URL
const HARNESS_SUMMARY_PROVIDER = process.env.HARNESS_SUMMARY_PROVIDER
const HARNESS_MEMORY_TIMEOUT_MS = process.env.HARNESS_MEMORY_TIMEOUT_MS
const HARNESS_MCP_URL = process.env.HARNESS_MCP_URL
const HARNESS_FAL_MCP_URL = process.env.HARNESS_FAL_MCP_URL
const HARNESS_KANBAN_URL = process.env.HARNESS_KANBAN_URL
const HARNESS_WORKSPACE_PARENT = process.env.HARNESS_WORKSPACE_PARENT
const WINDOWS = process.platform === 'win32'

// Expand a leading `~` to the current user's home dir. Env-dir files are
// exported verbatim, so `~` would otherwise stay literal.
const expandHome = (raw: string): string => {
  if (raw === '~') return os.homedir()
  if (raw.startsWith('~/') || (WINDOWS && raw.startsWith('~\\'))) return path.join(os.homedir(), raw.slice(2))
  return raw
}

const resolveWriteDir = () => {
  const raw = HARNESS_WRITE_DIR || '~/.harness'
  return path.resolve(process.cwd(), expandHome(raw))
}

// Machine-local default work dir. Relative work dirs resolve against it; any
// dir under the home dir is allowed.
const resolveWorkBase = () => {
  const raw = HARNESS_BASE_PATH || os.homedir()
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

const explicitBin = (value: string): string => {
  const file = expandHome(WINDOWS ? value.replace(/^"(.+)"$/, '$1') : value)
  return WINDOWS && /[\\/]/.test(file) ? path.resolve(file) : file
}

const resolveBin = (override: string | undefined, name: string, fallbacks: string[] = [], preferred: string[] = []): string => {
  if (override?.trim()) return explicitBin(override.trim())
  const executable = WINDOWS ? `${name}.exe` : name
  const candidates = (PATH || '').split(path.delimiter)
    .map(dir => WINDOWS ? dir.trim().replace(/^"(.+)"$/, '$1') : dir)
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
const port = positiveInteger(PORT, 6000, 'PORT')
if (port > 65535) throw new Error('PORT must be at most 65535')
const summaryProvider = HARNESS_SUMMARY_PROVIDER?.trim() || 'agent'
if (summaryProvider !== 'agent' && summaryProvider !== 'runpod' && summaryProvider !== 'self-hosted') {
  throw new Error('HARNESS_SUMMARY_PROVIDER must be agent, runpod or self-hosted')
}

interface HarnessConfiguration {
  writeDir: string
  workBase: string
  workspaceParent: string
  dbPath: string
  cursorApiKey: string
  codexBin: string
  grokBin: string
  googleBin: string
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
  summaryProvider: 'agent' | 'runpod' | 'self-hosted'
  memorySearch: boolean
  memoryTimeoutMs: number
  devIdMcpUrl: string | null
  harnessMcpUrl: string | null
  falMcpUrl: string | null
  kanbanUrl: string
  publicUrl: string
}

const writeDir = resolveWriteDir()
const codexSystemPromptFile = HARNESS_CODEX_SYSTEM_PROMPT_FILE?.trim()
const codexPackage = path.resolve(__dirname, '..', 'node_modules', '@openai')
const localCodex = WINDOWS
  ? path.join(codexPackage, 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe')
  : path.join(codexPackage, 'codex', 'bin', 'codex.js')

const config: HarnessConfiguration = {
  writeDir,
  workBase: resolveWorkBase(),
  workspaceParent: path.resolve(expandHome(HARNESS_WORKSPACE_PARENT || os.homedir())),
  // Resolved from the source tree so daemons spawned with another cwd share it.
  dbPath: HARNESS_DB_PATH
    ? path.resolve(expandHome(HARNESS_DB_PATH))
    : path.resolve(__dirname, '..', '..', '..', 'db', 'harness', 'harness.sqlite'),
  cursorApiKey: (CURSOR_API_KEY || '').trim(),
  // Prefer the service-local CLI after an explicit override, before PATH and desktop bundles.
  codexBin: resolveBin(HARNESS_CODEX_BIN, 'codex', codexBinFallbacks(), [localCodex]),
  grokBin: resolveBin(HARNESS_GROK_BIN, 'grok', [path.join(os.homedir(), '.local', 'bin', WINDOWS ? 'grok.exe' : 'grok')]),
  googleBin: resolveBin(HARNESS_GOOGLE_BIN, 'agy', [path.join(os.homedir(), '.local', 'bin', WINDOWS ? 'agy.exe' : 'agy')]),
  // Unset uses the Claude Code binary bundled with the Agent SDK, which matches its protocol version.
  claudeBin: HARNESS_CLAUDE_BIN?.trim() ? explicitBin(HARNESS_CLAUDE_BIN.trim()) : null,
  codexHome: HARNESS_CODEX_HOME ? path.resolve(expandHome(HARNESS_CODEX_HOME)) : null,
  codexSystemPromptFile: codexSystemPromptFile ? path.resolve(writeDir, expandHome(codexSystemPromptFile)) : null,
  codexApiKey: (HARNESS_CODEX_API_KEY || '').trim(),
  // Opt this harness's app-server processes into local request evidence export.
  // Uses the existing API via publicUrl/nginx; no separate listener or port.
  codexRequestTelemetry: HARNESS_CODEX_REQUEST_TELEMETRY !== '0',
  host: HOST || '0.0.0.0',
  port,
  // Unset disables automatic chat naming.
  categorizerUrl: (HARNESS_CATEGORIZER_URL || '').trim().replace(/\/+$/, '') || null,
  // Unset disables analytics (tool-stats and run notifications).
  analyticsUrl: (HARNESS_ANALYTICS_URL || '').trim().replace(/\/+$/, '') || null,
  // Base URL for generation requests after local dictionary checks. Unset disables spellchecking.
  spellcheckUrl: (HARNESS_SPELLCHECK_URL || '').trim().replace(/\/+$/, '') || null,
  spellcheckTimeoutMs: positiveInteger(HARNESS_SPELLCHECK_TIMEOUT_MS, 20000, 'HARNESS_SPELLCHECK_TIMEOUT_MS'),
  // mcp-memory base URL. Unset disables the create_memory tool.
  memoryMcpUrl: (HARNESS_MEMORY_MCP_URL || '').trim().replace(/\/+$/, '') || null,
  // Memory service base URL. Unset disables both memory writes and retrieval.
  // Writes come from the session summarizer and follow the Briefing agents setting.
  memoryUrl: (HARNESS_MEMORY_URL || '').trim().replace(/\/+$/, '') || null,
  summaryProvider,
  // Memory search for queued messages. Off until written memories are validated.
  memorySearch: HARNESS_MEMORY_SEARCH === '1',
  memoryTimeoutMs: positiveInteger(HARNESS_MEMORY_TIMEOUT_MS, 75000, 'HARNESS_MEMORY_TIMEOUT_MS'),
  // mcpdevid base URL. Unset disables dev id allocation on prompts that ask for dev ids.
  devIdMcpUrl: (HARNESS_DEVID_MCP_URL || '').trim().replace(/\/+$/, '') || null,
  harnessMcpUrl: (HARNESS_MCP_URL || '').trim().replace(/\/+$/, '') || null,
  // An empty override disables the local fal MCP registration.
  falMcpUrl: (HARNESS_FAL_MCP_URL ?? 'http://localhost:6022/mcp').trim().replace(/\/+$/, '') || null,
  kanbanUrl: (HARNESS_KANBAN_URL || '').trim().replace(/\/+$/, '') || 'http://127.0.0.1:6011',
  // Callbacks and MCP use nginx: Node fetch blocks the backend's port 6000.
  publicUrl: (HARNESS_PUBLIC_URL || '').trim().replace(/\/+$/, '') || 'http://localhost:6060',
}

export = config
