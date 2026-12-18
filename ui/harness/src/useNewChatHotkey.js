import { useCallback, useEffect, useRef, useState } from 'react'
import api from './api'
import { DEFAULT_NEW_SESSION_HOTKEYS, hasInputFocus, hotkeyBlocked, matchesHotkey } from './hotkeys'

const useNewChatHotkey = ({ enabled, binding, workspace, providers, onCreated }) => {
  const busy = useRef(false)
  const [error, setError] = useState('')

  const createChat = useCallback(async (providerId) => {
    if (!workspace || busy.current) return
    setError('')
    const provider = providers.find(item => item.id === providerId)
    if (providerId && (!provider?.implemented || provider.error)) {
      setError(provider?.error || `${providerId} is unavailable. Try again when it is ready.`)
      return
    }
    busy.current = true
    try {
      const { session } = await api.createSession({ workspaceId: workspace.id, ...(providerId ? { provider: providerId } : {}) })
      onCreated(session)
    } catch (err) {
      setError(err.message)
    } finally {
      busy.current = false
    }
  }, [workspace, providers, onCreated])

  useEffect(() => {
    if (!enabled || !binding || !workspace) return
    const pressed = { tab: false }
    const clearTab = () => { pressed.tab = false }
    const onKeyUp = (event) => {
      if (event.key === 'Tab') clearTab()
    }
    const onKeyDown = (event) => {
      if (hotkeyBlocked(event)) {
        clearTab()
        return
      }
      if (event.key === 'Tab') {
        pressed.tab = !hasInputFocus(event)
        return
      }
      const shortcutProvider = pressed.tab && !hasInputFocus(event) && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey
        ? DEFAULT_NEW_SESSION_HOTKEYS[event.key.toLowerCase()]
        : null
      if (!shortcutProvider && !matchesHotkey(event, binding)) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) createChat(shortcutProvider)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp, true)
    window.addEventListener('blur', clearTab)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('blur', clearTab)
    }
  }, [enabled, binding, workspace, createChat])

  return { error, createChat }
}

export default useNewChatHotkey
