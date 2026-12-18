const lower = id => typeof id === 'string' ? id.toLowerCase() : null
const sourceKeys = refs => refs.map(ref => ref.key)
const contribution = ref => ref.kind === 'contribution'

// Keep the issued branch intact so Harness can union exact turns across
// attempts and nested reports, including repeated Council inclusions.
const withUsage = async (ctx, section, links, outcomeRunId) => {
  section.sources = sourceKeys(links)
  const pairs = links.filter(contribution).map(ref => ({
    sessionId: ref.target.id, runId: ref.runId, role: ref.role,
  }))
  if (pairs.length) {
    try {
      section.usage = await ctx.usage.expand(pairs)
      const outcomeTurn = section.usage.turns.find(turn => turn.sessionId === pairs[0].sessionId && turn.runId === (outcomeRunId || pairs[0].runId))
      section.outcome ||= outcomeTurn?.status || 'unknown'
    } catch {
      section.warnings.push({ code: 'usage_unavailable', message: 'Turn usage is unavailable.' })
    }
  }
  return section
}

const preparation = async (ctx, refs, reviews) => {
  const { sourceSessionId, sourceRunId } = ctx.state
  const links = refs.filter(ref => ref.target.id === sourceSessionId && sourceRunId &&
    (ref.runId === sourceRunId || ref.continuationOf === sourceRunId))
  const warnings = []
  if (!links.some(ref => contribution(ref) && ref.runId === sourceRunId)) {
    warnings.push({ code: 'missing_preparation_turn', message: 'The original preparation turn is unconfirmed or missing.' })
  }
  if (links.length !== refs.length) warnings.push({ code: 'unmatched_preparation_reference' })
  if (links.some(ref => ref.kind === 'reservation')) warnings.push({ code: 'unconfirmed_start' })
  const section = await withUsage(ctx, { key: 'preparation', label: 'Preparation', warnings }, links, sourceRunId)
  section.sections = await reviews
  return section
}

const priorAttempt = (section, attempt, refs) => {
  const links = attempt?.outsideWorkspace ? [] : refs.filter(ref => ref.kind === 'prior' &&
    (!ref.executionId || !attempt?.executionId || lower(ref.executionId) === lower(attempt.executionId)))
  section.label = 'Prior attempt ' + (attempt?.number || refs[0].attempt)
  section.sources = sourceKeys(links)
  section.outcome ||= 'prior work'
  if (!links.some(ref => ref.target.type === 'epic') || !links.some(ref => ref.target.type === 'session' && ref.runId)) {
    section.warnings.push({ code: 'missing_prior_identity', message: 'Prior work has incomplete links in this workspace.' })
  }
  // A failed worker's fallback summary can contain its raw response.
  const handoff = attempt?.outsideWorkspace ? null : attempt?.handoff?.handoff
  section.detail = handoff?.trim().slice(0, 16384) || 'Prior work is excluded from this execution’s usage.'
  return section
}

const workerAttempt = (ctx, job, number, attempt, refs) => {
  const warnings = []
  const section = {
    key: 'attempt:' + number, label: 'Attempt ' + number + (number > 1 ? ' (retry)' : ''), warnings,
    outcome: attempt?.handoff?.outcome || attempt?.runStatus,
  }
  if (attempt?.prior || attempt?.outsideWorkspace || (attempt?.executionId && lower(attempt.executionId) !== ctx.group.id) ||
      (refs.some(ref => ref.kind === 'prior') && !refs.some(contribution))) {
    return priorAttempt(section, attempt, refs)
  }

  const links = refs.filter(ref => ref.kind !== 'prior' &&
    (!attempt?.sessionId || ref.target.id === attempt.sessionId) &&
    (!attempt?.runId || !ref.runId || ref.runId === attempt.runId || ref.continuationOf === attempt.runId))
  if (links.length !== refs.length) warnings.push({ code: 'unmatched_worker_reference' })
  if (!links.some(contribution)) {
    if (!attempt?.runId && !attempt?.launched && (job.stoppedBeforeLaunch || job.reason === 'Cancelled before launch')) {
      section.outcome = 'stopped before launch'
    } else if (!attempt?.runId && !attempt?.launched && (attempt?.unlaunched || job.state === 'launching')) {
      section.outcome = 'reserved'
    } else {
      if (section.outcome) section.detail = 'Recorded outcome was ' + section.outcome + '.'
      section.outcome = links.length && !attempt?.launched ? 'launch unconfirmed' : 'missing history'
      warnings.push({ code: 'missing_worker_turn', message: 'No confirmed worker turn is linked to this attempt.' })
    }
  } else if (!attempt) {
    warnings.push({ code: 'missing_attempt_history' })
  } else if (attempt.settledAt && !attempt.handoff?.outcome && attempt.runStatus === 'completed') {
    section.outcome = job.state === 'paused' ? 'cancelled' : 'no accepted handoff'
  }
  if (attempt?.finalRunId && !links.some(ref => contribution(ref) && ref.runId === attempt.finalRunId)) {
    warnings.push({ code: 'missing_final_worker_turn', message: 'The final worker turn has no confirmed link to this attempt.' })
  }
  return withUsage(ctx, section, links, attempt?.finalRunId || attempt?.runId)
}

const ticketSection = async (ctx, ticket, refs, reviews) => {
  const { id } = ticket
  const job = ctx.state.jobs?.[id] || {}
  const history = job.attempts || []
  const attempts = new Map(history.map(item => [item.number, item]))
  // Stopping can remove the launch intent from the job while its reservation
  // remains on disk. It did not consume an attempt or a turn.
  const released = refs.filter(ref => job.stoppedBeforeLaunch && ref.kind === 'reservation' && !attempts.has(ref.attempt))
  const numbers = new Set([...attempts.keys(), ...refs.filter(ref => !released.includes(ref)).map(ref => ref.attempt)])
  const sections = [...numbers].sort((a, b) => a - b).map(number =>
    workerAttempt(ctx, job, number, attempts.get(number), refs.filter(ref => ref.attempt === number)))
  if (job.stoppedBeforeLaunch) {
    sections.push({ key: 'reservation', label: 'Worker reservation', outcome: 'stopped before launch', sources: sourceKeys(released) })
  }
  if (ticket.disposition === 'completed' && !history.some(item => item.outsideWorkspace)) {
    const handoff = ticket.handoff?.trim() || job.handoff?.handoff?.trim()
    if (handoff && !history.some(item => item.handoff?.handoff?.trim() === handoff)) {
      sections.push({
        key: 'handoff', label: 'Prior handoff', outcome: 'prior work', detail: handoff.slice(0, 16384),
        sources: sourceKeys(refs.filter(ref => ref.kind === 'prior' && ref.executionId && ref.executionId === job.handoff?.executionId)),
      })
    }
  }
  const warnings = []
  if (!job.state) warnings.push({ code: 'missing_ticket_history' })
  if (!numbers.size && ticket.disposition === 'included' && ['completed', 'running', 'failed'].includes(job.state)) {
    warnings.push({ code: 'missing_attempt_history' })
  }
  const title = ticket.title || ctx.state.snapshot?.tickets?.[id]?.title || 'Ticket'
  return {
    key: 'ticket:' + id, label: title.slice(0, 512), detail: 'Ticket ' + id, outcome: job.state || 'unknown',
    warnings, sections: [...await Promise.all(sections), ...await reviews],
  }
}

// A decision can cover the epic itself or several tickets. Only saved Council
// relationships authorize resolution. A saved decision alone is still visible.
const blockerReviews = (ctx, refs, epicId) => {
  const byTarget = new Map()
  const councils = new Map()
  const record = (id, key) => {
    if (!byTarget.has(id)) byTarget.set(id, new Map())
    const entries = byTarget.get(id)
    if (!entries.has(key)) entries.set(key, { key })
    return entries.get(key)
  }
  for (const ref of refs) {
    const id = ref.target.id
    const target = ref.ticketId || epicId
    const review = record(target, 'review:' + id)
    if (!councils.has(id)) councils.set(id, { targets: new Set(), result: ctx.resolveReport('council', id) })
    review.council = councils.get(id)
    review.council.targets.add(target)
  }
  for (const [index, review] of (ctx.state.blockerReviews || []).entries()) {
    const key = 'review:' + lower(review.councilId)
    for (const id of review.ids?.length ? review.ids : [epicId]) {
      const linked = byTarget.get(id)?.get(key)
      const entry = linked || record(id, 'review:unlinked:' + index)
      entry.decision = review.decision || 'pending'
    }
  }
  const sections = id => Promise.all([...(byTarget.get(id)?.values() || [])].map(async ({ key, decision, council }) => {
    const shared = council?.targets.size > 1
    const section = { key, label: shared ? 'Shared blocker review' : 'Blocker review', outcome: decision || 'unknown' }
    if (shared) section.detail = 'This Council is included under multiple items and counted once in the execution total.'
    if (council) {
      try { section.reports = [await council.result] }
      catch { section.warnings = [{ code: 'council_unavailable' }] }
      if (!decision) section.outcome = section.reports?.[0]?.report?.outcome || 'unknown'
    } else {
      section.warnings = [{ code: 'missing_council_reference', message: 'No Council report is linked to this review.' }]
    }
    return section
  }))
  return { byTarget, sections }
}

const report = async ctx => {
  const { group, state } = ctx
  const epicId = state.ready.epicId
  const tickets = new Map((state.plan?.tickets || []).map(ticket => [ticket.id, ticket]))
  const workers = new Map()
  const preparationRefs = []
  const reviewRefs = []
  const warnings = []
  for (const ref of group.references) {
    if (ref.kind === 'navigation') continue
    const prior = ref.kind === 'prior'
    if (ref.epicId !== epicId || (!prior && lower(ref.executionId) !== group.id)) {
      warnings.push({ code: 'unmatched_execution_reference' })
      continue
    }
    if (!prior && ref.role === 'preparation' && ref.target.type === 'session') {
      preparationRefs.push(ref)
    } else if (ref.role === 'worker' && ref.ticketId && ref.attempt &&
        (ref.target.type === 'session' || (prior && ref.target.type === 'epic'))) {
      if (!workers.has(ref.ticketId)) workers.set(ref.ticketId, [])
      workers.get(ref.ticketId).push(ref)
    } else if (ref.role === 'blocker_review' && ref.target.type === 'council' && contribution(ref)) {
      reviewRefs.push(ref)
    }
  }
  const reviews = blockerReviews(ctx, reviewRefs, epicId)
  for (const id of [...Object.keys(state.jobs || {}), ...workers.keys(), ...reviews.byTarget.keys()]) {
    if (!/^[a-z0-9_-]{1,128}$/i.test(id)) {
      warnings.push({ code: 'invalid_ticket_reference' })
      continue
    }
    if (id !== epicId && !tickets.has(id)) tickets.set(id, { id })
  }
  const sections = await Promise.all([
    preparation(ctx, preparationRefs, reviews.sections(epicId)),
    ...[...tickets.values()].map(ticket => ticketSection(ctx, ticket, workers.get(ticket.id) || [], reviews.sections(ticket.id))),
  ])
  return { key: 'epic', label: 'Epic execution', detail: 'Epic ' + epicId, outcome: group.status || 'unknown', warnings, sections }
}

module.exports = report
