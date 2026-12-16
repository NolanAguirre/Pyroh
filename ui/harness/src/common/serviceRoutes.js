// Keep the machine name in UI IDs. Only nginx needs its current host and port.
export const splitId = value => {
  const separator = typeof value === 'string' ? value.lastIndexOf('@') : -1
  if (separator < 0) return { id: value, machine: null }
  const machine = value.slice(separator + 1)
  if (!/^[a-z0-9_-]+$/.test(machine)) throw new Error('Invalid machine route')
  return { id: value.slice(0, separator), machine }
}

export const tagId = (id, machine) => {
  if (!machine || !id || typeof id !== 'string' || splitId(id).machine) return id
  return `${id}@${machine}`
}

// Chat and Analytics share Harness's nginx routes even under their own Vite bases.
const appBase = import.meta.env.BASE_URL.replace(/\/$/, '')
export const base = ['/chat', '/analytics'].includes(appBase) ? '/harness' : appBase

export const at = (machine, path) => {
  if (!machine) return `${base}${path}`
  if (!/^[a-z0-9_-]+$/.test(machine)) throw new Error('Invalid machine route')
  return `${base}/m/${encodeURIComponent(machine)}${path}`
}
