const path = require('node:path')
const { readJson } = require('../jsonFile')
const { matches, UUID, SESSION, names, storagePath, groupId } = require('./layout')
const { referenceEntry } = require('./references')

// Outstanding conversions have no reference files yet. Index only navigation
// hints, never synthetic contributions. Publication replaces all these rows.
const locations = new Map([
  ['council', 'council/runs'],
  ['vision', 'vision-mode/runs'],
  ['epic', 'epic-executions'],
])

const legacyNavigation = (workspaceId, writeDir) => {
  const directory = type => storagePath(writeDir, path.join(writeDir, locations.get(type)))
  const read = (node, id = node.id) => {
    if (!locations.has(node.type) || groupId(id) !== node.id) return null
    const state = readJson(storagePath(writeDir, path.join(directory(node.type), id + '.json')))
    return state?.workspaceId === workspaceId && groupId(state.id) === node.id ? state : null
  }
  const load = (sink, parent, id) => {
    const run = read(parent, id)
    if (!run) return
    const seen = new Set()
    const link = (target, role, fields = {}) => {
      if (!matches(target.id, target.type === 'session' ? SESSION : UUID)) return
      if (target.type !== 'session') target.id = groupId(target.id)
      sink.attempt(() => {
        const entry = referenceEntry({ workspaceId, ...parent }, target, { kind: 'navigation', role, ...fields })
        if (seen.has(entry.key)) return
        seen.add(entry.key)
        sink.add(parent, target, { ...entry, key: 'legacy:' + entry.key, legacyId: run.id })
      })
    }
    const session = (id, role, fields) => link({ type: 'session', id }, role, fields)
    if (parent.type === 'council') {
      session(run.sidebarOrigin?.sessionId, 'source')
      for (const member of run.members || []) session(member.sessionId, 'member', { memberId: member.id })
    } else if (parent.type === 'vision') {
      session(run.sourceSessionId, 'source')
      for (const cycle of run.cycles || []) {
        const scope = { cycle: cycle.number, attempt: cycle.attempt || 1 }
        link({ type: 'council', id: cycle.council?.runId }, 'council', scope)
        for (const summary of cycle.summaries || []) {
          session(summary.sessionId, 'summarizer', { ...scope, memberId: summary.memberId })
        }
        session(cycle.implementation?.sessionId, 'implementer', scope)
        session(cycle.changelog?.sessionId, 'changelog', scope)
      }
    } else {
      session(run.sourceSessionId, 'preparation')
      for (const review of run.blockerReviews || []) link({ type: 'council', id: review.councilId }, 'blocker_review')
      for (const job of Object.values(run.jobs || {})) {
        for (const attempt of job.attempts || []) {
          if (!attempt.prior && (!attempt.executionId || attempt.executionId === run.id)) session(attempt.sessionId, 'worker')
        }
      }
    }
  }
  const scan = (sink, published) => {
    for (const type of locations.keys()) {
      for (const name of names(directory(type))) {
        if (!name.endsWith('.json') || !matches(name.slice(0, -5), UUID)) continue
        const id = name.slice(0, -5)
        const parent = { type, id: groupId(id) }
        sink.attempt(() => {
          if (!published(parent)) load(sink, parent, id)
        })
      }
    }
  }
  return { read, load, scan }
}

module.exports = { legacyNavigation }
