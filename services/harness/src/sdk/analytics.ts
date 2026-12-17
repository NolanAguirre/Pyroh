import type { JsonValue, MaybePromise } from './types'

export interface ReportPair {
  sessionId: string
  runId: string
  role?: string | null
}

export interface ReportReference {
  key: string
  target: { type: string, id: string }
  kind: 'contribution' | 'navigation' | 'prior' | 'reservation'
  runId?: string
  continuationOf?: string
  role?: string
  phase?: string
  cycle?: number
  round?: number
  attempt?: number
  memberId?: string
  ticketId?: string
  executionId?: string
  epicId?: string
}

export interface ReportWarning {
  code: string
  message?: string
  sessionId?: string
  runId?: string
}

type Tokens = Record<'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'reasoning' | 'total', number | null>
export interface ReportTurn extends ReportPair {
  kind: 'direct' | 'delegated'
  roles: string[]
  parentSessionId?: string
  parentRunId?: string
  provider: string | null
  model: string | null
  mode: string | null
  status: string | null
  workflow: boolean
  continuationOf: string | null
  startedAt: number | null
  endedAt: number | null
  durationMs: number | null
  usage: Tokens
  coverage: 'complete' | 'partial' | 'missing'
  freshness: 'current' | 'stale' | 'missing' | 'unavailable'
  source: 'analytics' | 'workspace' | null
}

export interface ReportTotals {
  sessions: number
  turns: number
  durationMs: number | null
  tokens: Tokens
  coverage: {
    complete: number
    partial: number
    missing: number
    duration: number
    tokens: Record<keyof Tokens, number>
  }
}

export interface ReportBreakdown extends ReportTotals {
  models: Array<ReportTotals & { provider: string | null, model: string | null }>
}

export interface ReportUsage {
  direct: ReportBreakdown
  delegated: ReportBreakdown
  combined: ReportBreakdown
  elapsedMs: number | null
}

// Keep this object intact. Harness uses its turns to union overlapping branches.
export interface ReportBranch extends ReportUsage {
  turns: ReportTurn[]
  warnings: ReportWarning[]
}

export interface ReportMetric {
  key: string
  label: string
  value: number
  unit: string
}

interface ReportFields {
  key: string
  label: string
  outcome?: string
  detail?: string
}

export interface ReportDraft extends ReportFields {
  metrics?: ReportMetric[]
  // Reference keys for session context or prior work. Usage adds its own turn sources.
  sources?: string[]
  usage?: ReportBranch
  warnings?: Array<Pick<ReportWarning, 'code' | 'message'>>
  rows?: ReportDraft[]
  sections?: ReportDraft[]
  reports?: ReportInclusion[]
}

export interface ReportSection extends ReportFields {
  metrics: ReportMetric[]
  sources: Array<ReportReference | ReportTurn>
  usage: ReportUsage
  warnings: ReportWarning[]
  partial: boolean
  rows: ReportSection[]
  sections: ReportSection[]
  reports: ReportInclusion[]
}

export interface ModeReport extends ReportSection {
  version: 1
  workspaceId: string
  mode: string
  groupId: string
}

export type ReportInclusion =
  | { report: ModeReport, warning?: never }
  | { report: null, warning: ReportWarning }

export interface ReportGroup {
  workspaceId: string
  type: string
  id: string
  mode: string
  plugin: PluginIdentity | null
  status: string | null
  startedAt: number | null
  endedAt: number | null
  references: ReportReference[]
  pairs: ReportPair[]
  warnings: ReportWarning[]
}

interface PluginIdentity {
  id: string | null
  version: string | null
  sdkVersion: number | null
}

interface UsageOptions {
  includeWorkflow?: boolean
}

export interface ModeReportContext {
  workspace: Readonly<{ id: string, name?: string }>
  mode: string
  group: Readonly<ReportGroup>
  // Snapshot of this group's own saved state. Never included automatically in a response.
  state: Readonly<Record<string, JsonValue>>
  session: (sessionId: string) => {
    workspaceId: string
    sessionId: string
    status: string | null
    provider: string | null
    model: string | null
    mode: string | null
    childKind: string | null
  }
  usage: {
    turns: (pairs: ReportPair[], options?: UsageOptions) => Promise<ReportBranch>
    expand: (pairs: ReportPair[], options?: UsageOptions) => Promise<ReportBranch>
    descendants: (pair: ReportPair, options?: UsageOptions) => Promise<ReportBranch>
    groupUsage: (options?: UsageOptions) => Promise<ReportBranch>
  }
  // Include the returned object in reports, including when report is null.
  resolveReport: (mode: string, groupId: string) => Promise<ReportInclusion>
}

export interface ModeAnalytics {
  version: 1
  report: (context: ModeReportContext) => MaybePromise<ReportDraft>
}
