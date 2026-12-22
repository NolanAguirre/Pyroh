const { seat, failedSeats, recovery } = require('../council/recovery')
const { matches, UUID, SESSION, RUN } = require('../../store/groups/layout')

const seatRecovery = (run, getCouncil) => {
  if (run.status !== 'failed') return null
  const cycle = run.cycles.at(-1)
  if (!cycle || cycle.number !== run.cycle || cycle.implementation || cycle.council?.handoff || cycle.changelog || cycle.statusRefresh) return null
  if (cycle.outcome === 'summary_failed') {
    const seats = cycle.summaries.filter(summary => summary.status === 'failed').map(summary =>
      seat(cycle.members.find(member => member.id === summary.memberId), 'summarizing', summary.error))
    return recovery(run, seats)
  }
  if (cycle.outcome !== 'council_failed' || !cycle.council?.runId) return null
  const child = getCouncil(cycle.council.runId)
  if (!child?.vision || child.cycleKey !== `${run.id}:${cycle.number}`) return null
  return recovery(child, failedSeats(child))
}

// A read-only summary can be regenerated without repeating implementation.
// A saved summary can also be published again using the same cycle key.
const missingChangelog = (run, cycle) => {
  const { council, implementation, changelog, revisions } = cycle
  return run.phase === 'changelog' && cycle.outcome === 'changelog_failed' &&
    council?.status === 'agreed' && matches(council.runId, UUID) &&
    typeof council.handoff === 'string' && council.handoff.trim() && council.proposal === council.handoff &&
    implementation?.status === 'completed' && implementation.endedAt && !implementation.error &&
    implementation.provider === run.implementer?.provider && implementation.model === run.implementer?.model &&
    matches(implementation.sessionId, SESSION) && matches(implementation.runId, RUN) &&
    changelog?.status === 'failed' && changelog.updated === false && changelog.endedAt &&
    changelog.startedAt >= implementation.endedAt && changelog.endedAt >= changelog.startedAt &&
    changelog.provider === cycle.members?.[0]?.provider && changelog.model === cycle.members?.[0]?.model &&
    revisions?.start?.vision && revisions.beforeImplementation?.vision
}

// The sidebar reads this from its group snapshot. The coordinator recomputes
// it under both locks and resolves all session and document checks itself.
const resumePoint = (run, seats) => {
  if (run?.status !== 'failed' || !run.endedAt || !run.updatedAt || !Array.isArray(run.cycles) ||
      !Number.isSafeInteger(run.cycle) || run.cycle < 1 || !Number.isSafeInteger(run.cycleCount) ||
      (!run.completeVision && run.cycle > run.cycleCount)) return null
  const cycle = run.cycles.at(-1)
  if (!cycle?.endedAt || cycle.number !== run.cycle || !cycle.outcome || cycle.outcome !== run.stopReason?.code ||
      !Number.isSafeInteger(cycle.attempt) || cycle.key !== `${cycle.number}.${cycle.attempt}`) return null
  const attempts = run.cycles.filter(item => item.number === run.cycle)
  if (attempts.length !== cycle.attempt || attempts.slice(0, -1).some(item => !item.endedAt || item.implementation)) return null
  if (seats) {
    if (cycle.council?.status === 'agreed' || !cycle.revisions?.start?.vision) return null
  } else if (!missingChangelog(run, cycle)) return null
  const step = seats ? (cycle.outcome === 'summary_failed' ? 'summarizing' : 'council') : 'changelog'
  if (run.phase !== step) return null
  const token = [run.id, cycle.key, step, run.updatedAt, run.endedAt, run.retries || 0,
    seats?.token || cycle.implementation.runId].join('/')
  return { step, token, workspaceId: run.workspaceId }
}

module.exports = { seatRecovery, resumePoint }
