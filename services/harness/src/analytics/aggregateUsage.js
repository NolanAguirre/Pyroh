const tokenKeys = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning', 'total']
const pairKey = ({ sessionId, runId }) => sessionId + ':' + runId
const measured = value => Number.isFinite(value) && value >= 0

const sum = values => {
  const known = values.filter(measured)
  return known.length ? known.reduce((total, value) => total + value, 0) : null
}

const totals = turns => {
  const counts = Object.fromEntries(tokenKeys.map(key => [key, turns.filter(turn => measured(turn.usage[key])).length]))
  const complete = turns.filter(turn => turn.coverage === 'complete').length
  const missing = turns.filter(turn => turn.coverage === 'missing').length
  return {
    sessions: new Set(turns.map(turn => turn.sessionId)).size,
    turns: turns.length,
    durationMs: sum(turns.map(turn => turn.durationMs)),
    tokens: Object.fromEntries(tokenKeys.map(key => [key, sum(turns.map(turn => turn.usage[key]))])),
    coverage: {
      complete, missing, partial: turns.length - complete - missing,
      duration: turns.filter(turn => measured(turn.durationMs)).length,
      tokens: counts,
    },
  }
}

const breakdown = turns => {
  const models = new Map()
  for (const turn of turns) {
    const key = JSON.stringify([turn.provider, turn.model])
    if (!models.has(key)) models.set(key, [])
    models.get(key).push(turn)
  }
  return {
    ...totals(turns),
    models: [...models.values()].map(group => ({
      provider: group[0].provider, model: group[0].model, ...totals(group),
    })),
  }
}

// Union the underlying pairs, never the displayed subtotals. Direct ownership
// takes precedence if another branch also reached this turn through delegation.
const aggregateUsage = (branches, { startedAt, endedAt, warnings = [] } = {}) => {
  const workspaces = new Set(branches.map(branch => branch.workspaceId).filter(Boolean))
  if (workspaces.size > 1) throw Object.assign(new Error('Cross-workspace usage'), { status: 400 })
  const pairs = new Map()
  const issues = new Map()
  const add = warning => issues.set(JSON.stringify(warning), warning)
  warnings.forEach(add)
  for (const branch of branches) {
    branch.warnings?.forEach(add)
    for (const turn of branch.turns) {
      const key = pairKey(turn)
      const prior = pairs.get(key)
      if (!prior) {
        pairs.set(key, turn)
        continue
      }
      const roles = [...new Set([...prior.roles, ...turn.roles])].sort()
      const kind = prior.kind === 'direct' || turn.kind === 'direct' ? 'direct' : 'delegated'
      const fact = prior.coverage === 'missing' || (turn.coverage === 'complete' && prior.coverage !== 'complete') ? turn : prior
      const role = prior.kind === 'direct' ? prior.role : turn.role
      const merged = { ...fact, kind, role: role || roles[0] || null, roles }
      if (kind === 'direct') {
        delete merged.parentSessionId
        delete merged.parentRunId
      }
      pairs.set(key, merged)
    }
  }
  const turns = [...pairs.values()].sort((a, b) => pairKey(a).localeCompare(pairKey(b)))
  const starts = turns.map(turn => turn.startedAt).filter(measured)
  const ends = turns.map(turn => turn.endedAt).filter(measured)
  const start = measured(startedAt) ? startedAt : starts.length === turns.length && starts.length ? Math.min(...starts) : null
  const end = measured(endedAt) ? endedAt : endedAt === undefined && ends.length === turns.length && ends.length ? Math.max(...ends) : null
  return {
    workspaceId: [...workspaces][0],
    turns,
    direct: breakdown(turns.filter(turn => turn.kind === 'direct')),
    delegated: breakdown(turns.filter(turn => turn.kind === 'delegated')),
    combined: breakdown(turns),
    elapsedMs: start !== null && end !== null && end >= start ? end - start : null,
    warnings: [...issues.values()],
  }
}

module.exports = { aggregateUsage, measured, pairKey, tokenKeys }
