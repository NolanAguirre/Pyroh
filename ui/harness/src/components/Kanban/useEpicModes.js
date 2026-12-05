import { useEffect, useState } from 'react'
import api from '../../api'
import { KANBAN_EPIC_SURFACE } from '../../common/modeSurfaces'

// Allowed modes mounted on Kanban epic cards, keyed by workspace id. A
// workspace has no entry until its list has loaded.
const useEpicModes = (workspaceIds) => {
  const [modes, setModes] = useState({})
  const key = workspaceIds.join('\n')

  useEffect(() => {
    let cancelled = false
    const put = (workspaceId, list) => {
      if (!cancelled) setModes((current) => ({ ...current, [workspaceId]: list }))
    }
    for (const workspaceId of key ? key.split('\n') : []) {
      api.getModes(workspaceId, { surface: KANBAN_EPIC_SURFACE })
        .then((data) => put(workspaceId, Array.isArray(data.modes) ? data.modes : []))
        .catch(() => put(workspaceId, []))
    }
    return () => { cancelled = true }
  }, [key])

  return modes
}

export default useEpicModes
