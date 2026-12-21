const kinds = new Set(['vision', 'council', 'epic', 'session'])

const pathFor = (session, ids, workspaceId) => {
  const job = session.epicJob
  if (job?.executionWorkspaceId && workspaceId === job.executionWorkspaceId) {
    return [
      { kind: 'session', id: job.preparationSessionId },
      { kind: 'epic', id: job.executionId, role: 'worker', title: job.epicTitle },
    ]
  }
  const parent = session.childKind !== 'fork' && session.parentSessionId
  const parentWorkspaceId = ids.get(parent)?.workspaceId || session.parentWorkspaceId
  if (parent && parentWorkspaceId && (parentWorkspaceId !== session.workspaceId ||
    (workspaceId && workspaceId !== session.workspaceId))) {
    // In its own workspace an attached child starts a new local branch.
    return ids.has(parent) ? [{ kind: 'session', id: parent }] : []
  }
  const path = Array.isArray(session.sidebarPath) && session.sidebarPath.filter(entry =>
    kinds.has(entry?.kind) && typeof entry.id === 'string' && entry.id.trim()
    && !(entry.kind === 'session' && entry.id === session.id))
  if (path?.length) {
    // Preparation can stop before a council starts. Keep those briefs together
    // without assigning them to a different attempt of the same cycle.
    const last = path.at(-1)
    if (last.kind === 'vision' && last.role === 'summarizer') {
      const { id, cycle, attempt = 1 } = last
      path.push({ kind: 'briefs', id: `${id}:${cycle}:${attempt}`, cycle, attempt })
    }
    return path
  }

  const waste = session.mode === 'token-waste' && session.sourceSessionId
  const id = [waste, parent].find(value => value !== session.id && ids.has(value))
  return id ? [{ kind: 'session', id }] : []
}

const entryKey = entry => `${entry.kind}:${entry.id}`

const section = session => session.pinned ? 0 : session.archived ? 2 : 1
const sortTime = (node, session) => node.kind === 'vision' ? node.createdAt ?? session.createdAt : session.createdAt

// Resolve sources before filtering so a hidden source can still supply its groups.
export const sidebarHierarchy = (sessions, workspaceId) => {
  const byId = new Map(sessions.map(session => [session.id, session]))
  const links = new Map()
  const prefixes = new Map()
  for (const session of sessions) {
    const path = pathFor(session, byId, workspaceId)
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
  const ancestorIds = id => (paths.get(id)?.ancestors || [])
    .filter(entry => entry.kind === 'session').map(entry => entry.id)
  const canBulkArchive = session => {
    const root = byId.get(rootId(session))
    if (workspaceId && (session.workspaceId !== workspaceId || root.workspaceId !== workspaceId)) return false
    if (root.epicJob?.executionWorkspaceId) return false
    return !root.parentWorkspaceId || root.parentWorkspaceId === root.workspaceId || root.childKind === 'fork'
  }

  const tree = shown => {
    const rows = new Map(shown.map(session => [session.id, { session, children: [], subagentCount: 0 }]))
    const roots = []
    const groups = new Map()
    const firstMember = new Map()
    // Build visible groups first, then include search-hidden members in their archive actions.
    const hidden = sessions.filter(session => !session.archived && !rows.has(session.id))
    for (const session of [...shown, ...hidden]) {
      const sessionRow = rows.get(session.id)
      let children = roots
      let scope = ''
      let vision
      for (const entry of paths.get(session.id).ancestors) {
        if (entry.kind === 'session') {
          const row = rows.get(entry.id)
          if (row) {
            if (sessionRow && isRoot(row.session)) row.subagentCount += 1
            children = row.children
            scope = `session:${entry.id}/`
          }
          continue
        }
        if (entry.kind === 'vision') vision = entry
        const key = entryKey(entry)
        if (!groups.has(children)) groups.set(children, new Map())
        const siblings = groups.get(children)
        if (!siblings.has(key)) {
          if (!sessionRow) break
          const group = { ...entry, collapseId: scope + key, children: [], count: 0, archiveIds: [] }
          firstMember.set(group, session)
          siblings.set(key, group)
          children.push(group)
        }
        const group = siblings.get(key)
        if (entry.kind === 'council' && vision) {
          group.cycle ??= vision.cycle
          group.attempt ??= vision.attempt
        }
        group.title ||= entry.title
        if (sessionRow) group.count += 1
        if (!session.archived && canBulkArchive(session)) group.archiveIds.push(session.id)
        children = group.children
        scope = `${group.collapseId}/`
      }
      if (sessionRow) children.push(sessionRow)
    }
    // A new cycle can add sessions long after the Vision run started.
    for (const [children, siblings] of groups) {
      if (![...siblings.values()].some(group => group.kind === 'vision')) continue
      children.sort((a, b) => {
        const left = a.session || firstMember.get(a)
        const right = b.session || firstMember.get(b)
        return section(left) - section(right) || sortTime(b, right) - sortTime(a, left)
      })
    }
    // Keep the existing newest-first order even when a member was created
    // later during recovery. Leave unnumbered and standalone rows in place.
    for (const siblings of groups.values()) {
      for (const group of siblings.values()) {
        if (group.kind !== 'vision') continue
        const cycle = node => node.session?.sidebarPath?.find(entry =>
          entry.kind === 'vision' && entry.id === group.id) || node
        const numbered = group.children.filter(node => Number.isInteger(cycle(node).cycle))
        numbered.sort((a, b) => cycle(b).cycle - cycle(a).cycle ||
          (cycle(b).attempt || 1) - (cycle(a).attempt || 1))
        let index = 0
        group.children = group.children.map(node => Number.isInteger(cycle(node).cycle) ? numbered[index++] : node)
      }
    }
    return roots
  }

  return { rootId, isRoot, ancestorIds, canBulkArchive, tree }
}
