const settings = require('./config')

const seat = (member, phase, error) => ({
  memberId: member.id, name: settings.memberName(member),
  provider: member.provider, model: member.model, phase, error,
})

// Only a failed seat is replaceable. A stop, a disagreement, or a failure in
// the coordinator itself must never become a way to repeat a decision.
const failedSeats = run => {
  if (run?.status !== 'failed' || run.epicBlocker || !run.cycleKey) return []
  if (!/^(answer|review|clarify|investigate|(vote|proposal|ballot)_\d+)$/.test(run.phase)) return []
  return run.members.flatMap(member => {
    const participant = run.phase === 'review' && !member.error
      ? run.reviewers.find(item => item.memberId === member.id)
      : member
    if (!participant) return []
    // Earlier coordinators only recorded a repeated parse failure on the run.
    const invalid = run.reason?.startsWith(`${participant.id} returned an invalid ${run.phase} response twice.`)
    const error = participant.error || (invalid && run.reason)
    return error ? [seat(member, run.phase, error)] : []
  })
}

const recovery = (run, seats) => seats.length
  ? { token: [run.id, run.endedAt, run.retries || 0].join('/'), seats }
  : null

// Keep seat identity and instructions server-owned. A different provider
// starts with its own options, never the previous provider's credentials or flags.
const retryMembers = (members, info, body) => {
  settings.keys(body, ['token', 'replacements'], 'seat retry')
  if (!info || info.token !== body.token) throw settings.fail('This failure is no longer current. Refresh the run.', 409)
  if (!Array.isArray(body.replacements)) throw settings.fail('Expected a list of replacements')
  const available = new Set(info.seats.map(item => item.memberId))
  const replacements = new Map()
  for (const item of body.replacements) {
    settings.keys(item, ['memberId', 'provider', 'model', 'codex', 'claude', 'grok'], 'seat replacement')
    const { memberId, ...target } = item
    if (!available.delete(memberId)) throw settings.fail('Each replacement must identify a different failed seat')
    replacements.set(memberId, target)
  }
  const next = members.map(member => {
    const target = replacements.get(member.id)
    if (!target) return member
    const { id, name, prompt } = member
    return { id, name, prompt, ...target }
  })
  return settings.normalize({ members: next }).members
}

module.exports = { seat, failedSeats, recovery, retryMembers }
