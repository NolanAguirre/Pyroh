const metric = (key, label, value, unit) => ({ key, label, value, unit })

const summaryOutcome = summaries => {
  const statuses = new Set(summaries.map(summary => summary.status))
  if (statuses.has('failed')) return 'failed'
  if (statuses.size === 1) return summaries[0].status
  if (statuses.size) return 'in progress'
}

// State describes what was attempted. Only scoped contribution references
// identify work, including recovered continuations of the original turn.
const sessionPhase = async (ctx, refs, key, label, role, records, status, expected) => {
  const links = refs.filter(ref => ref.target.type === 'session' && ref.phase === key && ref.role === role)
  const work = links.filter(ref => ref.kind === 'contribution')
  const warnings = []
  const missing = records.some(record => !work.some(ref =>
    ref.target.id === record.sessionId && ref.runId === record.runId))
  if (links.some(ref => ref.kind === 'reservation')) {
    warnings.push({ code: 'unconfirmed_start', message: label + ' has a reserved turn without a confirmed start.' })
  }
  if (missing || (expected && !work.length)) {
    warnings.push({ code: 'missing_turn_reference', message: label + ' has incomplete turn links.' })
  }
  if (!records.length && (expected || work.length)) {
    warnings.push({ code: 'missing_phase_history', message: label + ' has no saved phase history.' })
  }
  const phase = {
    key, label, warnings, sources: links.map(ref => ref.key),
    outcome: status || (work.length || expected ? 'unknown' : links.length ? 'reserved' : 'not started'),
  }
  if (work.length) {
    try {
      phase.usage = await ctx.usage.expand(work.map(ref => ({
        sessionId: ref.target.id, runId: ref.runId, role: ref.role,
      })))
    } catch {
      warnings.push({ code: 'usage_unavailable', message: label + ' usage is unavailable.' })
    }
  }
  return phase
}

const deliberation = async (ctx, refs, cycle, implementationExpected) => {
  const links = refs.filter(ref => ref.target.type === 'council' && ref.phase === 'deliberation' && ref.role === 'council')
  const ids = new Set(links.filter(ref => ref.kind === 'contribution').map(ref => ref.target.id))
  const saved = cycle.council?.runId?.toLowerCase()
  const id = saved || (ids.size === 1 && [...ids][0])
  const expected = cycle.council || implementationExpected || links.length
  const phase = {
    key: 'deliberation', label: 'Deliberation',
    outcome: cycle.council?.status || (expected ? 'unknown' : 'not started'),
    warnings: [], reports: [],
  }
  if (ids.size > 1) {
    phase.warnings.push({ code: 'ambiguous_council', message: 'Only a Council matching the saved decision can be included.' })
  }
  if (ids.has(id)) {
    // The resolver owns authorization, standalone identity and partial errors.
    try {
      phase.reports.push(await ctx.resolveReport('council', id))
    } catch {
      phase.warnings.push({ code: 'council_unavailable', message: 'The Council report is unavailable.' })
    }
  } else if (expected) {
    phase.warnings.push(links.some(ref => ref.kind === 'reservation')
      ? { code: 'unconfirmed_council', message: 'The Council was reserved without a confirmed start.' }
      : { code: 'missing_council_link', message: 'This attempt has no matching Council link.' })
  }
  return phase
}

const updatePhase = async (ctx, refs, cycle, legacy) => {
  const update = legacy ? cycle.statusRefresh : cycle.changelog
  const record = legacy && update ? { sessionId: cycle.implementation?.sessionId, runId: update.runId } : update
  const failure = legacy ? 'status_not_refreshed' : 'changelog_failed'
  const phase = await sessionPhase(ctx, refs,
    legacy ? 'status' : 'changelog', legacy ? 'Status refresh' : 'Changelog', legacy ? 'status_refresh' : 'changelog',
    record ? [record] : [], update?.status, cycle.outcome === 'implemented' || cycle.outcome === failure)
  const result = typeof update?.result === 'string' && update.result.trim()
  if (result) phase.detail = result.length > 16384 ? result.slice(0, 16381) + '...' : result
  return phase
}

const attemptReport = async (ctx, cycle, attempt, refs) => {
  const summaries = cycle.summaries || []
  const { implementation, changelog, statusRefresh } = cycle
  const outcome = cycle.outcome || (!cycle.endedAt && ctx.group.status === 'running' ? 'running' : 'unknown')
  const legacy = statusRefresh || outcome === 'status_not_refreshed' || refs.some(ref => ref.role === 'status_refresh') ||
    (Object.hasOwn(cycle, 'statusRefresh') && !Object.hasOwn(cycle, 'changelog'))
  const hasChangelog = changelog || outcome === 'changelog_failed' || refs.some(ref => ref.role === 'changelog')
  const implementationExpected = implementation || statusRefresh || hasChangelog ||
    ['implemented', 'implementation_failed', 'status_not_refreshed'].includes(outcome)
  const metrics = []
  if (Number.isFinite(cycle.startedAt) && Number.isFinite(cycle.endedAt) && cycle.endedAt >= cycle.startedAt) {
    metrics.push(metric('elapsed', 'Attempt elapsed time', cycle.endedAt - cycle.startedAt, 'ms'))
  }
  return {
    key: 'attempt:' + attempt, label: 'Attempt ' + attempt + (attempt > 1 ? ' (retry)' : ''),
    outcome, metrics,
    sections: await Promise.all([
      sessionPhase(ctx, refs, 'summary', 'Summarization', 'summarizer', summaries, summaryOutcome(summaries),
        cycle.council || implementationExpected || outcome === 'summary_failed'),
      deliberation(ctx, refs, cycle, implementationExpected),
      sessionPhase(ctx, refs, 'implementation', 'Implementation', 'implementer',
        implementation ? [implementation] : [], implementation?.status, implementationExpected),
      ...(legacy ? [updatePhase(ctx, refs, cycle, true)] : []),
      ...(!legacy || hasChangelog ? [updatePhase(ctx, refs, cycle, false)] : []),
    ]),
  }
}

const report = async ctx => {
  const { group, state } = ctx
  const history = state.cycles || []
  const warnings = []
  const links = new Map()
  for (const ref of group.references) {
    if (ref.kind !== 'contribution' && ref.kind !== 'reservation') continue
    const key = ref.cycle + '.' + (ref.attempt || 1)
    if (!links.has(key)) links.set(key, [])
    links.get(key).push(ref)
  }

  // A retry appends another entry for the same cycle. Preserve append order
  // and let Harness union the issued branches at every level of the tree.
  const cycles = new Map()
  let retries = 0
  for (const cycle of history) {
    const number = cycle.number
    if (!cycles.has(number)) cycles.set(number, [])
    const attempts = cycles.get(number)
    const attempt = cycle.attempt || attempts.length + 1
    if (attempt > 1) retries += 1
    const key = number + '.' + attempt
    attempts.push(attemptReport(ctx, cycle, attempt, links.get(key) || []))
    links.delete(key)
  }
  if (links.size) warnings.push({ code: 'unmatched_attempt', message: 'Some links have no matching saved attempt and were excluded.' })
  if (!history.length && group.status === 'completed') warnings.push({ code: 'missing_cycles' })

  const metrics = [
    metric('cycles', 'Cycles', cycles.size, 'cycles'),
    metric('attempts', 'Attempts', history.length, 'attempts'),
    metric('retries', 'Retries', retries, 'attempts'),
    metric('interruptions', 'Interrupted attempts', history.filter(cycle => cycle.outcome === 'interrupted').length, 'attempts'),
  ]
  if (Number.isFinite(state.recoveries)) metrics.push(metric('recoveries', 'Coordinator recoveries', state.recoveries, 'recoveries'))

  const sections = await Promise.all([...cycles].map(async ([number, attempts]) => {
    const sections = await Promise.all(attempts)
    return { key: 'cycle:' + number, label: 'Cycle ' + number, outcome: sections.at(-1).outcome, sections }
  }))
  // Failure messages can contain provider diagnostics. Use the saved reason
  // code for failures and include the coordinator's normal stop message.
  const reason = state.stopReason
  const message = ['cycle_limit', 'vision_complete', 'stopped', 'cannot_agree', 'not_actionable'].includes(reason?.code)
    ? reason.message : null
  return {
    key: 'vision', label: 'Vision', outcome: group.status || 'unknown', metrics, warnings, sections,
    ...(reason?.code ? { detail: message ? message + ' (' + reason.code + ')' : reason.code } : {}),
  }
}

module.exports = report
