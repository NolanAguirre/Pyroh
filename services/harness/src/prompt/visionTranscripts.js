const path = require('node:path')
const paths = require('../store/paths')
const { SESSION, UUID, matches } = require('../store/groups/layout')

// The run's sessions/ files are references. The events and turns live in
// the linked sessions, including those of councils convened during a cycle.
const visionTranscripts = run => {
  const sessions = new Set([run.sourceSessionId])
  const councils = new Set()
  for (const cycle of run.cycles || []) {
    for (const summary of cycle.summaries || []) sessions.add(summary.sessionId)
    sessions.add(cycle.implementation?.sessionId)
    sessions.add(cycle.changelog?.sessionId)
    if (matches(cycle.council?.runId, UUID)) councils.add(cycle.council.runId)
  }
  for (const id of councils) {
    try {
      const council = require('../store/councilStore').forWorkspace(run.workspaceId).read(id)
      if (!council) continue
      for (const member of council.members || []) sessions.add(member.sessionId)
      for (const reviewer of council.reviewers || []) sessions.add(reviewer.sessionId)
      sessions.add(council.matcher?.sessionId)
    } catch {
      // A missing or damaged council must not hide the rest of the run.
    }
  }
  const directories = []
  for (const id of sessions) {
    if (!matches(id, SESSION)) continue
    const location = paths.locateSession(id)
    if (location && (!location.workspaceId || location.workspaceId === run.workspaceId)) {
      directories.push(path.resolve(location.dir))
    }
  }
  return directories
}

module.exports = { visionTranscripts }
