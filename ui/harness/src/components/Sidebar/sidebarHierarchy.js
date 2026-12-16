const kinds = new Set(['vision', 'council', 'epic', 'session'])

const pathFor = (session, epics, ids) => {
  const path = Array.isArray(session.sidebarPath) && session.sidebarPath.filter(entry =>
    kinds.has(entry?.kind) && typeof entry.id === 'string' && entry.id.trim()
    && !(entry.kind === 'session' && entry.id === session.id))
  if (path?.length) return path

  const entries = []
  const executionId = session.epicJob?.executionId
  const source = executionId && epics.get(executionId)?.sourceSessionId
  const waste = session.mode === 'token-waste' && session.sourceSessionId
  const parent = session.childKind !== 'fork' && session.parentSessionId
  const parentId = [source, waste, parent].find(id => id !== session.id && ids.has(id))
  if (parentId) entries.push({ kind: 'session', id: parentId })
  if (session.visionModeRunId) entries.push({ kind: 'vision', id: session.visionModeRunId })
  if (executionId) entries.push({ kind: 'epic', id: executionId })
  if (session.councilRunId) entries.push({ kind: 'council', id: session.councilRunId })
  return entries
}

const entryKey = entry => `${entry.kind}:${entry.id}`

// Resolve sources before filtering so a hidden source can still supply its groups.
export const sidebarHierarchy = (sessions, epics) => {
  const byId = new Map(sessions.map(session => [session.id, session]))
  const paths = new Map()
  const resolving = new Set()
  const resolve = session => {
    if (paths.has(session.id)) return paths.get(session.id)
    resolving.add(session.id)
    const ancestors = []
    for (const entry of pathFor(session, epics, byId)) {
      if (entry.kind === 'session') {
        const source = byId.get(entry.id)
        if (!source || resolving.has(entry.id)) continue
        for (const ancestor of resolve(source)) {
          if (!ancestors.some(item => entryKey(item) === entryKey(ancestor))) ancestors.push(ancestor)
        }
      } else if (!ancestors.some(item => entryKey(item) === entryKey(entry))) {
        ancestors.push(entry)
      }
    }
    resolving.delete(session.id)
    ancestors.push({ kind: 'session', id: session.id })
    paths.set(session.id, ancestors)
    return ancestors
  }
  for (const session of sessions) resolve(session)

  const rootId = session => paths.get(session.id).find(entry => entry.kind === 'session').id
  const isRoot = session => rootId(session) === session.id

  const tree = shown => {
    const rows = new Map(shown.map(session => [session.id, { session, children: [] }]))
    const roots = []
    const groups = new Map()
    for (const session of shown) {
      let children = roots
      for (const entry of paths.get(session.id)) {
        if (entry.kind === 'session') {
          const row = rows.get(entry.id)
          if (!row) continue
          if (entry.id === session.id) children.push(row)
          children = row.children
          continue
        }
        const key = entryKey(entry)
        if (!groups.has(children)) groups.set(children, new Map())
        const siblings = groups.get(children)
        if (!siblings.has(key)) {
          const group = { ...entry, collapseId: key, children: [], count: 0 }
          siblings.set(key, group)
          children.push(group)
        }
        const group = siblings.get(key)
        group.title ||= entry.title
        group.count += 1
        children = group.children
      }
    }
    return roots
  }

  return { rootId, isRoot, tree }
}
