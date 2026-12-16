export const splitId = (value) => {
  if (typeof value !== 'string') return { id: value, machine: null }
  const at = value.lastIndexOf('@')
  if (at < 0) return { id: value, machine: null }
  const machine = value.slice(at + 1)
  if (!/^[a-z0-9_-]+$/.test(machine)) throw new Error('Invalid machine route')
  return { id: value.slice(0, at), machine }
}

export const tagId = (id, machine) => {
  if (!machine || !id || typeof id !== 'string') return id
  if (splitId(id).machine) return id
  return `${id}@${machine}`
}

// Vite's base, so the app also works behind a path prefix such as /harness/.
// The shared speech window also runs under Chat's Vite base.
export const base = import.meta.env.BASE_URL === '/chat/' ? '/harness' : import.meta.env.BASE_URL.replace(/\/$/, '')

export const at = (machine, path) => `${base}${machine ? `/m/${encodeURIComponent(machine)}` : ''}${path}`
