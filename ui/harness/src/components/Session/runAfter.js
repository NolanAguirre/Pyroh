export const rawPrompt = runAfter => runAfter?.rawPrompt ?? runAfter?.promptProvenance?.triggerText ?? runAfter?.promptProvenance?.originalText ?? runAfter?.prompt ?? ''

export const runAfterTitle = session => {
  const name = session?.name?.trim()
  if (name || session?.status !== 'queued') return name
  const preview = rawPrompt(session.runAfter).trim() || session.queuedPreview?.trim()
  return preview?.replace(/\s+/g, ' ').slice(0, 80)
}
