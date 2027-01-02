const WORKSPACE_KEY = 'harness.activeWorkspaceId'
const WORKSPACE_PARAM = 'workspace'
const SESSION_PARAM = 'session'
const COUNCIL_PARAM = 'council'
const VISION_PARAM = 'vision'
const VIEW_PARAM = 'view'
const FILE_PARAM = 'file'
const TERM_PARAM = 'term'

export const selectionFromUrl = (url) => ({
  workspaceId: url.searchParams.get(WORKSPACE_PARAM),
  sessionId: url.searchParams.get(SESSION_PARAM),
  councilId: url.searchParams.get(COUNCIL_PARAM),
  visionId: url.searchParams.get(VISION_PARAM),
  view: url.searchParams.get(VIEW_PARAM),
  file: url.searchParams.get(FILE_PARAM),
  term: url.searchParams.get(TERM_PARAM),
})

export const urlWithSelection = (url, workspaceId, sessionId, view, file, term, councilId, visionId) => {
  const next = new URL(url.href)
  if (sessionId !== url.searchParams.get(SESSION_PARAM) || view) next.searchParams.delete('preparedTerminal')
  if (workspaceId) next.searchParams.set(WORKSPACE_PARAM, workspaceId)
  else next.searchParams.delete(WORKSPACE_PARAM)
  if (sessionId) next.searchParams.set(SESSION_PARAM, sessionId)
  else next.searchParams.delete(SESSION_PARAM)
  if (councilId) next.searchParams.set(COUNCIL_PARAM, councilId)
  else if (councilId === null || view !== undefined) next.searchParams.delete(COUNCIL_PARAM)
  if (visionId) next.searchParams.set(VISION_PARAM, visionId)
  else if (visionId === null || view !== undefined || councilId) next.searchParams.delete(VISION_PARAM)
  if (view) next.searchParams.set(VIEW_PARAM, view)
  else if (view === null) next.searchParams.delete(VIEW_PARAM)
  if (view !== undefined && view !== 'file-watcher') {
    for (const param of ['watchMachine', 'watchGrep', 'watchId', 'watchAction', 'watchQuery', 'watchOffset']) next.searchParams.delete(param)
  }
  if (file) next.searchParams.set(FILE_PARAM, file)
  else if (file === null || file === '') next.searchParams.delete(FILE_PARAM)
  if (term) next.searchParams.set(TERM_PARAM, term)
  else if (term === null || term === '') next.searchParams.delete(TERM_PARAM)
  return next
}

export const runHref = (workspaceId, { kind, id }) => {
  const url = new URL(window.location.pathname, window.location.origin)
  return kind === 'vision'
    ? urlWithSelection(url, workspaceId, null, 'vision', null, null, null, id).href
    : urlWithSelection(url, workspaceId, null, null, null, null, id).href
}

const readStoredWorkspace = () => {
  try {
    return localStorage.getItem(WORKSPACE_KEY) || null
  } catch {
    return null
  }
}

export const storeWorkspace = (workspaceId) => {
  try {
    if (workspaceId) localStorage.setItem(WORKSPACE_KEY, workspaceId)
    else localStorage.removeItem(WORKSPACE_KEY)
  } catch {
    // ignore
  }
}

// Put the last used workspace in the URL when it has none.
export const restoreStoredWorkspace = () => {
  if (new URL(window.location.href).searchParams.get(WORKSPACE_PARAM)) return
  const stored = readStoredWorkspace()
  if (stored) {
    const next = urlWithSelection(new URL(window.location.href), stored, new URL(window.location.href).searchParams.get(SESSION_PARAM))
    window.history.replaceState(null, '', next.href)
  }
}
