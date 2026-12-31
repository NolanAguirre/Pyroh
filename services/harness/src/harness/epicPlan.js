const { createHash } = require('node:crypto')
const { isPath } = require('./epicWorker')
const { validateResolutions } = require('./epicResolutions')
const workspaces = require('./epicWorkspace')

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PREFIX = 'EPIC PREPARATION READY\n'
const PART_PREFIX = 'EPIC PREPARATION PART\n'
const COMMENT_LIMIT = 20000
const MAX_PARTS = 480
const MAX_TICKETS = 500
const digest = value => createHash('sha256').update(value).digest('hex')
const cardDigest = item => digest(JSON.stringify([
  item.id, item.boardId, item.parentId, item.columnId, item.epic, Boolean(item.archivedAt), item.title, item.description || '',
]))
const fail = message => { throw Object.assign(new Error(`Epic preparation: ${message}`), { status: 409 }) }
const text = (value, name, required = true) => {
  if (typeof value !== 'string' || value.length > 48000 || (required && !value.trim())) fail(`invalid ${name}`)
}
const strings = (value, name) => {
  if (!Array.isArray(value) || value.length > 500) fail(`invalid ${name}`)
  for (const item of value) text(item, name)
}
const ids = (value, name) => {
  strings(value, name)
  if (new Set(value).size !== value.length || value.some(id => !UUID.test(id))) fail(`invalid ${name} IDs`)
}
const validateReady = (sessionId, ready) => {
  if (!ready || Object.keys(ready).sort().join(',') !== 'boardId,epicId,preparationCommentId,preparationSessionId,status' ||
      ready.status !== 'epic_prepared' || ready.preparationSessionId !== sessionId ||
      !['boardId', 'epicId', 'preparationCommentId'].every(key => typeof ready[key] === 'string' && UUID.test(ready[key]))) fail('invalid READY identity')
}
const validateIdentity = (plan, ready, version) => {
  if (!plan || plan.version !== version || plan.boardId !== ready.boardId || plan.epicId !== ready.epicId ||
      plan.preparationSessionId !== ready.preparationSessionId) fail('plan identity mismatch')
}
const validateScope = plan => {
  if (!Array.isArray(plan.tickets) || !plan.tickets.length || plan.tickets.length > MAX_TICKETS) fail('missing or oversized ticket scope')
  const byId = new Map()
  for (const ticket of plan.tickets) {
    if (!ticket || typeof ticket.id !== 'string' || !UUID.test(ticket.id) || ticket.id === plan.epicId || byId.has(ticket.id)) fail('invalid or repeated ticket identity')
    byId.set(ticket.id, ticket)
  }
  return byId
}
const validate = (plan, ready) => {
  validateIdentity(plan, ready, 1)
  text(plan.scope, 'epic scope')
  strings(plan.exclusions, 'exclusions')
  strings(plan.constraints, 'constraints')
  ids(plan.pauseBefore, 'pauseBefore')
  ids(plan.pauseAfter, 'pauseAfter')
  if (!Number.isInteger(plan.maxConcurrency) || plan.maxConcurrency < 1 || plan.maxConcurrency > 3) fail('concurrency must be between one and three')
  if (!Array.isArray(plan.unresolvedQuestions) || plan.unresolvedQuestions.length) fail('unresolved questions')
  const byId = validateScope(plan)
  validateResolutions(plan.blockerResolutions, plan)
  for (const ticket of plan.tickets) {
    if (ticket.workspaceId !== undefined && !workspaces.validId(ticket.workspaceId)) fail(`invalid workspace ID: ${ticket.id}`)
    if (ticket.cwd !== undefined || ticket.workspacePath !== undefined) fail('use a registered workspaceId for ticket placement')
    text(ticket.title, 'ticket title')
    text(ticket.description, 'ticket description', false)
    text(ticket.reason, 'inclusion reason', ticket.disposition !== 'included')
    text(ticket.handoff, 'prepared handoff', ticket.disposition === 'completed')
    if (ticket.blockedReason !== undefined || ticket.retryResolution !== undefined) {
      if (ticket.disposition !== 'included' || (ticket.blockedReason !== undefined && ticket.retryResolution !== undefined)) {
        fail(`invalid ticket hold or retry: ${ticket.id}`)
      }
    }
    if (ticket.blockedReason !== undefined) text(ticket.blockedReason, 'blocked reason')
    if (ticket.retryResolution !== undefined) {
      const fix = ticket.retryResolution
      if (!fix || fix.attempt !== 1 || !['prerequisite', 'revised', 'resolved'].includes(fix.kind)) fail(`invalid retry resolution: ${ticket.id}`)
      text(fix.evidence, 'blocker resolution evidence')
      if (fix.kind === 'prerequisite' && (typeof fix.prerequisiteId !== 'string' || !UUID.test(fix.prerequisiteId))) {
        fail(`invalid prerequisite ID: ${ticket.id}`)
      }
    }
    if (!['included', 'excluded', 'completed'].includes(ticket.disposition) ||
        typeof ticket.archived !== 'boolean' || typeof ticket.external !== 'boolean' ||
        typeof ticket.exclusive !== 'boolean' || typeof ticket.requiresVerification !== 'boolean') fail(`invalid ticket disposition or boundaries: ${ticket.id}`)
    if ((ticket.archived || ticket.external) && ticket.disposition === 'included') fail('archived and external work cannot be launched')
    ids(ticket.dependencies, 'dependencies')
    strings(ticket.ownedPaths, 'owned paths')
    strings(ticket.excludedPaths, 'excluded paths')
    if ([...ticket.ownedPaths, ...ticket.excludedPaths].some(value => !isPath(value))) fail('ownership must use normalized literal repository paths')
    strings(ticket.acceptanceCriteria, 'acceptance criteria')
    strings(ticket.constraints, 'ticket constraints')
    if (ticket.disposition === 'included' && (!ticket.description.trim() || !ticket.acceptanceCriteria.length ||
        new Set(ticket.acceptanceCriteria).size !== ticket.acceptanceCriteria.length)) fail('included tickets need scope and unique acceptance criteria')
  }
  for (const id of plan.pauseBefore) {
    if (byId.get(id)?.disposition !== 'included') fail('pause point must name an included ticket')
  }
  for (const id of plan.pauseAfter) {
    if (!['included', 'completed'].includes(byId.get(id)?.disposition)) fail('pauseAfter must name included or completed work')
  }
  const visiting = new Set()
  const visited = new Set()
  const visit = ticket => {
    if (visiting.has(ticket.id)) fail('dependency cycle')
    if (visited.has(ticket.id)) return
    visiting.add(ticket.id)
    for (const id of ticket.dependencies) {
      const dependency = byId.get(id)
      if (!dependency) fail(`dependency ${id} must be explicitly recorded`)
      if (ticket.disposition === 'included' && dependency.disposition === 'excluded' && !ticket.blockedReason) fail(`unfinished excluded dependency ${id}`)
      visit(dependency)
    }
    visiting.delete(ticket.id)
    visited.add(ticket.id)
  }
  for (const ticket of plan.tickets) visit(ticket)
  return plan
}

const parse = (body, ready) => {
  if (typeof body !== 'string' || !body.startsWith(PREFIX) || body.length > MAX_PARTS * COMMENT_LIMIT) fail('READY comment must contain a bounded JSON execution plan')
  let plan
  try { plan = JSON.parse(body.slice(PREFIX.length)) } catch { fail('invalid plan JSON') }
  return validate(plan, ready)
}

module.exports = { UUID, PREFIX, PART_PREFIX, COMMENT_LIMIT, MAX_PARTS, MAX_TICKETS, digest, cardDigest,
  validateReady, validateIdentity, validateScope, validate, parse }
