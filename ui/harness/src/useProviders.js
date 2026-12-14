import { useSyncExternalStore } from 'react'
import api from './api'

const REFRESH_DELAY = 60000
const catalogs = new Map()
const EMPTY_PROVIDERS = []

const createCatalog = (workspaceId) => {
  const listeners = new Set()
  let providers = null
  let request = null
  let timer = null
  let retryDelay = 1000

  const load = () => {
    if (request) return request
    clearTimeout(timer)
    let delay = REFRESH_DELAY
    request = api.getProviders(workspaceId)
      .then(catalog => {
        if (!Array.isArray(catalog?.providers)) throw new Error('Invalid provider catalog')
        providers = catalog.providers
        retryDelay = 1000
        listeners.forEach(listener => listener())
        return providers
      })
      .catch(error => {
        delay = retryDelay
        retryDelay = Math.min(retryDelay * 2, 10000)
        throw error
      })
      .finally(() => {
        request = null
        if (listeners.size) timer = setTimeout(refresh, delay)
      })
    return request
  }

  const refresh = () => {
    load().catch(() => {})
  }

  const subscribe = listener => {
    listeners.add(listener)
    if (listeners.size === 1) {
      window.addEventListener('focus', refresh)
      refresh()
    }
    return () => {
      listeners.delete(listener)
      if (!listeners.size) {
        clearTimeout(timer)
        window.removeEventListener('focus', refresh)
      }
    }
  }

  return { load, subscribe, getSnapshot: () => providers }
}

const getCatalog = workspaceId => {
  const machine = api.machineOf(workspaceId)
  if (!catalogs.has(machine)) catalogs.set(machine, createCatalog(workspaceId))
  return catalogs.get(machine)
}

export const loadProviders = workspaceId => getCatalog(workspaceId).load()

const useProviders = (workspaceId, fallback = EMPTY_PROVIDERS) => {
  const catalog = getCatalog(workspaceId)
  const providers = useSyncExternalStore(catalog.subscribe, catalog.getSnapshot)
  return providers ?? fallback
}

export default useProviders
