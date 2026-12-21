const { keys, text } = require('./config')

const requireValue = (condition, message) => {
  if (!condition) throw new Error(message)
}

const list = (value, label) => {
  requireValue(Array.isArray(value), `${label} must be an array`)
  return value
}

const references = (values, allowed, label) => {
  const seen = new Set()
  for (const id of list(values, label)) {
    requireValue(allowed.includes(id), `Unknown or disallowed id in ${label}`)
    requireValue(!seen.has(id), `Duplicate id in ${label}`)
    seen.add(id)
  }
  return values
}

const complete = (items, ids, field, label, validate) => {
  const entries = list(items, label)
  references(entries.map(item => item?.[field]), ids, label)
  requireValue(entries.length === ids.length, `Return exactly one entry for each required id in ${label}`)
  entries.forEach(validate)
  return entries
}

const concern = value => /^\s*USER INPUT NEEDED[ \t]*\r?\n\s*\S/i.test(value)
const hasConcern = value => /^\s*USER INPUT NEEDED\s*$/im.test(value)
const handoff = value => /^[#*\s]*NEXT STEP:[*\s]*\S/i.test(value) &&
  /^[#*\s]*Scope\b/im.test(value) && /^[#*\s]*Acceptance criteria\b/im.test(value)

const answer = (raw, vision) => {
  if (vision && concern(raw)) return { text: raw, concern: true }
  const value = JSON.parse(raw)
  keys(value, ['text', 'rationale'], 'answer')
  text(value.text, 'text', 50000)
  text(value.rationale, 'rationale', 10000)
  if (vision && hasConcern(value.text)) {
    requireValue(concern(value.text), 'Start the concern with USER INPUT NEEDED and explain the questions')
    return { text: value.text, concern: true }
  }
  if (vision) requireValue(handoff(value.text), 'A Vision proposal needs NEXT STEP, Scope and Acceptance criteria')
  return value
}

const review = (value, ids) => {
  keys(value, ['assessments'], 'review')
  return complete(value.assessments, ids, 'proposalId', 'assessments', item => {
    keys(item, ['proposalId', 'reason'], 'assessment')
    text(item.reason, 'assessment reason', 10000)
  })
}

const clarify = (value, peers, ids) => {
  keys(value, ['questions'], 'clarification')
  const questions = list(value.questions, 'questions')
  for (const question of questions) {
    keys(question, ['to', 'proposalId', 'text'], 'question')
    requireValue(peers.includes(question.to), 'Address a question to another original member')
    requireValue(ids.includes(question.proposalId), 'Unknown question proposalId')
    text(question.text, 'question text', 2000)
  }
  return questions
}

const investigate = (value, ids) => {
  keys(value, ['answers'], 'investigation')
  return complete(value.answers, ids, 'id', 'answers', item => {
    keys(item, ['id', 'answer'], 'answer')
    text(item.answer, 'answer', 10000)
  })
}

const escalation = value => {
  requireValue(typeof value.humanRequired === 'boolean', 'humanRequired must be a boolean')
  const questions = list(value.questions, 'questions')
  requireValue(questions.length <= 20 && Boolean(questions.length) === value.humanRequired,
    'Supply one to twenty concrete questions only when humanRequired is true')
  for (const question of questions) text(question, 'question', 2000)
  if (value.humanRequired) text(value.reason, 'reason for requesting user input', 10000)
  else requireValue(typeof value.reason === 'string' && value.reason.length <= 10000, 'reason must be text of at most 10000 characters')
}

const vote = (value, ids, completeVision = false) => {
  const fields = ['votes', 'humanRequired', 'questions', 'reason']
  if (completeVision) fields.push('visionComplete')
  keys(value, fields, 'voting response')
  complete(value.votes, ids, 'proposalId', 'votes', item => {
    keys(item, ['proposalId', 'decision', 'reason', 'dependsOn', 'conflictsWith', 'compatibleWith'], 'vote')
    requireValue(['approve', 'defer', 'deny'].includes(item.decision), 'Choose approve, defer or deny')
    text(item.reason, 'vote reason', 10000)
    const others = ids.filter(id => id !== item.proposalId)
    for (const field of ['dependsOn', 'conflictsWith', 'compatibleWith']) references(item[field], others, field)
  })
  const byId = new Map(value.votes.map(item => [item.proposalId, item]))
  for (const item of value.votes) {
    for (const id of [...item.dependsOn, ...item.compatibleWith]) {
      requireValue(!item.conflictsWith.includes(id) && !byId.get(id).conflictsWith.includes(item.proposalId),
        'Conflicting proposals cannot be dependencies or compatible')
    }
  }
  escalation(value)
  if (completeVision) {
    requireValue(typeof value.visionComplete === 'boolean', 'visionComplete must be a boolean')
    if (value.visionComplete) {
      requireValue(value.humanRequired && value.votes.every(item => item.decision === 'deny'),
        'Completion requires a request for new direction and no approved or deferred work')
    }
  }
  requireValue(value.visionComplete || !value.humanRequired || !ids.length || value.votes.some(item => item.decision === 'defer'),
    'Defer work that needs a user decision')
  return value
}

const proposal = (value, eligible, vision) => {
  keys(value, ['proposalIds', 'text'], 'proposal')
  const ids = references(value.proposalIds, eligible, 'proposalIds')
  requireValue(ids.length, 'Select at least one eligible proposal')
  text(value.text, 'proposal text', 50000 * ids.length)
  if (vision) requireValue(handoff(value.text) && !hasConcern(value.text), 'Return a complete Vision handoff without a request for user input')
  return value
}

const ballot = (raw, proposal) => {
  const value = JSON.parse(raw)
  keys(value, ['proposalId', 'sha256', 'approve', 'humanRequired', 'questions', 'reason'], 'ballot')
  requireValue(value.proposalId === proposal.id && value.sha256 === proposal.sha256, 'Copy the exact supplied proposalId and sha256')
  requireValue(typeof value.approve === 'boolean', 'approve must be a boolean')
  escalation(value)
  requireValue(!value.approve || !value.humanRequired, 'A ballot requesting user input cannot approve')
  if (!value.approve) text(value.reason, 'rejection reason', 10000)
  return { ...value, valid: true, raw }
}

module.exports = { answer, review, clarify, investigate, vote, proposal, ballot }
