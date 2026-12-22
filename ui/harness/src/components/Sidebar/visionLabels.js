export const cycleLabel = ({ cycle, attempt }) => {
  if (!Number.isInteger(cycle)) return ''
  return attempt > 1 ? `Cycle ${cycle} · Attempt ${attempt}` : `Cycle ${cycle}`
}

// Shorten generated names in the sidebar only. Keep the full name for editing.
export const sidebarName = session => {
  const { name, sidebarPath } = session
  const vision = sidebarPath?.find(entry => entry.kind === 'vision')
  if (!vision || !name) return name
  const prefix = `Vision ${vision.id.slice(0, 8)} cycle ${vision.cycle} / `
  if (!name.startsWith(prefix)) return name
  const label = name.slice(prefix.length)
  const suffix = ' summarizer'
  if (vision.role === 'summarizer' && label.endsWith(suffix)) {
    return `Brief for ${label.slice(0, -suffix.length)}`
  }
  if (vision.role === 'changelog' && label === 'changelog summarizer') {
    return `Changelog summary · ${cycleLabel(vision)}`
  }
  if (['implementer', 'status_refresh'].includes(vision.role) && label === 'implementer') {
    return `Implementer · ${cycleLabel(vision)}`
  }
  return name
}
