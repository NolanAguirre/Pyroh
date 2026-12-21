const { seat, failedSeats, recovery } = require('../council/recovery')
const { matches, UUID, SESSION, RUN } = require('../../store/groups/layout')

const seatRecovery = (run, getCouncil) => {
  if (run.status !== 'failed') return null
  const cycle = run.cycles.at(-1)
  if (!cycle || cycle.number !== run.cycle || cycle.implementation || cycle.council?.handoff || cycle.statusRefresh) return null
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

// Only the failed attempt at the tip of the run can be reopened. A prepared
// refresh already has a turn ID, even if dispatch subsequently failed.
const missingRefresh = (run, cycle) => {
  const { council, implementation, statusRefresh, revisions } = cycle
  return run.phase === 'status' && cycle.outcome === 'status_not_refreshed' &&
    council?.status === 'agreed' && matches(council.runId, UUID) &&
    typeof council.handoff === 'string' && council.handoff.trim() && council.proposal === council.handoff &&
    implementation?.status === 'completed' && implementation.endedAt && !implementation.error &&
    implementation.provider === run.implementer?.provider && implementation.model === run.implementer?.model &&
    matches(implementation.sessionId, SESSION) && matches(implementation.runId, RUN) &&
    statusRefresh?.status === 'failed' && statusRefresh.runId === null && statusRefresh.endedAt &&
    statusRefresh.startedAt >= implementation.endedAt && statusRefresh.endedAt >= statusRefresh.startedAt &&
    statusRefresh.updated === false && !statusRefresh.result && !revisions?.end &&
    revisions?.start?.vision && revisions.beforeImplementation?.vision &&
    Object.hasOwn(revisions.beforeImplementation, 'current-status')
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
  } else if (!missingRefresh(run, cycle)) return null
  const step = seats ? (cycle.outcome === 'summary_failed' ? 'summarizing' : 'council') : 'status'
  if (run.phase !== step) return null
  const token = [run.id, cycle.key, step, run.updatedAt, run.endedAt, run.retries || 0,
    seats?.token || cycle.implementation.runId].join('/')
  return { step, token, workspaceId: run.workspaceId }
}

module.exports = { seatRecovery, resumePoint }
