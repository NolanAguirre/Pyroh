const sessionIndex = require('../store/sessionIndex')
const { createRelationshipIndex } = require('../store/groups/relationships')
const { SESSION, matches } = require('../store/groups/layout')
const { resumePoint, seatRecovery } = require('../plugins/vision/recovery')

const sessionEntry = id => ({ kind: 'session', id })
const sessionNode = id => ({ type: 'session', id })
const fallback = (session, contains) => {
  const parent = session.childKind !== 'fork' && session.parentSessionId
  const source = (session.mode === 'token-waste' && session.sourceSessionId) || parent
  return source && source !== session.id && contains(source) ? [sessionEntry(source)] : []
}

// A request owns the snapshot and all memoized associations. A missing group
// can drop a branch but must never break the session list or a direct URL.
const inWorkspace = (workspaceId, visit, options) => {
  let known = null
  const contains = id => {
    if (!matches(id, SESSION)) return false
    if (!known) known = sessionIndex.workspaceSessionIds(workspaceId)
    return known.has(id)
  }
  return createRelationshipIndex(workspaceId).navigation(contains, visit, options)
}

const describe = (graph, { parent, entry }, vision) => {
  const { role, memberId, cycle, attempt } = entry
  const state = parent.type === 'epic' && graph.state(parent)
  const title = state?.snapshot?.epic?.title
  return {
    kind: parent.type, id: state?.id || parent.id,
    ...vision,
    ...(role && { role }), ...(memberId && { memberId }),
    ...(cycle != null && { cycle }), ...(attempt != null && { attempt }),
    ...(entry.kind === 'prior' && { prior: true }),
    ...(typeof title === 'string' && { title }),
  }
}

const compare = (a, b) => a.rank - b.rank || b.path.length - a.path.length ||
  (a.cycle || 0) - (b.cycle || 0) || (a.attempt || 0) - (b.attempt || 0) ||
  a.key.localeCompare(b.key)

const resolver = graph => {
  const links = new Map()
  const visionDetails = new Map()
  const describeEdge = edge => {
    const { parent } = edge
    if (parent.type !== 'vision') return describe(graph, edge)
    if (!visionDetails.has(parent.id)) {
      const run = graph.state(parent)
      let point = null
      try {
        if (run?.status === 'failed') {
          const seats = seatRecovery(run, id => graph.state({ type: 'council', id }))
          point = resumePoint(run, seats)
        }
      } catch { /* Incomplete recovery data must not hide the group. */ }
      visionDetails.set(parent.id, {
        ...(Number.isFinite(run?.createdAt) && { createdAt: run.createdAt }),
        ...(point && { resume: point }),
      })
    }
    return describe(graph, edge, visionDetails.get(parent.id))
  }
  const members = node => {
    const key = node.type + ':' + node.id
    if (!links.has(key)) links.set(key, graph.members(node).paths.map(([edge]) => edge))
    return links.get(key)
  }
  const source = node => members(node).find(({ child, entry }) =>
    child.type === 'session' && ['source', 'preparation'].includes(entry.role))?.child.id

  const summarize = (vision, entry) => {
    if (entry.cycle == null) return []
    let council
    for (const edge of members(vision)) {
      if (edge.child.type !== 'council' || edge.entry.role !== 'council' ||
          edge.entry.cycle !== entry.cycle || edge.entry.attempt !== entry.attempt) continue
      council = { kind: 'council', id: edge.child.id }
      const member = entry.memberId && members(edge.child).find(({ child, entry: item }) =>
        child.type === 'session' && item.role === 'member' && item.memberId === entry.memberId)
      if (member) return [council, sessionEntry(member.child.id)]
    }
    // The council can exist before its member sessions have opened.
    return council ? [{ ...council, role: 'summarizer' }] : []
  }

  return session => {
    const native = fallback(session, graph.contains)
    const result = graph.ancestors(sessionNode(session.id))
    const choices = new Map()
    const add = (rank, path) => {
      if (!path.length || path.some(item => item.kind === 'session' && item.id === session.id)) return
      const key = JSON.stringify(path)
      const vision = path.find(item => item.kind === 'vision')
      if (!choices.has(key) || choices.get(key).rank > rank) {
        choices.set(key, { key, path, rank, cycle: vision?.cycle, attempt: vision?.attempt })
      }
    }
    if (native.length) add(5, native)
    for (const trail of result.paths) {
      const [{ parent, entry }] = trail
      const outer = trail.at(-1).parent
      const path = trail.map(describeEdge).reverse()
      const context = trail.some(({ entry }) => entry.kind === 'prior' ||
        ['source', 'preparation'].includes(entry.role) || entry.childKind === 'fork' || entry.detached)
      const origin = outer.type !== 'session' && source(outer)
      if (origin && origin !== session.id) path.unshift(sessionEntry(origin))
      // Sources and inherited attempts remain discoverable without making a
      // preparation chat a child of its own execution.
      if (context) {
        add(10, path)
        continue
      }
      if (parent.type === 'session') {
        add(native[0]?.id === parent.id ? 5 : 10, path)
        continue
      }
      if (parent.type === 'vision' && entry.role === 'summarizer') {
        const association = summarize(parent, entry)
        add(association.length ? 1 : 2, [...path, ...association])
        continue
      }
      if (parent.type === 'council') {
        const council = graph.state(parent)
        if (entry.role === 'reviewer' && entry.memberId) {
          const owner = council?.members?.find(member => member.id === entry.memberId)
          if (owner?.sessionId && graph.contains(owner.sessionId)) path.push(sessionEntry(owner.sessionId))
        }
        const preferred = council?.sidebarOrigin?.visionId?.toLowerCase?.()
        const nested = trail[1]
        if (nested?.parent.type === 'vision') {
          add(nested.parent.id === preferred ? 0 : 2, path)
        } else if (nested?.entry.role === 'blocker_review') {
          // A reused review stays under the original preparation chat.
          const preparation = source(parent) || (nested.parent.type === 'session' ? nested.parent.id : source(nested.parent))
          if (preparation) add(source(parent) ? 0 : 2, [sessionEntry(preparation), describe(graph, trail[0])])
          add(10, path)
        } else {
          add(origin && !preferred ? 1 : 3, path)
        }
        continue
      }
      const worker = parent.type === 'epic' && entry.role === 'worker'
      add(worker && session.epicJob?.executionId?.toLowerCase() === parent.id ? 0 : 2, path)
    }
    const sorted = [...choices.values()].sort(compare)
    const sidebarPath = sorted.find(item => item.rank < 10)?.path || []
    const summary = sidebarPath.find(item => item.kind === 'vision' && item.role === 'summarizer')
    const last = sidebarPath.at(-1)
    return {
      sidebarPath, sidebarPaths: sorted.map(item => item.path),
      ...(summary && last?.kind === 'session' && { sidebarSummarizerOf: last.id }),
      ...(result.partial && { sidebarPartial: true }),
    }
  }
}

const forSessions = (sessions, options) => {
  const workspaces = new Map()
  const rows = new Map()
  for (const session of sessions) {
    if (!workspaces.has(session.workspaceId)) workspaces.set(session.workspaceId, [])
    workspaces.get(session.workspaceId).push(session)
  }
  for (const [workspaceId, page] of workspaces) {
    const ids = new Set(page.map(item => item.id))
    try {
      inWorkspace(workspaceId, graph => {
        const resolve = resolver(graph)
        for (const session of page) {
          try { rows.set(session.id, resolve(session)) }
          catch { /* Use native lineage below. */ }
        }
      }, options)
    } catch { /* Index or workspace unavailable. */ }
    for (const session of page) {
      if (rows.has(session.id)) continue
      const hasSession = id => ids.has(id) || Boolean(workspaceId && sessionIndex.contains(workspaceId, id))
      const sidebarPath = fallback(session, hasSession)
      rows.set(session.id, { sidebarPath, sidebarPaths: sidebarPath.length ? [sidebarPath] : [], sidebarPartial: true })
    }
  }
  return rows
}

const councilPaths = run => {
  try {
    return inWorkspace(run.workspaceId, graph => {
      const node = { type: 'council', id: run.id }
      const paths = graph.parents(node).paths
        .filter(([edge]) => edge.parent.type === 'vision' && edge.entry.role === 'council')
        .map(([edge]) => [describe(graph, edge), { kind: 'council', id: run.id }])
      const preferred = run.sidebarOrigin?.visionId?.toLowerCase?.()
      return paths.sort(([a], [b]) => Number(b.id === preferred) - Number(a.id === preferred) ||
        a.id.localeCompare(b.id) || a.cycle - b.cycle || a.attempt - b.attempt)
    })
  } catch { return [] }
}

const sidebarPath = async session => forSessions([session]).get(session.id)
module.exports = Object.assign(sidebarPath, { forSessions, councilPaths })
