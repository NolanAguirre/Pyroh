const db = require('../db')
const { toList, sessionClauses, whereSql } = require('../filters')

const num = (value) => (value === null || value === undefined ? null : Number(value))

const usageOf = (row) => (row.input === null || row.input === undefined ? null : {
  input: num(row.input),
  output: num(row.output),
  cacheRead: num(row.cache_read),
  cacheWrite: num(row.cache_write),
  reasoning: num(row.reasoning),
  total: num(row.total),
})

const tsClauses = (column, { since, until }, params) => {
  const clauses = []
  if (since != null) {
    params.push(since)
    clauses.push(`(${column} IS NULL OR ${column} >= to_timestamp($${params.length}::float8 / 1000))`)
  }
  if (until != null) {
    params.push(until)
    clauses.push(`(${column} IS NULL OR ${column} <= to_timestamp($${params.length}::float8 / 1000))`)
  }
  return clauses
}

const epochMs = (column) => `round(extract(epoch FROM ${column}) * 1000)::float8`

// A call can be inside the date filter even when its run started earlier.
const sessionModeColumns = `
  s.meta->>'parentRunId' AS parent_run_id, s.meta->>'childKind' AS child_kind,
  s.meta->'epicJob'->>'executionId' AS epic_execution_id,
  s.meta->>'councilRunId' AS council_run_id, s.meta->>'visionModeRunId' AS vision_mode_run_id,
  s.meta->>'visionModeRole' AS vision_mode_role`

const sessionModeFields = row => ({
  parentRunId: row.parent_run_id,
  childKind: row.child_kind,
  epicExecutionId: row.epic_execution_id,
  councilRunId: row.council_run_id,
  visionModeRunId: row.vision_mode_run_id,
  visionModeRole: row.vision_mode_role,
})

// Calls in the in-memory shape summarize expects, oldest first.
const loadCalls = async (options) => {
  const params = []
  const clauses = [...sessionClauses(options, params), ...tsClauses('c.ts', options, params)]
  const tools = toList(options.tool)
  if (tools) {
    params.push(tools)
    clauses.push(`c.name = ANY($${params.length}::text[])`)
  }
  const { rows } = await db.query(
    `SELECT c.session_id, c.run_id, ${epochMs('c.ts')} AS ts, c.name, c.subagent_type, c.phase, c.step,
            c.target_kind, c.target, c.signature,
            s.name AS session_name, s.workspace_id, w.name AS workspace_name, s.provider, s.model,
            s.meta->'context'->'usedTokens' AS current_context,
            ${sessionModeColumns},
            r.mode, r.input, r.output, r.cache_read, r.cache_write, r.reasoning, r.total
     FROM tool_calls c
     JOIN sessions s ON s.id = c.session_id
     LEFT JOIN workspaces w ON w.id = s.workspace_id
     LEFT JOIN runs r ON r.session_id = c.session_id AND r.run_id = c.run_id
     ${whereSql(clauses)}
     ORDER BY c.ts NULLS FIRST, c.session_id, c.call_key`,
    params,
  )
  return rows.map((row) => ({
    ts: row.ts,
    runId: row.run_id,
    sessionId: row.session_id,
    sessionName: row.session_name,
    currentContext: row.current_context,
    workspaceId: row.workspace_id,
    workspaceName: row.workspace_name,
    provider: row.provider,
    model: row.model,
    phase: row.phase,
    ...sessionModeFields(row),
    step: row.step,
    mode: row.mode,
    name: row.name,
    subagentType: row.subagent_type,
    usage: usageOf(row),
    targetKind: row.target_kind,
    target: row.target,
    signature: row.signature,
  }))
}

// Include runs without usage so child failures and cancellations remain visible.
const loadRuns = async (options) => {
  const params = []
  const clauses = [
    ...sessionClauses(options, params),
    ...tsClauses('r.started_at', options, params),
  ]
  const { rows } = await db.query(
    `SELECT r.session_id, r.run_id, ${epochMs('r.started_at')} AS started_at, r.step, r.mode,
            r.input, r.output, r.cache_read, r.cache_write, r.reasoning, r.total,
            s.workspace_id, w.name AS workspace_name, s.provider, s.model, r.duration_ms,
            s.meta->'context'->'usedTokens' AS current_context,
            ${sessionModeColumns},
            s.meta->>'parentSessionId' AS parent_session_id, s.meta->>'rootSessionId' AS root_session_id,
            mr.result->'runMetadata'->r.run_id->>'pluginMode' AS plugin_mode,
            mr.result->'runMetadata'->r.run_id->>'parentRunId' AS turn_parent_run_id,
            mr.result->'runMetadata'->r.run_id->>'status' AS status
     FROM runs r
     JOIN sessions s ON s.id = r.session_id
     LEFT JOIN metric_results mr ON mr.session_id = s.id AND mr.metric = 'run-usage'
     LEFT JOIN workspaces w ON w.id = s.workspace_id
     ${whereSql(clauses)}
     ORDER BY s.updated_at DESC NULLS LAST, r.session_id, r.started_at NULLS FIRST, r.run_id`,
    params,
  )
  return rows.map((row) => ({
    runId: row.run_id,
    sessionId: row.session_id,
    workspaceId: row.workspace_id,
    currentContext: row.current_context,
    workspaceName: row.workspace_name,
    provider: row.provider,
    step: row.step,
    mode: row.mode,
    firstTs: row.started_at,
    model: row.model, durationMs: num(row.duration_ms), status: row.status,
    ...sessionModeFields(row),
    parentSessionId: row.parent_session_id, rootSessionId: row.root_session_id,
    pluginMode: row.plugin_mode, turnParentRunId: row.turn_parent_run_id,
    usage: usageOf(row),
  }))
}

module.exports = { loadCalls, loadRuns }
