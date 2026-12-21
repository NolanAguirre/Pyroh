export const statusKey = title => {
  const name = title?.trim().toLowerCase()
  if (name === 'to do' || name === 'todo') return 'todo'
  if (['in progress', 'doing', 'working'].includes(name)) return 'progress'
  if (['done', 'complete', 'completed', 'finished'].includes(name)) return 'done'
  return ''
}

export const statusClass = title => {
  const key = statusKey(title)
  return key ? `kanban__status kanban__status--${key}` : ''
}
