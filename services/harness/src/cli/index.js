const fs = require('fs')
const { createDriver, listProviders } = require('../agents/driver')

const WINDOWS = process.platform === 'win32'
const USAGE = `${WINDOWS ? 'harness.exe' : 'harness'} <command> [options]

Commands:
  workspace create [--name n] [--cwd dir]                 Create a workspace
  workspace list                                          List workspaces
  workspace show <wid>                                    Show a workspace
  workspace modes <wid> [--surface s]                     List the workspace's allowed modes
                                                          Surfaces: session | kanban-epic | panel (default: all)
  session create --workspace <wid> [--provider p] [--model m]
                                                          Create a session in a workspace
                                                          Unspecified settings use external session defaults
  plan <sid> --prompt <text> [--detach]                   Run a plan-mode turn
  ask <sid> --prompt <text> [--detach]                    Ask a question without changing code
  run <sid> --prompt <text> [--mode agent|leader|plan|ask|token-waste|memory-extract|new-chat|<plugin-id>] [--detach]
                                                          Run a turn (prompt optional for token-waste/memory-extract/new-chat)
                                                          External plugin modes run detached
  token-waste <sid> [--prompt <focus>] [--provider p] [--model m] [--detach]
                                                          Spawn a new session to explain token usage and patterns
  memory <sid> [--prompt <focus>] [--provider p] [--model m] [--detach]
                                                          Spawn a new session to extract memories via mcp-memory
  runs [--mode mode]                                      List indexed runs, metrics, and transcript paths
  token-waste-runs                                        Alias for runs --mode token-waste
  new-chat <sid> [--prompt <focus>] [--provider p] [--model m] [--target-mode agent|leader|ask|plan] [--detach]
                                                          Select a summarizer and continue on the original provider and model
  decompose <sid> --prompt <text> [--plan-file path] [--detach]
                                                          Decompose a top-level plan
  resume <sid> [--prompt <text>] [--detach]               Resume a paused session
  pause <sid>                                              Cancel in-flight run, mark paused
  stop <sid>                                               Cancel in-flight run, mark stopped
  answer <sid> <qid> <json>                                Answer a pending question
  status <sid>                                             Show session status
  list [--workspace wid]                                   List sessions
  reindex                                                  Rebuild SQLite session and workspace relationship indexes from disk
  convert-groups                                           Resume historical Council, Vision and Epic conversion
  models [--provider p]                                    List provider models
  providers                                                List providers
  help | --help | -h                                       Show this help
  tool-stats [--since t] [--until t] [--bucket hour|day|week] [--by workspace|provider|model|session]
             [--workspace wid] [--session sid] [--provider p] [--tool name] [--top n] [--json]
                                                          Tool-call analytics (t: 2026-09-01 or 30m|24h|7d|4w)

Codex session options (with --provider codex):
  --reasoning-effort <effort>    Choose an effort returned by models --provider codex
  --sandbox <mode>               read-only | workspace-write | danger-full-access (default)
  --approval-policy <policy>     on-request | never (default)
  --web-search <mode>            disabled | cached (default) | live

${WINDOWS ? `Windows runtime: keep harness.exe, node.exe and the distribution folders together.
  HARNESS_ENV_DIR                Defaults to services\\harness\\env-dir beside the executable
                                Loads default, then ENV_USER, USER or USERNAME.
  HARNESS_DB_PATH                Path to a Sqitch-deployed Harness SQLite database

Codex runtime: the Windows distribution includes codex.exe. Use codex login or HARNESS_CODEX_API_KEY.
  HARNESS_CODEX_BIN              Optional path to another codex.exe` : `File locking: requires s6-setlock (s6), mkfifo, and cat on PATH.

Codex runtime: install the Codex CLI and run codex login before use.
  HARNESS_CODEX_BIN              Executable path (default: service-local CLI, PATH, then the ChatGPT desktop bundle)`}
  HARNESS_CODEX_HOME             Optional persistent Codex home; otherwise use CLI state
  HARNESS_CODEX_SYSTEM_PROMPT_FILE
                                Use this file as the Codex system prompt. Relative paths
                                start in HARNESS_WRITE_DIR (default ~/.harness).
  HARNESS_CODEX_API_KEY          Optional API key; uses write-dir/codex-api by default
                                Set HARNESS_CODEX_HOME to override that location.

Grok session options (with --provider grok):
  --reasoning-effort <effort>    low | medium | high | xhigh (per model; see models --provider grok)

Grok runtime: install the Grok CLI and run grok login before use.
  HARNESS_GROK_BIN               Executable path (default: PATH, then ~/.local/bin/grok${WINDOWS ? '.exe' : ''})

Google runtime (--provider google): install the Antigravity CLI and run agy login before use.
  HARNESS_GOOGLE_BIN             Executable path (default: PATH, then ~/.local/bin/agy${WINDOWS ? '.exe' : ''})

Claude session options (with --provider claude):
  --reasoning-effort <effort>    low | medium | high | xhigh | max (per model; see models --provider claude)
  --permission-mode <mode>       default (ask) | acceptEdits | auto | bypassPermissions (default)

Claude runtime: uses the Claude Agent SDK. Run claude login (or set ANTHROPIC_API_KEY) before use.
  HARNESS_CLAUDE_BIN             Optional Claude Code executable (default: binary bundled with the SDK)
`

// Minimal flag parser: collects --key value pairs and bare positionals.
const parseArgs = (argv) => {
  const positionals = []
  const flags = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token.startsWith('--')) {
      const key = token.slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) {
        flags[key] = true
      } else {
        flags[key] = next
        i += 1
      }
    } else {
      positionals.push(token)
    }
  }
  return { positionals, flags }
}

const print = (value) => {
  if (typeof value === 'string') process.stdout.write(`${value}\n`)
  else process.stdout.write(`${JSON.stringify(value, null, 2)}\n`)
}

const fail = (msg, code = 2) => {
  process.stderr.write(`${msg}\n`)
  process.exit(code)
}

const detach = (args, lock) => {
  if (!WINDOWS) return require('../harness/spawnRequest').requestSpawn(args, lock)
  try {
    return require('../harness/process').spawnLocal(args, lock)
  } finally { lock.release() }
}

// plan/run/resume share this driver. In foreground it runs the daemon inline;
// with --detach it re-spawns itself detached and prints the run id.
const handleTurn = async (action, sessionId, flags) => {
  if (!sessionId) return fail(`${action}: missing <sid>`)
  const config = require('../config')
  const Harness = require('../harness/Harness')
  const sessionStore = require('../store/sessionStore')
  const registry = require('../registry')
  const prompts = require('../prompts')
  const { sessionContext } = require('../prompt/context')
  const current = flags['run-id'] ? null : sessionStore.loadSession(sessionId, config.writeDir)
  if (current?.status === 'queued') return fail(`${action}: session is queued`)
  if (current && action !== 'plan' && !flags.mode) flags = { ...flags, mode: Harness.replyMode(current) }
  let entry
  let prepared
  if (!flags['run-id'] && current) {
    const mode = action === 'plan' ? 'plan' : flags.mode || 'agent'
    const workspace = registry.sessionWorkspace(current)
    const harness = workspace ? registry.makeHarnessApi(workspace, current) : null
    entry = registry.requireMode(workspace, mode, { harness, provider: current.provider })
    if (action === 'resume' && (entry.pipeline || entry.workflow)) {
      return handleWorkflow(sessionId, { ...flags, mode, resume: true })
    }
    if (action === 'resume' && entry.createRuntime) {
      return fail(`${mode} cannot resume as an ordinary turn; use the plugin's runtime operation`)
    }
    if (action !== 'resume' && (entry.pipeline || entry.workflow || entry.createRuntime || entry.launch ||
        (entry.kind === 'plugin' && entry.scope !== 'bundled'))) {
      return print(await Harness.run(sessionId, {
        mode, prompt: flags.prompt, provider: flags.provider, model: flags.model, targetMode: flags['target-mode'],
      }))
    }
    if (action !== 'resume' && entry.kind === 'plugin' && !Harness.repliesInPlace(current, entry)) {
      if (!harness) return fail(`${mode}: plugin modes need a workspace`)
      prepared = await Harness.preparePluginTurn(current, entry, harness, {
        mode, prompt: flags.prompt, provider: flags.provider, model: flags.model, targetMode: flags['target-mode'],
      })
      sessionId = prepared.session.id
      flags = { ...flags, prompt: prepared.prompt }
      if (sessionId !== current.id) print({ sessionId, sourceSessionId: current.id })
    }
  }
  const lock = require('../store/sessionLock').acquire(sessionId, config.writeDir)
  sessionStore.recoverSession(sessionId, config.writeDir, { excludeRunId: flags['run-id'] })
  const session = sessionStore.loadSession(sessionId, config.writeDir)
  if (!session) return fail(`${action}: session not found: ${sessionId}`)

  let run
  if (flags['run-id']) {
    run = sessionStore.loadRun(sessionId, flags['run-id'], config.writeDir)
    if (!run) return fail(`${action}: run not found: ${flags['run-id']}`)
  } else {
    const mode = action === 'plan' ? 'plan' : flags.mode || 'agent'
    let prompt = flags.prompt
    if (action === 'resume' && !prompt) prompt = prompts.text('resume', session.provider, sessionContext(session, mode))
    if (!prompt) return fail(`${action}: --prompt is required`)
    // A force-stopped Windows daemon cannot clear its own control file.
    // Only the caller starting a new run may clear it, never the child.
    if (WINDOWS) fs.rmSync(require('../store/paths').controlFile(sessionId, config.writeDir), { force: true })
    const saved = sessionStore.listRuns(sessionId, config.writeDir).findLast(item => item.mode === mode && item.plugin)?.plugin
    const plugin = prepared?.plugin || (entry?.kind === 'plugin' ? saved || registry.turnDescriptor(entry) : undefined)
    const promptProvenance = prepared?.promptProvenance ?? (!prepared && flags.prompt
      ? require('../prompt/provenance').userPrompt(prompt) : undefined)
    run = sessionStore.createRun(sessionId, { mode, prompt, plugin, promptProvenance })
    if (!session.mode && entry?.kind === 'turn') sessionStore.updateSession(sessionId, { mode }, config.writeDir)
  }

  if (flags.detach) {
    detach([action, sessionId, '--run-id', run.id], lock)
    print(run.id)
    process.exit(0)
  }

  const { runDaemon } = require('../harness/daemon')
  await runDaemon({
    sessionId,
    runId: run.id,
    action,
    mode: run.mode,
  })
}

const handleWorkflow = async (sessionId, flags) => {
  const config = require('../config')
  const sessionStore = require('../store/sessionStore')
  const registry = require('../registry')
  const mode = flags.mode || 'decompose'
  if (!sessionId) return fail(`${mode}: missing <sid>`)
  const existing = sessionStore.loadSession(sessionId, config.writeDir)
  if (existing?.status === 'queued') return fail(`${mode}: session is queued`)
  const lock = require('../store/sessionLock').acquire(sessionId, config.writeDir)
  sessionStore.recoverSession(sessionId, config.writeDir)
  const session = sessionStore.loadSession(sessionId, config.writeDir)
  if (!session) return fail(`${mode}: session not found: ${sessionId}`)

  const entry = registry.requireMode(registry.sessionWorkspace(session), mode, { provider: session.provider })
  if (!entry.pipeline && !entry.workflow) return fail(`${mode}: mode is not a workflow`)
  const resume = Boolean(flags.resume)
  try {
    if (!flags.prepared) {
      const suppliedPrompt = flags['plan-file'] ? fs.readFileSync(flags['plan-file'], 'utf8') : flags.prompt
      const prompt = resume ? suppliedPrompt : suppliedPrompt || sessionStore.readSourcePlan(sessionId, config.writeDir)
      const target = !suppliedPrompt && flags.provider === undefined && flags.model === undefined
        ? session.workflowTarget || {} : { provider: flags.provider, model: flags.model }
      require('../harness/pluginWorkflow').prepare(session, entry, {
        ...target, resume, prompt,
        ...(!suppliedPrompt && prompt ? { promptProvenance: session.sourcePlanProvenance } : {}),
      })
      if (WINDOWS) fs.rmSync(require('../store/paths').controlFile(sessionId, config.writeDir), { force: true })
    }
    if (flags.detach) {
      const args = ['workflow', sessionId, '--mode', mode]
      if (!WINDOWS) args.push('--prepared')
      if (resume) args.push('--resume')
      detach(args, lock)
      print({ sessionId, mode, resume })
      process.exit(0)
    }
    await require('../harness/workflowDaemon').runWorkflowDaemon({ sessionId, mode, resume })
  } catch (err) {
    const { errorMessage, formatError } = require('../store/formatError')
    const message = errorMessage(err)
    process.stderr.write(`${mode}: ${formatError(err)}\n`)
    try {
      require('../store/eventLog').append(sessionId, { type: 'error', message }, config.writeDir)
      sessionStore.updateSession(sessionId, { status: 'error', lastError: { message, at: Date.now() } }, config.writeDir)
    } catch {
      // The session may already be gone.
    }
    process.exitCode = 1
  } finally { lock.release() }
  process.exit(process.exitCode || 0)
}

const handleToolStats = async (flags) => {
  const analytics = require('../analytics/client')
  const { formatText } = require('../analytics/format')
  let summary
  try {
    summary = await analytics.toolStats(flags)
  } catch (err) {
    return fail(`tool-stats: ${err.message}`)
  }
  return print(flags.json ? summary : formatText(summary))
}

const resolveWorkspaceFlag = async (flags) => {
  const workspaceId = flags.workspace || flags.wid
  if (workspaceId) return workspaceId
  const workspaces = await require('../harness/Harness').listWorkspaces()
  if (workspaces.length === 1) return workspaces[0].id
  return null
}

const listSessions = async workspaceId => {
  const config = require('../config')
  const Harness = require('../harness/Harness')
  if (!WINDOWS) return Harness.list(workspaceId)

  // A fresh distribution has the Sqitch project but no deployed index.
  // Only fall back for an absent index. Surface other database errors.
  if (fs.existsSync(config.dbPath)) {
    try { return await Harness.list(workspaceId) }
    catch (error) {
      if (!error.message.startsWith('main.session is missing in ')) throw error
    }
  }
  const { latest } = require('../store/chatInteractionStore')
  const sessions = await require('../store/sessionStore').listSessionsAsync(config.writeDir)
  return Promise.all(sessions
    .filter(session => !session.archived && (!workspaceId || session.workspaceId === workspaceId))
    .map(async session => ({ ...session, lastInteractionAt: await latest(session.id, config.writeDir) })))
}

const main = async (argv) => {
  const [command, ...rest] = argv
  if (command === undefined || ['help', '--help', '-h'].includes(command)) return print(USAGE)
  if (command === 'providers') return print(listProviders())
  if (WINDOWS) require('./windowsEnv').loadWindowsEnv()
  const { positionals, flags } = parseArgs(rest)
  if (command === 'models') {
    const provider = flags.provider || 'cursor'
    let driver
    let modelError
    try {
      driver = createDriver({ provider })
      return print(await driver.listModels())
    } catch (err) {
      modelError = err
    } finally {
      await driver?.close()
    }
    return fail(`models: ${modelError.message}`, 1)
  }

  const config = require('../config')
  const Harness = require('../harness/Harness')
  const sessionStore = require('../store/sessionStore')
  const { resolveWorkDir } = require('../store/workDir')
  const workspaceStore = require('../store/workspaceStore')
  const registry = require('../registry')
  const { getSessionDefaults, resolveSessionDefaults } = require('../store/sessionDefaults')
  workspaceStore.ensureLayout(config.writeDir)

  switch (command) {
    case 'workspace': {
      const sub = positionals[0]
      if (sub === 'list') return print(await Harness.listWorkspaces())
      if (sub === 'show') {
        const id = positionals[1]
        if (!id) return fail('usage: harness workspace show <wid>')
        const workspace = await Harness.getWorkspace(id)
        if (!workspace) return fail(`workspace not found: ${id}`)
        return print(workspace)
      }
      if (sub === 'modes') {
        const id = positionals[1]
        if (!id) return fail('usage: harness workspace modes <wid> [--surface s]')
        const workspace = await Harness.getWorkspace(id)
        if (!workspace) return fail(`workspace not found: ${id}`)
        try {
          return print(registry.listAllowed(workspace, { surface: flags.surface === undefined ? undefined : String(flags.surface) }).modes)
        } catch (err) {
          return fail(`workspace modes: ${err.message}`)
        }
      }
      if (sub !== 'create') {
        return fail('usage: harness workspace create [--name n] [--cwd dir]')
      }
      let cwd
      try {
        cwd = resolveWorkDir(flags.cwd)
      } catch (err) {
        return fail(`workspace create: ${err.message}`)
      }
      return print(Harness.createWorkspace({ name: flags.name || null, cwd }))
    }
    case 'session': {
      const sub = positionals[0]
      if (sub !== 'create') {
        return fail('usage: harness session create --workspace <wid> [--provider p] [--model m]')
      }
      const workspaceId = await resolveWorkspaceFlag(flags)
      if (!workspaceId) {
        return fail('session create: --workspace is required (or create exactly one workspace)')
      }
      try {
        const provider = flags.provider === undefined ? getSessionDefaults(config.writeDir).external.provider : flags.provider
        const optionFlags = provider === 'codex'
          ? { reasoningEffort: 'reasoning-effort', sandbox: 'sandbox', approvalPolicy: 'approval-policy', webSearch: 'web-search' }
          : provider === 'grok' ? { reasoningEffort: 'reasoning-effort' }
            : provider === 'claude' ? { reasoningEffort: 'reasoning-effort', permissionMode: 'permission-mode' } : {}
        const options = Object.fromEntries(Object.entries(optionFlags)
          .filter(([, flag]) => flags[flag] !== undefined)
          .map(([key, flag]) => [key, flags[flag]]))
        const session = Harness.createSession({
          workspaceId,
          ...resolveSessionDefaults({
            provider,
            model: flags.model,
            ...(Object.keys(options).length ? { [provider]: options } : {}),
          }, config.writeDir),
        })
        return print(session)
      } catch (err) {
        return fail(`session create: ${err && err.message}`)
      }
    }
    case 'plan':
      return handleTurn('plan', positionals[0], flags)
    case 'run':
      return handleTurn('run', positionals[0], flags)
    case 'ask':
      return handleTurn('run', positionals[0], { ...flags, mode: 'ask' })
    case 'token-waste':
      return handleTurn('run', positionals[0], { ...flags, mode: 'token-waste' })
    case 'memory':
      return handleTurn('run', positionals[0], { ...flags, mode: 'memory-extract' })
    case 'token-waste-runs':
      return print(require('../store/runIndexStore').listRuns(config.writeDir, { mode: 'token-waste' }))
    case 'runs':
      return print(require('../store/runIndexStore').listRuns(config.writeDir, { mode: flags.mode }))
    case 'new-chat':
      return handleTurn('run', positionals[0], { ...flags, mode: 'new-chat' })
    case 'decompose':
      return handleWorkflow(positionals[0], { ...flags, mode: 'decompose' })
    case 'workflow':
      return handleWorkflow(positionals[0], flags)
    case 'resume': {
      const sid = positionals[0]
      if (!sid) return fail('resume: missing <sid>')
      const session = sessionStore.loadSession(sid, config.writeDir)
      if (Harness.isWorkflowResume(session)) {
        return handleWorkflow(sid, { ...flags, mode: session.mode, resume: true })
      }
      return handleTurn('resume', sid, flags)
    }
    case 'pause': {
      if (!positionals[0]) return fail('usage: harness pause <sid>')
      return print(Harness.pause(positionals[0]))
    }
    case 'stop': {
      if (!positionals[0]) return fail('usage: harness stop <sid>')
      return print(Harness.stop(positionals[0]))
    }
    case 'answer': {
      const [sid, qid, raw] = positionals
      if (!sid || !qid || raw === undefined) return fail('usage: harness answer <sid> <qid> <json>')
      let value
      try {
        value = JSON.parse(raw)
      } catch {
        value = raw
      }
      return print(Harness.answer(sid, qid, value))
    }
    case 'status': {
      if (!positionals[0]) return fail('usage: harness status <sid>')
      const s = await Harness.status(positionals[0])
      if (!s) return fail(`session not found: ${positionals[0]}`)
      return print(s)
    }
    case 'list':
      return print(await listSessions(flags.workspace || flags.wid))
    case 'reindex':
      return print(await require('../store/sessionIndex').reconcile(config.writeDir, { force: true }))
    case 'convert-groups': {
      const report = await require('../store/groups/conversion').convertGroups()
      if (report.failed.length) process.exitCode = 1
      return print(report)
    }
    case 'tool-stats':
      return handleToolStats(flags)
    default:
      return fail(`unknown command: ${command}\n\n${USAGE}`)
  }
}

module.exports = { main, parseArgs }
