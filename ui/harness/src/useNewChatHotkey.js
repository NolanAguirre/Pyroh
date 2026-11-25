import { useEffect, useRef, useState } from 'react'
import api from './api'
import { DEFAULT_NEW_SESSION_HOTKEYS, hasInputFocus, hotkeyBlocked, matchesHotkey } from './hotkeys'
import { defaultSessionOptions } from './newSessionDefaults'

const useNewChatHotkey = ({ enabled, binding, workspace, providers, onCreated }) => {
  const busy = useRef(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!enabled || !binding || !workspace) return
    const pressed = { tab: false }
    const clearTab = () => { pressed.tab = false }
    const onKeyUp = (event) => {
      if (event.key === 'Tab') clearTab()
    }
    const onKeyDown = async (event) => {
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
      if (event.repeat || busy.current) return
      setError('')
      const options = defaultSessionOptions(shortcutProvider ? providers.filter((item) => item.id === shortcutProvider) : providers)
      const provider = providers.find((item) => item.id === (shortcutProvider || options.provider))
      if (!provider || !provider.implemented || provider.error) {
        setError(provider?.error || `${shortcutProvider || 'The default provider'} is unavailable. Try again when it is ready.`)
        return
      }
      busy.current = true
      try {
        const { session } = await api.createSession({ workspaceId: workspace.id, ...options })
        onCreated(session)
      } catch (err) {
        setError(err.message)
      } finally {
        busy.current = false
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp, true)
    window.addEventListener('blur', clearTab)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('blur', clearTab)
    }
  }, [enabled, binding, workspace, providers, onCreated])

  return error
}

export default useNewChatHotkey
