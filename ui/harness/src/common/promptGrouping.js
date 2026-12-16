import { useSyncExternalStore } from 'react'
import { useWorkspaceApi } from './workspaceApi'

// Shared "group included prompts" setting. Loaded once, then kept in sync
// between the settings form and every transcript prompt.
const createPromptGrouping = api => {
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

const stores = new WeakMap()

export const usePromptGroupingStore = () => {
  const api = useWorkspaceApi()
  if (!stores.has(api)) stores.set(api, createPromptGrouping(api))
  return stores.get(api)
}

export const usePromptGrouping = () => {
  const store = usePromptGroupingStore()
  return useSyncExternalStore(store.subscribe, store.get)
}
