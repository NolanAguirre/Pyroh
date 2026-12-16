import { useEffect, useRef, useState } from 'react'
import { useWorkspaceApi } from './common/workspaceApi'
import { DEFAULT_HOTKEYS, HOTKEY_ACTIONS, resolveHotkeys, sameHotkey } from './hotkeys'

const disabledMessage = (ids) => ids.length
  ? `Disabled conflicting bindings: ${ids.map((id) => HOTKEY_ACTIONS.find((action) => action.id === id)?.label || id).join(', ')}.`
  : ''

const useHotkeys = () => {
  const api = useWorkspaceApi()
  const [hotkeys, setHotkeys] = useState(DEFAULT_HOTKEYS)
  const [ready, setReady] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const savingRef = useRef(false)

  useEffect(() => {
    let cancelled = false
    api.getUiSettings().then(({ settings }) => {
      if (cancelled) return
      const resolved = resolveHotkeys(settings?.hotkeys || {})
      setHotkeys(resolved.hotkeys)
      setNotice(resolved.disabled.length ? `${disabledMessage(resolved.disabled)} This will be saved with your next binding change.` : '')
      setReady(true)
    }).catch((err) => {
      if (!cancelled) setError(err.message)
    })
    return () => { cancelled = true }
  }, [])

  const changeHotkey = async (action, binding) => {
    if (!ready || savingRef.current) return
    const next = { ...hotkeys, [action]: binding }
    const disabled = HOTKEY_ACTIONS.filter(({ id }) => id !== action && sameHotkey(next[id], binding)).map(({ id }) => id)
    disabled.forEach((id) => { next[id] = null })
    savingRef.current = true
    setSaving(true)
    setError('')
    try {
      const { settings } = await api.setUiSettings({ hotkeys: next })
      const resolved = resolveHotkeys(settings?.hotkeys || next)
      setHotkeys(resolved.hotkeys)
      setNotice(disabledMessage([...new Set([...disabled, ...resolved.disabled])]) || 'Binding saved.')
    } catch (err) {
      setError(err.message)
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  return { hotkeys, changeHotkey, ready, saving, error, notice }
}

export default useHotkeys
