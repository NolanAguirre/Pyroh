import { useSyncExternalStore } from 'react'

const STORAGE_KEY = 'harness.disabledProviders'
const CHANGE_EVENT = 'harness:provider-visibility-changed'

const subscribe = listener => {
  const onStorage = event => {
    if (event.key === STORAGE_KEY || event.key === null) listener()
  }
  window.addEventListener('storage', onStorage)
  window.addEventListener(CHANGE_EVENT, listener)
  return () => {
    window.removeEventListener('storage', onStorage)
    window.removeEventListener(CHANGE_EVENT, listener)
  }
}

const readIds = () => {
  try {
    return localStorage.getItem(STORAGE_KEY) || ''
  } catch {
    return ''
  }
}

const parseIds = ids => new Set(ids.split(',').filter(Boolean))

export const useDisabledProviders = () => parseIds(useSyncExternalStore(subscribe, readIds))

export const setProviderEnabled = (id, enabled) => {
  const ids = parseIds(readIds())
  if (enabled) ids.delete(id)
  else ids.add(id)
  localStorage.setItem(STORAGE_KEY, [...ids].join(','))
  window.dispatchEvent(new Event(CHANGE_EVENT))
}

export const useProviderGroups = (providers, selected) => {
  const disabled = useDisabledProviders()
  const main = []
  const more = []
  for (const provider of providers) {
    if (disabled.has(provider.id) && provider.id !== selected) more.push(provider)
    else main.push(provider)
  }
  return { main, more }
}
