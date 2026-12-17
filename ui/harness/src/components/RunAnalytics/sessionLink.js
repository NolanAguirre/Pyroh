import { urlWithSelection } from '../../appUrl'
import { splitId, tagId } from '../../common/serviceRoutes'

export const sessionLink = (workspaceId, sessionId, runId) => {
  const id = tagId(sessionId, splitId(workspaceId).machine)
  const url = urlWithSelection(new URL(window.location.pathname, window.location.origin), workspaceId, id)
  const fragment = new URLSearchParams({ inspector: id })
  if (runId) fragment.set('turn', runId)
  url.hash = fragment.toString()
  return url.href
}

export const linkedSession = sessionId => {
  const fragment = new URLSearchParams(window.location.hash.slice(1))
  if (fragment.get('inspector') !== sessionId) return null
  return { turn: fragment.get('turn') }
}
