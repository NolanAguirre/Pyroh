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
  const links = new Map()
  const prefixes = new Map()
  for (const session of sessions) {
    const path = pathFor(session, epics, byId)
    const groups = []
    let parentId = null
    for (const entry of path) {
      if (entry.kind !== 'session') {
        groups.push(entry)
      } else if (byId.has(entry.id)) {
        // An outer group before a source can fill in missing source metadata.
        if (groups.length && !prefixes.has(entry.id)) prefixes.set(entry.id, [...groups])
        groups.length = 0
        parentId = entry.id
      }
    }
    links.set(session.id, { parentId, groups })
  }

  const paths = new Map()
  const resolving = new Set()
  const resolve = id => {
    if (paths.has(id)) return paths.get(id)
    resolving.add(id)
    const { parentId, groups } = links.get(id)
    const parent = parentId && !resolving.has(parentId) ? resolve(parentId) : null
    const ancestors = parent ? [...parent.ancestors, { kind: 'session', id: parentId }] : []
    const seen = new Set(ancestors.map(entryKey))
    for (const entry of groups.length ? groups : prefixes.get(id) || []) {
      const key = entryKey(entry)
      if (seen.has(key)) continue
      seen.add(key)
      ancestors.push(entry)
    }
    const path = { ancestors, root: parent?.root || id }
    resolving.delete(id)
    paths.set(id, path)
    return path
  }
  for (const session of sessions) resolve(session.id)

  const rootId = session => paths.get(session.id).root
  const isRoot = session => rootId(session) === session.id

  const tree = shown => {
    const rows = new Map(shown.map(session => [session.id, { session, children: [] }]))
    const roots = []
    const groups = new Map()
    // Build visible groups first, then include search-hidden members in their archive actions.
    const hidden = sessions.filter(session => !session.archived && !rows.has(session.id))
    for (const session of [...shown, ...hidden]) {
      const sessionRow = rows.get(session.id)
      let children = roots
      let scope = ''
      for (const entry of paths.get(session.id).ancestors) {
        if (entry.kind === 'session') {
          const row = rows.get(entry.id)
          if (row) {
            children = row.children
            scope = `session:${entry.id}/`
          }
          continue
        }
        const key = entryKey(entry)
        if (!groups.has(children)) groups.set(children, new Map())
        const siblings = groups.get(children)
        if (!siblings.has(key)) {
          if (!sessionRow) break
          const group = { ...entry, collapseId: scope + key, children: [], count: 0, archiveIds: [] }
          siblings.set(key, group)
          children.push(group)
        }
        const group = siblings.get(key)
        group.title ||= entry.title
        if (sessionRow) group.count += 1
        if (!session.archived) group.archiveIds.push(session.id)
        children = group.children
        scope = `${group.collapseId}/`
      }
      if (sessionRow) children.push(sessionRow)
    }
    return roots
  }

  return { rootId, isRoot, tree }
}
