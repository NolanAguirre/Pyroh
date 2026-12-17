const list = value => Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : []
const memberId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id)
const roundNumber = number => Number.isSafeInteger(number) && number > 0
const metric = (key, label, value, unit = key) => ({ key, label, value, unit })
const phases = ['answer', 'proposal', 'ballot']

const vote = ballot => {
  if (ballot.valid === false) return 'invalid'
  if (ballot.humanRequired) return 'human_required'
  if (ballot.approve === true) return 'approved'
  if (ballot.approve === false) return 'rejected'
  return 'unknown'
}

const counts = actions => {
  const count = predicate => actions.filter(predicate).length
  return [
    metric('answers', 'Answers', count(action => action.phase === 'answer' && action.recorded)),
    metric('proposals', 'Proposals', count(action => action.phase === 'proposal' && action.recorded)),
    metric('ballots', 'Ballots', count(action => action.phase === 'ballot' && action.recorded)),
    metric('approvals', 'Approvals', count(action => action.vote === 'approved')),
    metric('rejections', 'Rejections', count(action => action.vote === 'rejected')),
    metric('failed', 'Failed turns', count(action => action.status === 'failed'), 'turns'),
  ]
}

// State describes the deliberation. Only group references can supply billable pairs.
const collect = (state, group, warnings) => {
  const members = new Map()
  const rounds = new Set()
  const member = id => {
    if (!members.has(id)) members.set(id, { id, actions: new Map(), refs: [] })
    return members.get(id)
  }
  const action = (owner, phase, number) => {
    const key = phase + ':' + number
    if (!owner.actions.has(key)) owner.actions.set(key, { key, phase, number, refs: [], warnings: [] })
    if (phase !== 'answer') rounds.add(number)
    return owner.actions.get(key)
  }

  for (const configured of list(state.configuration?.members)) {
    if (memberId(configured.id)) member(configured.id).name = configured.name
  }
  for (const saved of list(state.members)) {
    if (!memberId(saved.id)) {
      warnings.push({ code: 'missing_member_id' })
      continue
    }
    const owner = member(saved.id)
    owner.saved = saved
    owner.name = saved.name || owner.name
    const answer = action(owner, 'answer', 1)
    answer.recorded = Boolean(saved.answer)
    answer.detail = saved.answer
    for (const turn of list(saved.turns)) {
      const match = /^(answer|proposal|ballot)(?:_(\d+))?$/.exec(turn.phase)
      if (!match || !roundNumber(Number(match[2] || 1))) {
        warnings.push({ code: 'unknown_member_phase' })
        continue
      }
      const item = action(owner, match[1], Number(match[2] || 1))
      if (typeof turn.status === 'string' && turn.status.trim()) item.status = turn.status.trim().slice(0, 512)
      item.runId = turn.runId
      if (item.phase === 'answer' && turn.status === 'completed') item.recorded = true
    }
  }

  for (const ref of group.references) {
    if (ref.target.type !== 'session' || ref.role !== 'member' ||
        !['contribution', 'reservation'].includes(ref.kind)) continue
    if (!memberId(ref.memberId) || !phases.includes(ref.phase) || !roundNumber(ref.round)) {
      warnings.push({ code: 'incomplete_member_reference' })
      continue
    }
    const owner = member(ref.memberId)
    owner.refs.push(ref)
    action(owner, ref.phase, ref.round).refs.push(ref)
  }

  for (const round of list(state.rounds)) {
    const { number, proposal } = round
    if (!roundNumber(number)) {
      warnings.push({ code: 'missing_round_number' })
      continue
    }
    rounds.add(number)
    if (memberId(proposal?.proposerId)) {
      const owner = member(proposal.proposerId)
      const item = action(owner, 'proposal', number)
      item.recorded = true
      item.detail = proposal.text
      item.decision = proposal.decision
      item.runId = proposal.runId || item.runId
    } else warnings.push({ code: 'missing_proposal', message: `Round ${number} has no attributed proposal.` })

    for (const ballot of list(round.ballots)) {
      if (!memberId(ballot.memberId)) {
        warnings.push({ code: 'missing_voter' })
        continue
      }
      const item = action(member(ballot.memberId), 'ballot', number)
      item.recorded = true
      item.vote = vote(ballot)
      item.runId = ballot.runId || item.runId
      if (ballot.valid !== false) item.detail = ballot.reason
      item.decision = ballot.vote
    }
  }
  const roster = [...members.values()].map(owner => {
    const items = [...owner.actions.values()].sort((a, b) =>
      a.number - b.number || phases.indexOf(a.phase) - phases.indexOf(b.phase))
    for (const item of items) prepare(owner, item, group.status === 'running')
    return { id: owner.id, name: owner.name, saved: owner.saved, items }
  })
  return { members: roster, rounds: [...rounds].sort((a, b) => a - b) }
}

const prepare = (owner, item, running) => {
  // Round one normally cites the independent answer. Keep both labels and
  // reuse its exact source, including any delivery continuations.
  if (item.runId) {
    const shared = owner.refs.filter(ref => ref.runId === item.runId || ref.continuationOf === item.runId)
    if (!shared.length) item.warnings.push({ code: 'missing_turn_reference' })
    else item.refs = [...new Set([...item.refs, ...shared])]
  }
  const active = running && (!item.status || item.status === 'running') && !item.recorded
  if (!item.refs.some(ref => ref.kind === 'contribution')) {
    item.warnings.push({ code: active ? 'pending_turn' : 'missing_turn' })
  } else if (item.refs.some(ref => ref.kind === 'reservation')) {
    item.warnings.push({ code: 'unconfirmed_start' })
  }
  if (!item.recorded && !active && item.status !== 'failed') {
    item.warnings.push({ code: 'missing_' + item.phase })
  }
}

const report = async ({ group, state, usage }) => {
  const warnings = []
  const { members, rounds } = collect(state, group, warnings)
  const running = group.status === 'running'
  const branches = new Map()
  const expand = async (actions, issues) => {
    const pairs = new Map()
    for (const ref of actions.flatMap(item => item.refs)) {
      if (ref.kind !== 'contribution') continue
      const sessionId = ref.target.id
      pairs.set(sessionId + ':' + ref.runId, { sessionId, runId: ref.runId, role: ref.role })
    }
    if (!pairs.size) return
    const key = JSON.stringify([...pairs.keys()].sort())
    try {
      if (!branches.has(key)) branches.set(key, usage.expand([...pairs.values()]))
      return await branches.get(key)
    } catch {
      issues.push({ code: 'usage_unavailable' })
    }
  }

  const actionRow = async item => {
    const branch = await expand([item], item.warnings)
    const detail = typeof item.detail === 'string' ? item.detail.trim() : ''
    const decision = ['resolve', 'escalate', 'revise'].includes(item.decision) ? item.decision : null
    const phase = item.phase[0].toUpperCase() + item.phase.slice(1)
    return {
      key: item.key, label: `Round ${item.number} · ${phase}${decision ? ' · ' + decision : ''}`,
      outcome: item.vote || item.status || (item.recorded ? 'recorded' : running ? 'pending' : 'unknown'),
      ...(detail ? { detail: detail.length > 16384 ? detail.slice(0, 16381) + '...' : detail } : {}),
      sources: item.refs.map(ref => ref.key), usage: branch, warnings: item.warnings,
    }
  }

  const actions = members.flatMap(owner => owner.items)
  const sections = members.map(async ({ id, name, saved, items }) => ({
    key: 'member:' + id, label: typeof name === 'string' && name.trim() ? name.trim().slice(0, 512) : id,
    metrics: counts(items), warnings: saved ? [] : [{ code: 'missing_member_history' }],
    rows: await Promise.all(items.map(actionRow)),
  }))
  const rows = rounds.map(async number => {
    const items = actions.filter(item => item.number === number)
    const issues = []
    const ballots = items.filter(item => item.phase === 'ballot' && item.recorded)
    if (!running && ballots.length < members.length) issues.push({ code: 'incomplete_ballots' })
    let outcome = running && number === rounds.at(-1) ? 'running' : 'incomplete'
    if (ballots.some(item => item.vote === 'rejected')) outcome = 'rejected'
    else if (ballots.some(item => item.vote === 'human_required')) outcome = 'human_required'
    else if (ballots.length && ballots.length === members.length && ballots.every(item => item.vote === 'approved')) {
      outcome = 'approved'
    }
    return {
      key: 'round:' + number, label: 'Round ' + number, outcome, metrics: counts(items),
      usage: await expand(items, issues), warnings: issues,
    }
  })

  if (!members.length) warnings.push({ code: 'missing_members' })
  if (!rounds.length && group.status === 'agreed') warnings.push({ code: 'missing_rounds' })
  const metrics = [metric('members', 'Members', members.length), metric('rounds', 'Rounds', rounds.length), ...counts(actions)]
  if (running && Number.isFinite(group.startedAt)) {
    metrics.push(metric('elapsed', 'Elapsed so far', Math.max(0, Date.now() - group.startedAt), 'ms'))
  } else if (!Number.isFinite(group.startedAt) || !Number.isFinite(group.endedAt)) {
    warnings.push({ code: 'missing_timing' })
  }
  return {
    key: 'council', label: state.epicBlocker ? 'Blocker review' : 'Council',
    outcome: group.status || 'unknown',
    ...(state.reason === 'Council stopped by the user' ? { detail: state.reason } : {}),
    metrics, warnings, rows: await Promise.all(rows),
    sections: await Promise.all(sections),
  }
}

module.exports = report
