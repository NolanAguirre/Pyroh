const path = require('node:path')
const paths = require('../paths')
const { readJson } = require('../jsonFile')
const { legacyNavigation } = require('./legacyNavigation')
const { UUID, RUN, matches, invalid, names, storagePath, targetIdentity } = require('./layout')
const { referenceEntry } = require('./references')

const identity = (workspaceId, value) => {
  const target = targetIdentity(workspaceId, value)
  if (value.runId == null) return target
  if (target.type !== 'session' || !matches(value.runId, RUN)) throw invalid('Invalid relationship turn')
  return { ...target, runId: value.runId }
}

const createSources = (workspaceId, writeDir) => {
  const root = paths.groupsDir(workspaceId, writeDir)
  const legacy = legacyNavigation(workspaceId, writeDir)
  let store
  const groups = () => store ??= require('./index').createGroupStore(workspaceId, writeDir)
  const identify = value => identity(workspaceId, value)
  const sessions = (...parts) => storagePath(writeDir, path.join(paths.sessionsDir(workspaceId, writeDir), ...parts))
  const sessionNode = (id, runId) => identify({ type: 'session', id, runId })
  const session = id => {
    const record = readJson(sessions(id, 'session.json'))
    if (record && (record.id !== id || (record.workspaceId != null && record.workspaceId !== workspaceId))) {
      throw invalid('Invalid session identity')
    }
    return record
  }
  const turn = ({ id, runId }) => {
    const record = readJson(sessions(id, 'runs', `${runId}.json`))
    if (record && (record.id !== runId || record.sessionId !== id ||
        (record.workspaceId != null && record.workspaceId !== workspaceId))) throw invalid('Invalid turn identity')
    return record
  }

  const exists = node => {
    if (node.type !== 'session') return Boolean(groups().group(node.type, node.id).read())
    return Boolean(session(node.id) && (!node.runId || turn(node)))
  }

  const addReference = (sink, parent, record) => {
    if (!record) return
    const target = targetIdentity(workspaceId, record.target)
    for (const input of record.entries) {
      const entry = referenceEntry({ workspaceId, ...parent }, target, input)
      sink.add(parent, entry.runId ? { ...target, runId: entry.runId } : target, entry)
    }
  }

  // Keep the child turn's historical parent even if the session later detaches.
  // A session-only link is navigation evidence, never proof of a particular turn.
  const addLineage = (sink, child, owner, run) => {
    if (run?.inherited) return
    const started = run?.lifecycleEvents?.find(item => item.type === 'started')?.event
    if (started && (started.sessionId !== child.id || started.runId !== child.runId ||
        (started.workspaceId != null && started.workspaceId !== workspaceId))) throw invalid('Invalid lineage identity')
    // A preparation may never produce an execution. Keep its review link
    // scoped to that turn, separately from membership and delegation.
    if (run?.mode === 'epic' && Array.isArray(run.epicReviews)) {
      const seen = new Set()
      for (const review of run.epicReviews) {
        if (!matches(review?.councilId, UUID)) continue
        const council = identify({ type: 'council', id: review.councilId })
        if (seen.has(council.id)) continue
        seen.add(council.id)
        sink.add(child, council, { key: `review:${child.id}:${child.runId}:${council.id}`,
          kind: 'navigation', role: 'blocker_review' })
      }
    }
    const record = run || owner
    const parentId = record.parentSessionId || started?.parentSessionId
    if (parentId === owner.parentSessionId && owner.parentWorkspaceId && owner.parentWorkspaceId !== workspaceId) return
    const parentRun = record.parentRunId || (started?.parentSessionId === parentId && started?.parentRunId) ||
      (owner.parentSessionId === parentId && owner.parentRunId) || undefined
    if (!parentId) {
      if (parentRun) throw invalid('Missing parent session')
      return
    }
    const parent = sessionNode(parentId, parentRun)
    const childKind = started?.childKind || owner.childKind || (parentRun ? 'delegation' : 'unknown')
    if (typeof childKind !== 'string') throw invalid('Invalid child kind')
    const entry = {
      key: `lineage:${child.id}:${child.runId || ''}`,
      kind: 'lineage',
      childKind,
      ...(run?.localCommand ? { localCommand: true } : {}),
      ...(owner.delegationDetached && !owner.delegationDetached.runIds?.includes(child.runId) ? { detached: true } : {}),
    }
    sink.add(parent, child, entry)
  }

  const loadSession = (sink, node) => {
    const owner = session(node.id)
    if (!owner) return
    const addTurn = child => {
      const run = turn(child)
      if (run) addLineage(sink, child, owner, run)
    }
    if (node.runId) return addTurn(node)
    sink.attempt(() => addLineage(sink, node, owner))
    for (const name of names(sessions(node.id, 'runs'))) {
      if (name.endsWith('.json')) sink.attempt(() => addTurn(sessionNode(node.id, name.slice(0, -5))))
    }
  }

  const loadGroup = (sink, parent, target) => {
    const group = groups().group(parent.type, parent.id)
    if (target) return addReference(sink, parent, group.readReference(target))
    for (const record of group.listReferences(undefined, sink.failed)) {
      sink.attempt(() => addReference(sink, parent, record))
    }
  }

  const replace = (sink, source) => {
    const node = identify(source.node)
    if (node.type === 'session') {
      sink.clearLineage(node)
      loadSession(sink, node)
    } else {
      const target = source.target && targetIdentity(workspaceId, source.target)
      sink.clearReferences(node, target)
      if (source.legacyId && !groups().group(node.type, node.id).read()) legacy.load(sink, node, source.legacyId)
      else loadGroup(sink, node, target)
    }
  }

  const scan = sink => {
    sink.attempt(() => {
      for (const type of names(storagePath(writeDir, root))) {
        sink.attempt(() => {
          for (const id of groups().listIds(type, sink.failed)) sink.attempt(() => loadGroup(sink, identify({ type, id })))
        })
      }
    })
    sink.attempt(() => legacy.scan(sink, node => groups().group(node.type, node.id).read()))
    sink.attempt(() => {
      for (const id of names(sessions())) sink.attempt(() => loadSession(sink, sessionNode(id)))
    })
  }

  return { exists, replace, scan }
}

module.exports = { createSources, identity }
