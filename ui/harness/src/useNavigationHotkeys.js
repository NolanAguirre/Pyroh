import { useEffect } from 'react'
import { HOTKEY_ACTIONS, hasInputFocus, hotkeyBlocked, matchesHotkey } from './hotkeys'

const useNavigationHotkeys = ({ enabled, hotkeys, actions }) => {
  useEffect(() => {
    if (!enabled) return
    const onKeyDown = (event) => {
      if (hotkeyBlocked(event) || hasInputFocus(event)) return
      const action = HOTKEY_ACTIONS.find(({ id, scope }) => scope === 'nonInput' && actions[id] && matchesHotkey(event, hotkeys[id]))
      if (!action) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) actions[action.id]()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [enabled, hotkeys, actions])
}

export default useNavigationHotkeys
