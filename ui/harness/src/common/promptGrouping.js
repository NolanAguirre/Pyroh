import { useSyncExternalStore } from 'react'
import api from '../api'

// Shared "group included prompts" setting. Loaded once, then kept in sync
// between the settings form and every transcript prompt.
const createPromptGrouping = () => {
  let value = false
  let loaded = null
  const listeners = new Set()

  const emit = () => listeners.forEach((listener) => listener())

  const load = () => {
    if (!loaded) {
      loaded = api.getUiSettings()
        .then(({ settings }) => {
          value = settings?.groupIncludedPrompts === true
          emit()
        })
        .catch(() => { loaded = null })
    }
    return loaded
  }

  const subscribe = (listener) => {
    listeners.add(listener)
    load()
    return () => listeners.delete(listener)
  }

  const set = async (next) => {
    const previous = value
    value = next
    emit()
    try {
      const { settings } = await api.setUiSettings({ groupIncludedPrompts: next })
      value = settings?.groupIncludedPrompts === true
    } catch (err) {
      value = previous
      throw err
    } finally {
      emit()
    }
  }

  return { subscribe, get: () => value, set }
}

export const promptGrouping = createPromptGrouping()

export const usePromptGrouping = () => useSyncExternalStore(promptGrouping.subscribe, promptGrouping.get)
