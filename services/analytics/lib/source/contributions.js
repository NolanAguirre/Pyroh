const { createCache } = require('../../../harness/src/store/groups/relationshipCache')
const { createGroupStore } = require('../../../harness/src/store/groups')
const { harnessWriteDir } = require('../config')
const { runKeyOf } = require('../aggregate/stats')

const groupTypes = ['vision', 'council', 'epic']

// A source chat can launch a workflow and continue independently. Only
// contribution links for the exact turn identify work done by the group.
const workspaceModes = (workspaceId) => {
  const modes = new Map()
  const add = (type, sessionId, entry) => {
    if (entry.kind !== 'contribution' || !entry.runId) return
    const mode = type === 'vision' && entry.role === 'implementer' ? 'implementation'
      : type === 'epic' ? 'epicImplementation' : type
    modes.set(runKeyOf({ sessionId, runId: entry.runId }), mode)
  }

  try {
    const complete = createCache(workspaceId, harnessWriteDir).snapshot((db, status) => {
      if (status.failures || status.active) return false
      const rows = db.prepare(`
        SELECT parent_type, child_id, entry FROM edge
        WHERE parent_type IN (?, ?, ?) AND child_type = 'session' AND child_run <> ''
      `)
      for (const row of rows.iterate(...groupTypes)) add(row.parent_type, row.child_id, JSON.parse(row.entry))
      return true
    })
    if (complete) return modes
  } catch {
    // The derived index may be absent. Reports must never seed or repair it.
  }

  modes.clear()
  const groups = createGroupStore(workspaceId, harnessWriteDir)
  const warn = error => console.warn('Analytics group data unavailable', workspaceId, error.message)
  for (const type of groupTypes) {
    try {
      for (const id of groups.listIds(type, warn)) {
        try {
          for (const ref of groups.group(type, id).listReferences('session', warn)) {
            for (const entry of ref.entries) add(type, ref.target.id, entry)
          }
        } catch (error) { warn(error) }
      }
    } catch (error) { warn(error) }
  }
  return modes
}

const loadContributionModes = (calls, runs) => {
  const workspaces = new Set(runs.map(run => run.workspaceId))
  for (const call of calls) workspaces.add(call.workspaceId)
  const modes = new Map()
  for (const id of workspaces) {
    if (/^w_[A-Za-z0-9]{1,126}$/.test(id)) modes.set(id, workspaceModes(id))
  }
  return modes
}

module.exports = { loadContributionModes }
