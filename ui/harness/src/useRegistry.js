import { useEffect, useState } from 'react'
import { useWorkspaceApi } from './common/workspaceApi'

const displayMode = mode => mode.id === 'new-chat' ? {
  ...mode,
  modelSetting: 'new-chat:summary',
  newSession: false,
  steerable: false,
  hint: 'Summarize now and continue in this session with the same provider and model. This also happens automatically at 90% context usage.',
  placeholder: mode.promptOptional ? 'Optional instructions for the next chat…' : 'Instructions for the next chat…',
  sendLabel: 'Start new chat',
} : mode

// Modes and panels allowed for the active workspace, plus plugins that failed to load.
const useRegistry = (workspaceId) => {
  const api = useWorkspaceApi()
  const [registry, setRegistry] = useState({ modes: [], panels: [], pluginErrors: [] })

  useEffect(() => {
    let cancelled = false
    api
      .getRegistry(workspaceId)
      .then((data) => {
        if (cancelled) return
        setRegistry({
          modes: Array.isArray(data.modes) ? data.modes.map(displayMode) : [],
          panels: Array.isArray(data.panels) ? data.panels : [],
          pluginErrors: Array.isArray(data.pluginErrors) ? data.pluginErrors : [],
        })
      })
      .catch(() => { if (!cancelled) setRegistry({ modes: [], panels: [], pluginErrors: [] }) })
    return () => { cancelled = true }
  }, [workspaceId])

  return registry
}

export default useRegistry
