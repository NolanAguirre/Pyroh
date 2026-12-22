import { useEffect, useState } from 'react'
import { hasInputFocus, hotkeyBlocked } from './hotkeys'
import { KEYPAD_KEYS, keypadCode } from './keypad'

const STORAGE_KEY = 'harness.keypad.q0-max.v1'

const loadBindings = () => {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY))
    const bindings = {}
    for (const { id } of KEYPAD_KEYS) {
      const entry = stored?.[id]
      if (typeof entry?.code !== 'string' || typeof entry.action !== 'string') continue
      bindings[id] = { code: entry.code, action: entry.action }
    }
    return bindings
  } catch {
    return {}
  }
}

const useKeypad = (actions) => {
  const [bindings, setBindings] = useState(loadBindings)
  const [error, setError] = useState('')

  useEffect(() => {
    const sync = event => {
      if (event.key === STORAGE_KEY || event.key === null) setBindings(loadBindings())
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])

  useEffect(() => {
    const shortcuts = new Map()
    for (const { id } of KEYPAD_KEYS) {
      const binding = bindings[id]
      if (!binding?.code || !binding.action || shortcuts.has(binding.code)) continue
      const command = actions.find(item => item.id === binding.action)
      if (command?.run) shortcuts.set(binding.code, command)
    }
    if (!shortcuts.size) return
    const onKeyDown = event => {
      const command = shortcuts.get(keypadCode(event, true))
      if (!command) return
      const menu = command.pickerRef?.current?.menu
      if (hotkeyBlocked(event, menu)) return
      if (menu && ['Enter', 'Escape'].includes(event.key)) return
      const navigatingMenu = menu?.contains(event.target) && event.key.length > 1
      if (command.canRun ? !command.canRun(event) : !navigatingMenu && hasInputFocus(event)) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat || command.repeat) command.run()
    }
    // Handle physical codes before ordinary shortcuts, which use the logical key.
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [actions, bindings])

  const onChange = next => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch {
      setError('Could not save keypad bindings. Allow site storage and try again.')
      return false
    }
    setBindings(next)
    setError('')
    return true
  }

  return {
    bindings,
    actions: actions.map(({ id, label, run }) => ({ id, label, available: Boolean(run) })),
    onChange,
    error,
  }
}

export default useKeypad
