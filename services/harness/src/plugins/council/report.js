const list = value => Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : []
const memberId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id)
const roundNumber = number => Number.isSafeInteger(number) && number > 0
const metric = (key, label, value, unit = key) => ({ key, label, value, unit })
const phases = ['answer', 'match', 'review', 'clarify', 'investigate', 'vote', 'proposal', 'ballot']
const roundPhases = ['vote', 'proposal', 'ballot']
const details = value => {
  const text = typeof value === 'string' ? value.trim() : ''
  return text ? { detail: text.length > 16384 ? text.slice(0, 16381) + '...' : text } : {}
}

const vote = ballot => {
  if (ballot.valid === false) return 'invalid'
  if (ballot.humanRequired) return 'human_required'
  if (ballot.approve === true) return 'approved'
  if (ballot.approve === false) return 'rejected'
  return 'unknown'
}

const counts = actions => {
  const count = predicate => actions.filter(predicate).length
  const recorded = phase => count(action => action.phase === phase && action.recorded)
  return [
    metric('answers', 'Answers', recorded('answer')),
    metric('matches', 'Matching turns', recorded('match'), 'turns'),
    metric('reviews', 'Reviews', recorded('review')),
    metric('clarifications', 'Clarifications', recorded('clarify')),
    metric('investigations', 'Investigations', recorded('investigate')),
    metric('votes', 'Proposal votes', actions.reduce((sum, action) => sum + (action.votes?.length || 0), 0)),
    metric('proposals', 'Proposals', recorded('proposal')),
    metric('ballots', 'Ballots', recorded('ballot')),
    metric('approvals', 'Approvals', count(action => action.vote === 'approved')),
    metric('rejections', 'Rejections', count(action => action.vote === 'rejected')),
    metric('failed', 'Failed turns', count(action => action.status === 'failed'), 'turns'),
  ]
}

// State describes the deliberation. Only group references can supply billable pairs.
const collect = (state, group, warnings) => {
  const participants = new Map()
  const rounds = new Set()
  const participant = (role, id) => {
    const key = role === 'matcher' ? role : role + ':' + id
    if (!participants.has(key)) participants.set(key, { key, role, id, actions: new Map(), refs: [] })
    return participants.get(key)
  }
  const member = id => participant('member', id)
  const action = (owner, phase, number) => {
    const key = phase + ':' + number
    if (!owner.actions.has(key)) owner.actions.set(key, { key, phase, number, refs: [], warnings: [] })
    if (roundPhases.includes(phase)) rounds.add(number)
    return owner.actions.get(key)
  }

  for (const configured of list(state.configuration?.members)) {
    if (memberId(configured.id)) member(configured.id).name = configured.name
  }
  const session = (saved, role, id) => {
    if (role !== 'matcher' && !memberId(id)) {
      warnings.push({ code: 'missing_member_id' })
      return
    }
    const owner = participant(role, id)
    owner.saved = saved
    owner.name = saved.name || owner.name
    const turns = list(saved.turns)
    if (role === 'member') {
      const answer = action(owner, 'answer', 1)
      answer.recorded = Boolean(saved.answer)
      answer.detail = saved.answer
    } else if (!turns.length) {
      turns.push({ ...saved, phase: role === 'matcher' ? 'match' : 'review' })
    }
    for (const turn of turns) {
      const match = /^([a-z]+)(?:_(\d+))?$/.exec(turn.phase)
      if (!match || !phases.includes(match[1]) || !roundNumber(Number(match[2] || 1))) {
        warnings.push({ code: 'unknown_member_phase' })
        continue
      }
      const item = action(owner, match[1], Number(match[2] || 1))
      if (typeof turn.status === 'string' && turn.status.trim()) item.status = turn.status.trim().slice(0, 512)
      item.runId = turn.runId
      if (!['proposal', 'ballot'].includes(item.phase) && turn.status === 'completed') item.recorded = true
    }
  }
  // Merge earlier turns under the same seat before applying its current status.
  for (const saved of list(state.retired)) {
    if (saved.memberId) session(saved, 'reviewer', saved.memberId)
    else session(saved, 'member', saved.id)
  }
  for (const saved of list(state.members)) session(saved, 'member', saved.id)
  for (const saved of list(state.reviewers)) session(saved, 'reviewer', saved.memberId)
  if (state.matcher) session(state.matcher, 'matcher')

  for (const review of list(state.reviews)) {
    if (!memberId(review.memberId)) continue
    const item = action(participant('reviewer', review.memberId), 'review', 1)
    item.recorded = true
    item.detail = list(review.assessments).map(entry => `${entry.proposalId} · ${entry.reason}`).join('\n')
  }

  for (const ref of group.references) {
    if (ref.target.type !== 'session' || !['member', 'reviewer', 'matcher'].includes(ref.role) ||
        !['contribution', 'reservation'].includes(ref.kind)) continue
    if ((ref.role !== 'matcher' && !memberId(ref.memberId)) || !phases.includes(ref.phase) || !roundNumber(ref.round)) {
      warnings.push({ code: 'incomplete_member_reference' })
      continue
    }
    const owner = participant(ref.role, ref.memberId)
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
    } else if (proposal || (proposal === undefined && !round.votes && !round.resolutions)) {
      warnings.push({ code: 'missing_proposal', message: `Round ${number} has no attributed proposal.` })
    }

    for (const entry of list(round.votes)) {
      if (!memberId(entry.memberId)) {
        warnings.push({ code: 'missing_voter' })
        continue
      }
      const item = action(member(entry.memberId), 'vote', number)
      item.recorded = true
      item.votes ??= []
      item.votes.push(entry)
    }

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
  const roster = [...participants.values()].map(owner => {
    const items = [...owner.actions.values()].sort((a, b) =>
      a.number - b.number || phases.indexOf(a.phase) - phases.indexOf(b.phase))
    for (const item of items) prepare(owner, item, group.status === 'running')
    return { key: owner.key, role: owner.role, id: owner.id, name: owner.name, saved: owner.saved, items }
  })
  return { roster, rounds: [...rounds].sort((a, b) => a - b) }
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
  const { roster, rounds } = collect(state, group, warnings)
  const members = roster.filter(owner => owner.role === 'member')
  const history = new Map(list(state.rounds).map(round => [round.number, round]))
  const ideas = new Map(list(state.proposals).map(proposal => [proposal.id, proposal]))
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
    const detail = item.votes ? item.votes.map(entry =>
      `${entry.proposalId} · ${entry.decision} · ${entry.reason}`).join('\n') : item.detail
    const decision = ['resolve', 'escalate', 'revise'].includes(item.decision) ? item.decision : null
    const phase = item.phase[0].toUpperCase() + item.phase.slice(1)
    return {
      key: item.key, label: `Round ${item.number} · ${phase}${decision ? ' · ' + decision : ''}`,
      outcome: item.vote || item.status || (item.recorded ? 'recorded' : running ? 'pending' : 'unknown'),
      ...details(detail),
      sources: item.refs.map(ref => ref.key), usage: branch, warnings: item.warnings,
    }
  }

  const actions = roster.flatMap(owner => owner.items)
  const sections = roster.map(async ({ key, role, id, name, saved, items }) => ({
    key, label: role === 'matcher' ? 'Matcher' : role === 'reviewer' ? 'Reviewer for ' + id
      : typeof name === 'string' && name.trim() ? name.trim().slice(0, 512) : id,
    metrics: counts(items), warnings: saved ? [] : [{ code: 'missing_member_history' }],
    rows: await Promise.all(items.map(actionRow)),
  }))
  const rows = rounds.map(async number => {
    const round = history.get(number)
    const items = actions.filter(item => item.number === number)
    const issues = []
    const ballots = items.filter(item => item.phase === 'ballot' && item.recorded)
    if (round?.proposal && !running && ballots.length < members.length) issues.push({ code: 'incomplete_ballots' })
    let outcome = running && number === rounds.at(-1) ? 'running' : 'incomplete'
    if (number === rounds.at(-1) && ['stopped', 'failed', 'human_required'].includes(group.status)) outcome = group.status
    else if (!round?.proposal && round?.endedAt && !ballots.length) outcome = 'no_proposal'
    else if (ballots.some(item => item.vote === 'rejected')) outcome = 'rejected'
    else if (ballots.some(item => item.vote === 'human_required')) outcome = 'human_required'
    else if (ballots.length && ballots.length === members.length && ballots.every(item => item.vote === 'approved')) {
      outcome = 'approved'
    }
    const resolutions = list(round?.resolutions).map(entry => {
      const idea = ideas.get(entry.proposalId)
      const source = idea?.origin === 'harness' ? 'Harness' : idea?.proposerId
      return [entry.proposalId, source, entry.outcome, entry.included ? 'included' : 'excluded', idea?.text, entry.reason]
        .filter(Boolean).join(' · ')
    })
    return {
      key: 'round:' + number, label: 'Round ' + number, outcome, metrics: counts(items),
      ...details(resolutions.join('\n')),
      usage: await expand(items, issues), warnings: issues,
    }
  })

  if (!members.length) warnings.push({ code: 'missing_members' })
  if (!rounds.length && group.status === 'agreed') warnings.push({ code: 'missing_rounds' })
  const metrics = [metric('members', 'Members', members.length), metric('rounds', 'Rounds', rounds.length), ...counts(actions)]
  if (Array.isArray(state.proposals)) metrics.push(metric('ideas', 'Candidate ideas', ideas.size))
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
