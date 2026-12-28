import type { ModeAnalytics } from './analytics'
export type * from './analytics'

export type CoreMode = 'agent' | 'ask' | 'plan'
// Where a mode is offered: the composer mode list, the action on a Kanban epic
// card, or the mode's own panel.
export type ModeSurface = 'session' | 'kanban-epic' | 'panel'
export type MaybePromise<T> = T | Promise<T>
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }
export type ModelSettingValue = {
  provider: string
  model: string | null
  codex?: Record<string, JsonValue>
  grok?: Record<string, JsonValue>
  claude?: Record<string, JsonValue>
} | { model: 'inherit' }
export interface ModelSettingDefinition {
  id: string
  label: string
  description?: string
  group?: string
  allowInherit: boolean
  mode?: CoreMode
  default: ModelSettingValue
}

export interface PromptSection {
  kind: 'system' | 'user' | 'rewritten' | 'context'
  label: string
  text: string
  promptId?: string
}
export interface PromptProvenance {
  sections: PromptSection[]
  text?: string
  promptAutomationsParsed?: boolean
  promptAutomationId?: string
  originalText?: string
  rewrittenText?: string
  speechToText?: boolean
  speechRewritten?: boolean
  messageType?: 'user' | 'agent'
  userItemId?: string
}
export interface PromptDocument extends PromptProvenance { text: string }
export interface ImageAttachment {
  id: string
  sessionId: string
  name?: string
  mimeType?: string
  size?: number
}
export interface RunOptions {
  codex?: Record<string, JsonValue>
  grok?: Record<string, JsonValue>
  claude?: Record<string, JsonValue>
  mode?: string | null
  prompt?: string | null
  images?: ImageAttachment[]
  provider?: string | null
  model?: string | null
  targetMode?: string | null
  runAfterSessionId?: string | null
  forkRetryKey?: string | null
  promptProvenance?: PromptProvenance | null
}
export interface Workspace {
  id: string
  cwd: string
  name?: string
  [key: string]: unknown
}
export interface Session {
  id: string
  cwd: string
  workspaceId?: string | null
  name?: string | null
  provider: string
  model?: string | null
  mode?: string | null
  sidebarPath?: Array<{ kind: 'vision' | 'council' | 'epic' | 'session', id: string, title?: string, createdAt?: number }>
  sidebarSummarizerOf?: string
  [key: string]: unknown
}
// Store and launch records contain additional provider-specific fields.
export interface RunHandle {
  id?: string
  sessionId: string
  mode: string
  daemonPid?: number | null
  runId?: string | null
  status?: string
  queued?: boolean
  resume?: boolean
  [key: string]: unknown
}
export interface RunResult {
  id?: string
  runId?: string | null
  sessionId?: string
  mode?: string
  status?: string
  text?: string
  response?: string
  output?: string
  result?: string | null
  error?: string | null
  pid?: number | null
  startedAt?: number
  endedAt?: number | null
  durationMs?: number
  [key: string]: unknown
}
export interface SessionRun { session: Session; run: RunHandle }
export interface CompletionContinuationOptions {
  retryKey: string
  runId: string
}
export interface EpicPreparationReady {
  status: 'epic_prepared'
  preparationSessionId: string
  boardId: string
  epicId: string
  preparationCommentId: string
}
export interface PluginContext {
  workspace: Workspace
  session: Session
  sourceSession: Session
  runId: string | null
  prompt: string
  promptProvenance?: PromptProvenance | null
  options: RunOptions
}
// Workflow code owns ordering, prompts, artifacts and checkpoint interpretation.
// prepare runs synchronously under the session lock before daemon handoff.
export interface WorkflowPreparation extends PluginContext {
  mode: string
  resume: boolean
}
export interface WorkflowExecution extends WorkflowPreparation {
  runId: string
  signal: AbortSignal
}
export interface PluginWorkflow {
  prepare?: (ctx: WorkflowPreparation, api: HarnessApi) => void
  execute: (ctx: WorkflowExecution, api: HarnessApi) => MaybePromise<void>
}
export interface WorkflowTurnOptions {
  parentSessionId: string
  parentRunId: string
  workspaceId?: string
  mode: string
  // Registry-qualified model setting, e.g. decompose:plan.
  modelSetting?: string
  target?: SessionOptions
  prompt: string
  promptProvenance?: PromptProvenance | null
  name?: string
  workflow?: Record<string, JsonValue>
  outputSchema?: Record<string, JsonValue>
  signal?: AbortSignal
  onPrepared?: (session: Session, run: RunResult) => void
}
export interface RuntimeOperationContext {
  workspace: Workspace
  mode: string
  api: HarnessApi
}
// Workspace-bound factories keep separate instances. No instance is created
// while loading registry modules. Recovery must authorize each saved run via
// host.assertMode(workspaceId, savedDescriptor, provider).
export interface PluginRuntimeHost {
  writeDir: string
  mode: string
  descriptor: SavedModeDescriptor
  workspaces: {
    list(): Workspace[]
    inspect(workspaceId: string): Workspace
  }
  api(workspaceId: string, sourceSessionId?: string): HarnessApi
  assertMode(workspaceId: string, saved?: SavedModeDescriptor | null, provider?: string): SavedModeDescriptor
  log(message: string): void
}
export interface PluginRuntime {
  launch?: (ctx: PluginContext, api: HarnessApi) => MaybePromise<RunHandle>
  // Synchronous startup returns an optional shutdown callback. Shutdown may await cleanup.
  startLifecycle?: () => void | (() => MaybePromise<void>)
  operations?: Record<string, (ctx: RuntimeOperationContext, input: unknown) => unknown>
}
export interface AgentToolInputSchema {
  type: 'object'
  properties: Record<string, {
    type: 'string'
    description?: string
    minLength?: number
    maxLength?: number
  }>
  required: string[]
  additionalProperties: false
}
export interface AgentTool {
  name: string
  description: string
  inputSchema: AgentToolInputSchema
  // harness_agents calls runtime.operations[operation](ctx, { args, sourceSessionId, sourceRunId, signal }).
  // Only args come from the model. The host supplies the calling session, run and cancellation signal.
  operation: string
}
export interface PipelineStep {
  id: string
  modelSetting?: string
  label?: string
  agentMode: CoreMode
  promptKey: string
  outputSchema?: Record<string, JsonValue>
  parse?: (text: string) => { count: number }
  write?: string
  requiresPlan?: boolean
}
export interface PhasePipeline { once: PipelineStep[]; eachPhase: PipelineStep[] }
export interface ModeBehavior {
  terse?: boolean
  delegationEligible?: boolean
  promptOptional?: boolean
  newSession?: boolean
  autoName?: boolean
  snapshot?: boolean
  savePlan?: boolean
  steerable?: boolean
  tools?: string[]
  instructions?: string | null | ((ctx: PluginContext, api: HarnessApi) => MaybePromise<string | null>)
}
export interface PluginMode extends ModeBehavior {
  id: string
  modelSetting?: string
  interaction?: 'turn' | 'continuation' | 'fork' | 'transfer'
  base?: CoreMode
  label?: string
  hint?: string
  sessionName?: string | null
  sendLabel?: string
  placeholder?: string
  // Omitted means ['session']. Running a mode by id works whatever its surfaces.
  surfaces?: ModeSurface[]
  buildPrompt?: ((ctx: PluginContext, api: HarnessApi) => MaybePromise<string | PromptDocument>) | null
  onComplete?: ((ctx: PluginContext, result: RunResult, api: HarnessApi) => MaybePromise<void | { continuation: SessionRun }>) | null
  launch?: ((ctx: PluginContext, api: HarnessApi) => MaybePromise<RunHandle>) | null
  workflow?: PluginWorkflow
  createRuntime?: (host: PluginRuntimeHost) => PluginRuntime
  // Requires createRuntime. Each tool name starts with the owning mode id followed by "_".
  agentTools?: AgentTool[]
  analytics?: ModeAnalytics
  pipeline?: PhasePipeline
}
export interface PluginManifest { id: string; version: string; sdkVersion: 1 }
export type RegistryKind = 'mode' | 'tool' | 'panel'
export type Effect = 'allow' | 'deny'
export interface Decision {
  effect: Effect
  by: string
  reason: string
  scope?: string
  source?: string
  file?: string | null
  rule?: string
  overridden?: Decision
}
export interface PolicyContext {
  kind: RegistryKind
  id: string
  workspace: Workspace | null
  mode?: string
  provider?: string
  decision: Decision
}
export interface PromptContext {
  workspace?: Workspace | null
  workspaceId?: string | null
  cwd?: string
  provider?: string
  model?: string | null
  mode?: string | null
  messageType?: 'user' | 'agent'
  first?: boolean
  [key: string]: unknown
}
export interface PromptTemplate {
  group?: string
  description?: string
  usedBy?: string[]
  vars?: {
    name: string
    description: string
  }[]
  activation?: {
    kind: string
    condition: string
  }
  applicableProviders?: string[]
  template?: string
  name?: string
  firstMessage?: boolean
  includeOnce?: boolean
  messageTypes?: ('user' | 'agent')[]
}
export interface McpServiceSettings {
  enabled?: boolean
  alwaysInclude?: boolean
  aliases?: string[]
  keywords?: string[]
  promptTriggers?: string[]
}
export interface McpServiceDefinition extends McpServiceSettings {
  id: string
  url: string
  label?: string
  description?: string
}
export interface PromptTrigger {
  patterns?: RegExp[]
  excludePatterns?: RegExp[]
  mcpServices?: string[]
  scope?: 'first' | 'message'
}
export interface PromptOverlay {
  // An include list replaces the inherited selection. Exclude wins within a layer.
  include?: string[]
  exclude?: string[]
  templates?: Record<string, string | PromptTemplate>
  triggers?: Record<string, PromptTrigger>
  // Pure transform after built-in text rewrites, before instructions are prepended.
  // Called for both draft previews and sends; preserve the document's provenance.
  rewritePrompt?: (prompt: PromptDocument, context: PromptContext) => MaybePromise<PromptDocument>
}
export interface GitState {
  branch: string | null
  oid: string | null
  upstream: string | null
}
export interface GitInputs {
  add: { paths: string[] }
  commit: { message: string, amend: boolean }
  push: { branch: string | null, upstream: string | null, force: boolean, publish: boolean }
  pull: { strategy: 'ff-only' | 'merge' | 'rebase', branch: string | null, upstream: string | null }
  merge: { branch: string }
  checkout: { branch: string, create: boolean, startPoint: string | null, prBranch: boolean }
}
export type GitOperation = keyof GitInputs
export type GitEvent = `${'pre' | 'post'}-${GitOperation | 'branch' | 'rebase'}` | 'post-rewrite'
// Nested events keep the input of the operation that triggered them.
type GitOperationFor<E extends GitEvent> =
  E extends `${string}-branch` ? 'checkout' :
  E extends `${string}-rebase` | 'post-rewrite' ? 'pull' :
  E extends `${string}-merge` ? 'merge' | 'pull' :
  E extends `${string}-${infer O extends GitOperation}` ? O : never
export type GitContext<E extends GitEvent = GitEvent> = E extends GitEvent ? {
  [O in GitOperationFor<E>]: {
    event: E
    workspace: Workspace | null
    root: string
    operation: O
    input: GitInputs[O]
    before: GitState
    after?: GitState
    output?: string
  }
}[GitOperationFor<E>] : never
export type GitResponse = void | JsonValue | { message: string } | { reject: string }
export type GitHandler<E extends GitEvent = GitEvent> =
  (ctx: GitContext<E>, api: HarnessApi | null) => MaybePromise<GitResponse>
export type GitHandlers = { [E in GitEvent]?: GitHandler<E> }
export interface PluginPublicMethod {
  // The publishing plugin must own this mode and the caller must be allowed to run it.
  mode: string
  signature: string
  handler: (ctx: RuntimeOperationContext, input: unknown) => unknown
}
export interface PluginInfo {
  readonly id: string
  readonly name: string
  readonly scope: 'bundled' | 'global' | 'workspace'
  readonly manifest?: Readonly<PluginManifest>
  // Mode ownership is finalized after all synchronous getModes callbacks return.
  readonly modes: readonly { readonly id: string, readonly base: CoreMode }[]
  readonly methods: readonly { readonly name: string, readonly mode: string, readonly signature: string }[]
}
export interface PluginDirectory {
  list(): readonly PluginInfo[]
  get(idOrName: string): PluginInfo | null
  // May return a promise. Calls are only available after registration.
  call(idOrName: string, method: string, input?: unknown): unknown
}
export interface PluginDefinition {
  manifest?: PluginManifest
  publicApi?: Record<string, PluginPublicMethod>
  // Global plugins can target one local workspace by ID or exact, unique name.
  workspaceId?: string
  workspaceName?: string
  git?: GitHandlers
  modelSettings?: ModelSettingDefinition[]
  mcpServices?: McpServiceDefinition[]
  getModes?: (api: HarnessApi) => PluginMode[]
  prompts?: PromptOverlay
  getPrompts?: (context: PromptContext) => PromptOverlay | null | undefined
  policy?: (ctx: PolicyContext) => { effect: Effect; reason?: string } | null | void
}
export interface SessionTarget extends SessionOptions { provider: string; model: string | null; mode: string }
export interface SessionOptions {
  codex?: Record<string, JsonValue>
  grok?: Record<string, JsonValue>
  claude?: Record<string, JsonValue>
  provider?: string | null
  model?: string | null
  mode?: string | null
  name?: string | null
}
export interface RunStatus {
  session?: Session
  run?: RunResult | null
  status?: string
  [key: string]: unknown
}
export interface HarnessApi {
  workspace: Workspace
  plugins: PluginDirectory
  run(sessionId: string, options?: RunOptions): MaybePromise<RunHandle>
  epics: {
    continuation(epicId: string): object | null
    prepare(sessionId: string, runId: string, ready: EpicPreparationReady): MaybePromise<object>
  }
  sessions: {
    create(options?: SessionOptions): Session
    inspect(sessionId: string): Session
    compact(sessionId: string, options?: RunOptions): MaybePromise<RunHandle>
    resolveTarget(sourceSessionId: string, options?: SessionOptions): SessionTarget
    continue(sourceSessionId: string, prompt: string, target?: SessionOptions, images?: ImageAttachment[], completion?: CompletionContinuationOptions): MaybePromise<SessionRun>
    fork(sourceSessionId: string, options?: Pick<RunOptions, 'prompt' | 'forkRetryKey' | 'promptProvenance' | 'images' | 'provider' | 'model' | 'codex' | 'grok' | 'claude'>): MaybePromise<RunHandle>
    // Starts a new session on any provider and sends it the source transcript as text.
    transfer(sourceSessionId: string, options?: Pick<RunOptions, 'prompt' | 'promptProvenance' | 'images' | 'provider' | 'model' | 'codex' | 'grok' | 'claude'>): MaybePromise<RunHandle>
  }
  prompts: {
    terse: string
    ask: string
    render(id: string, vars: Record<string, unknown>, session: Session, mode?: string, metadata?: PromptProvenance | null): PromptDocument
    focus(text: string, session: Session, mode?: string, metadata?: PromptProvenance | null): PromptDocument | string
    context(session: Session, mode?: string): Record<string, unknown>
  }
  transcripts: { describe(sessionId: string, format: 'directories' | 'files'): string }
  capabilities: { memory: boolean }
  workflows: {
    runTurn(options: WorkflowTurnOptions): Promise<RunResult>
    stopChildren(sessionId: string, runId: string): void
    state: {
      read(sessionId: string): Record<string, JsonValue>
      update(sessionId: string, patch: Record<string, JsonValue>): Record<string, JsonValue>
    }
  }
  // Workspace-scoped durable primitives. Session identity and provenance are immutable.
  storage: {
    updateSession(sessionId: string, patch: Record<string, JsonValue>): Session
    createRun(sessionId: string, options: {
      mode: string
      prompt: string
      plugin?: SavedModeDescriptor
      promptProvenance?: PromptProvenance | null
    }): RunResult
    updateRun(sessionId: string, runId: string, patch: Record<string, JsonValue>): RunResult
    appendEvent(sessionId: string, event: Record<string, JsonValue>): void
  }
  runs: {
    inspect(sessionId: string, runId: string): RunResult
    await(sessionId: string, runId: string, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<RunResult>
    cancel(sessionId: string, runId: string): MaybePromise<{ signalled: boolean; pid: number | null }>
  }
  createSession(options?: SessionOptions): Session
  status(sessionId: string): MaybePromise<RunStatus>
  transcriptDirs(sessionId: string): string[]
  log(message: string): void
}
export interface SavedModeDescriptor extends Omit<ModeBehavior, 'instructions'> {
  id: string
  modelSetting?: string
  sourceSessionId?: string
  base: CoreMode
  kind?: 'plugin' | 'workflow'
  manifest?: PluginManifest
  instructions?: string | null
  options?: RunOptions
}
