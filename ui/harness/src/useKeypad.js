import { useCallback, useEffect, useRef, useState } from 'react'
import { useWorkspaceApi } from './common/workspaceApi'
import { hasInputFocus, hotkeyBlocked } from './hotkeys'
import { KEYPAD_KEYS, keypadCode } from './keypad'

const LEGACY_KEY = 'harness.keypad.q0-max.v1'

const legacyBindings = () => {
  try {
    const stored = JSON.parse(localStorage.getItem(LEGACY_KEY))
    const bindings = {}
    for (const { id } of KEYPAD_KEYS) {
      const entry = stored?.[id]
      if (typeof entry?.code !== 'string' || !entry.code || typeof entry.action !== 'string') continue
      bindings[id] = { code: entry.code, action: entry.action }
    }
    return bindings
  } catch {
    return {}
  }
}

const useKeypad = (actions) => {
  const api = useWorkspaceApi()
  const [bindings, setBindings] = useState({})
  const [ready, setReady] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const pendingLoad = useRef(null)
  const savingRef = useRef(false)

  const refresh = useCallback(async () => {
    if (savingRef.current) return
    pendingLoad.current?.abort()
    const controller = new AbortController()
    pendingLoad.current = controller
    const { signal } = controller
    let importing = false
    try {
      const { settings } = await api.getUiSettings({ signal })
      if (signal.aborted) return
      let next = settings.keypadBindings
      // An empty map is an explicit reset. Only seed a new backend from this browser.
      if (next === null) {
        const legacy = legacyBindings()
        if (Object.keys(legacy).length) {
          importing = true
          const result = await api.setUiSettings({ keypadBindings: legacy, importKeypadBindings: true })
          if (signal.aborted) return
          next = result.settings.keypadBindings
          // Another domain may have saved first. Keep differing local data intact.
          const imported = Object.entries(legacy).every(([id, { code, action }]) =>
            next?.[id]?.code === code && next[id].action === action)
          if (imported) {
            try {
              localStorage.removeItem(LEGACY_KEY)
            } catch {
              // The backend already holds the bindings.
            }
          }
        }
      }
      setBindings(next || {})
      setReady(true)
      setError('')
    } catch (err) {
      if (signal.aborted) return
      if (importing && err.status === 400) setReady(true)
      setError(`Could not ${importing ? 'import' : 'load'} keypad bindings. ${err.message}`)
    }
  }, [api])

  useEffect(() => {
    refresh()
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => {
      pendingLoad.current?.abort()
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [refresh])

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

  const onChange = async (id, binding) => {
    if (!ready || savingRef.current) return false
    pendingLoad.current?.abort()
    savingRef.current = true
    setSaving(true)
    setError('')
    try {
      const { settings } = await api.setUiSettings({ keypadBindings: { [id]: binding } })
      setBindings(settings.keypadBindings)
      return true
    } catch (err) {
      setError(`Could not save keypad binding. ${err.message}`)
      return false
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  return {
    bindings,
    actions: actions.map(({ id, label, run }) => ({ id, label, available: Boolean(run) })),
    onChange,
    ready,
    saving,
    refresh,
    error,
  }
}

export default useKeypad
