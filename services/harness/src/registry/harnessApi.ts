import type { HarnessApi, Session, SessionOptions, Workspace } from '../sdk'
import { record, validateJson, validateSavedDescriptor } from '../sdk'
const config = require('../config')
const paths = require('../store/paths')
const { waitForChange } = require('../harness/lifecycleWait')
const workspaceStore = require('../store/workspaceStore')
const { tersePrompt, askPrompt } = require('../agents/modes')
const { transcriptDirectories } = require('../modes/tokenWaste')
const { transcriptFiles } = require('../modes/memoryExtract')
const prompts = require('../prompts')
const { sessionContext } = require('../prompt/context')

// Lazy so Harness can require this module without a cycle.
const harnessModule = () => require('../harness/Harness')

export const log = (msg: string): void => { process.stdout.write(`[${new Date().toISOString()}] [plugins] ${msg}\n`) }

export const sessionWorkspace = (session: Session | null | undefined): Workspace | null => {
  if (!session) return null
  return session.workspaceId
    ? workspaceStore.loadWorkspace(session.workspaceId, config.writeDir)
    : workspaceStore.findWorkspaceByCwd(session.cwd, config.writeDir)
}

// The API plugins get, limited to one workspace. `source` is the session the
// plugin runs from; new sessions copy its provider and model unless told otherwise.
export const makeHarnessApi = (workspace: Workspace, source?: Session, provider = source?.provider): HarnessApi => {
  workspace = Object.freeze({ ...workspace })
  const promptContext = { workspace }
  const inWorkspace = (session: Session | null): Session => {
    if (!session) throw Object.assign(new Error('session not found'), { status: 404 })
    if (sessionWorkspace(session)?.id !== workspace.id) {
      throw Object.assign(new Error(`session ${session.id} is not in workspace ${workspace.id}`), { status: 403 })
    }
    return session
  }
  const loadSession = (sessionId: string): Session =>
    inWorkspace(require('../store/sessionStore').loadSession(sessionId, config.writeDir))

  const createSession = ({ provider, model, mode, name, codex, grok, claude }: SessionOptions = {}): Session => {
      const Harness = harnessModule()
      const target = source
        ? Harness.resolveNewChatTarget(source, { provider, model, mode, codex, grok, claude })
        : { provider: provider || 'cursor', model: model || null, mode: mode || 'agent', codex, grok, claude }
      const keepOptions = source && target.provider === source.provider && (target.model || null) === (source.model || null)
      if (name != null && typeof name !== 'string') throw new Error('session name must be a string')
      const entry = require('../registry').requireMode(workspace, target.mode, { provider: target.provider })
      if (entry.kind !== 'turn') throw new Error('new sessions must start with a core mode')
      const created = Harness.createSession({
        workspaceId: workspace.id,
        ...(keepOptions ? { codex: source.codex, grok: source.grok, claude: source.claude } : {}),
        ...target,
      })
      return mode != null || name != null
        ? require('../store/sessionStore').updateSession(created.id, {
          ...(mode != null ? { mode: target.mode } : {}), ...(name != null ? { name } : {}),
        }, config.writeDir) : created
  }
  const inspectRun: HarnessApi['runs']['inspect'] = (sessionId, runId) => {
    loadSession(sessionId)
    const run = require('../store/sessionStore').loadRun(sessionId, runId, config.writeDir)
    if (!run) throw Object.assign(new Error(`run not found: ${runId}`), { status: 404 })
    return run
  }
  const awaitRun: HarnessApi['runs']['await'] = async (sessionId, runId, { signal, timeoutMs } = {}) => {
    if (timeoutMs != null && (!Number.isFinite(timeoutMs) || timeoutMs < 0)) throw new Error('timeoutMs must be a nonnegative number')
    const started = Date.now()
    loadSession(sessionId)
    return waitForChange({
      sessionId, runId,
      files: [paths.sessionFile(sessionId), paths.daemonPid(sessionId)],
      directories: [paths.runsDir(sessionId)],
      signal,
    }, async (retry: (at: number) => void) => {
      if (signal?.aborted) throw signal.reason || new Error('run wait cancelled')
      await harnessModule().status(loadSession(sessionId).id)
      if (signal?.aborted) throw signal.reason || new Error('run wait cancelled')
      const run = inspectRun(sessionId, runId)
      if (run.endedAt) return run
      if (timeoutMs != null && Date.now() - started >= timeoutMs) {
        throw Object.assign(new Error('run wait timed out'), { code: 'timeout' })
      }
      if (timeoutMs != null) retry(started + timeoutMs)
    })
  }

  const patchRecord = (patch: unknown, immutable: string[]): Record<string, unknown> => {
    const value = record(patch, 'storage patch')
    validateJson(value, 'storage patch')
    for (const key of immutable) if (Object.hasOwn(value, key)) throw new Error(`storage patch cannot change ${key}`)
    return value
  }
  const store = () => require('../store/sessionStore')

  const api: HarnessApi = {
    workspace,
    plugins: require('../registry').makePluginDirectory(workspace, () => api, provider),
    workflows: {
      runTurn: ({ parentSessionId, parentRunId, ...options }) => {
        const parent = loadSession(parentSessionId)
        const run = inspectRun(parentSessionId, parentRunId)
        if (run.endedAt) throw Object.assign(new Error('workflow parent run has ended'), { status: 409 })
        return require('../harness/workflow').runWorkflowTurn({ ...options, parent, parentRunId })
      },
      stopChildren: (sessionId, runId) => {
        inspectRun(sessionId, runId)
        require('../harness/delegation').stopChildren(sessionId, runId)
      },
      state: {
        read: (sessionId) => (loadSession(sessionId).workflowState || {}) as Record<string, import('../sdk').JsonValue>,
        update: (sessionId, patch) => {
          const session = loadSession(sessionId)
          const state = { ...(session.workflowState as object || {}), ...patchRecord(patch, []) }
          store().updateSession(sessionId, { workflowState: state }, config.writeDir)
          return state as Record<string, import('../sdk').JsonValue>
        },
      },
    },
    storage: {
      updateSession: (sessionId, patch) => {
        loadSession(sessionId)
        const immutable = ['id', 'workspaceId', 'cwd', 'parentSessionId', 'parentRunId', 'rootSessionId', 'childKind', 'workflowPlugin']
        return store().updateSession(sessionId, patchRecord(patch, immutable), config.writeDir)
      },
      createRun: (sessionId, options) => {
        const session = loadSession(sessionId)
        const entry = require('../registry').requireMode(workspace, options.mode, { provider: session.provider })
        if (options.plugin) {
          validateSavedDescriptor(options.plugin)
          if (options.plugin.id !== entry.id) throw new Error('run plugin does not match mode')
          require('../registry').assertCompatiblePlugin(options.plugin, entry)
        }
        return store().createRun(sessionId, options, config.writeDir)
      },
      updateRun: (sessionId, runId, patch) => {
        inspectRun(sessionId, runId)
        return store().updateRun(sessionId, runId, patchRecord(patch, ['id', 'sessionId', 'plugin']), config.writeDir)
      },
      appendEvent: (sessionId, event) => {
        loadSession(sessionId)
        require('../store/eventLog').append(sessionId, patchRecord(event, []), config.writeDir)
      },
    },
    capabilities: { memory: Boolean(config.memoryMcpUrl) },
    prompts: {
      // Creating the registry API must not run getPrompts before discovery.
      get terse() { return tersePrompt(undefined, promptContext) },
      get ask() { return askPrompt(undefined, promptContext) },
      context: (session, mode) => sessionContext(session, mode),
      render: (id, vars, session, mode, metadata) =>
        prompts.renderWithProvenance(id, vars, session.provider, sessionContext(session, mode), metadata),
      focus: (text, session, mode, metadata) =>
        prompts.focusWithProvenance(text, session.provider, sessionContext(session, mode), metadata),
    },
    sessions: {
      create: createSession,
      inspect: loadSession,
      compact: (sessionId, options) => harnessModule().compactSession(loadSession(sessionId), options),
      resolveTarget: (sessionId, target) => harnessModule().resolveNewChatTarget(loadSession(sessionId), target),
      continue: (sessionId, prompt, target, images, completion) => {
        loadSession(sessionId)
        return harnessModule().continueInNewChat(sessionId, prompt, target, images, completion)
      },
      fork: (sessionId, { prompt, forkRetryKey, promptProvenance, images, ...target } = {}) => {
        loadSession(sessionId)
        return harnessModule().forkSession(sessionId, prompt, forkRetryKey, promptProvenance, images, target)
      },
      transfer: (sessionId, { prompt, promptProvenance, images, ...target } = {}) => {
        loadSession(sessionId)
        return harnessModule().transferSession(sessionId, prompt ?? '', promptProvenance, images, target)
      },
    },
    epics: {
      continuation: epicId => require('../harness/epicContinuation').contextFor(workspace.id, epicId),
      prepare: (sessionId, runId, ready) => {
        loadSession(sessionId)
        return require('../harness/epicScheduler').prepare(sessionId, runId, ready)
      },
    },
    runs: {
      inspect: inspectRun,
      await: awaitRun,
      cancel: (sessionId, runId) => {
        const run = inspectRun(sessionId, runId)
        if (run.endedAt) return { signalled: false, pid: null }
        const latest = require('../store/sessionStore').listRuns(sessionId, config.writeDir).at(-1)
        if (latest?.id !== runId) throw Object.assign(new Error('run is not the current run'), { status: 409 })
        return harnessModule().stop(sessionId)
      },
    },
    transcripts: {
      describe: (sessionId, format) => {
        loadSession(sessionId)
        if (!['directories', 'files'].includes(format)) throw new Error('unknown transcript reference format')
        return prompts.directoryLines(format === 'files'
          ? transcriptFiles(sessionId, config.writeDir) : transcriptDirectories(sessionId, config.writeDir))
      },
    },
    createSession,
    run: (sessionId, options = {}) => {
      loadSession(sessionId)
      return harnessModule().run(sessionId, options)
    },
    status: (sessionId) => {
      loadSession(sessionId)
      return harnessModule().status(sessionId)
    },
    transcriptDirs: (sessionId) => {
      loadSession(sessionId)
      return transcriptDirectories(sessionId, config.writeDir)
    },
    log: (msg) => log(`${workspace.name || workspace.id}: ${msg}`),
  }
  return api
}
