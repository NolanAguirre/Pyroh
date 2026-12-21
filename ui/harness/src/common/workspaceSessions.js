// Only the optimistic preview follows token-waste links. Those sessions need separate requests.
export const descendantIds = (sessions, rootIds, includeTokenWaste = false) => {
  const children = new Map()
  const addChild = (parentId, id) => {
    if (!parentId) return
    if (!children.has(parentId)) children.set(parentId, [])
    children.get(parentId).push(id)
  }
  for (const item of sessions) {
    if (item.childKind !== 'fork') addChild(item.parentSessionId, item.id)
    if (includeTokenWaste && item.mode === 'token-waste') addChild(item.sourceSessionId, item.id)
  }
  const ids = new Set(rootIds)
  const pending = [...ids]
  while (pending.length) {
    for (const childId of children.get(pending.pop()) || []) {
      if (ids.has(childId)) continue
      ids.add(childId)
      pending.push(childId)
    }
  }
  return ids
}

// Keep the server's order and a single row per session, including when a
// descendant returns to the workspace where its branch started.
export const sessionsForWorkspace = (sessions, workspaceId) => {
  const byId = new Map(sessions.map(session => [session.id, session]))
  const localIds = sessions.filter(session => session.workspaceId === workspaceId).map(session => session.id)
  const visible = descendantIds(sessions, localIds)
  return sessions.filter(session => visible.has(session.id)).map(session => {
    const parent = byId.get(session.parentSessionId)
    if (!parent || parent.workspaceId === session.workspaceId || session.childKind === 'fork') return session
    return { ...session, parentWorkspaceId: parent.workspaceId, parentSessionName: parent.name }
  })
}
