const labels = {
  claude: 'Claude',
  codex: 'Codex',
  cursor: 'Cursor',
  grok: 'Grok',
  google: 'Google',
}

export const providerLabel = id => labels[id] || id

export const providerChoices = Object.keys(labels).map(id => ({
  id,
  label: id === 'codex' ? 'GPT (Codex)' : providerLabel(id),
}))

export const supportsNativeFork = id => !['cursor', 'grok', 'google'].includes(id)

export const providerModeError = (id, mode) => {
  if (mode === 'fork' && !supportsNativeFork(id)) return `Native forks are unavailable for ${providerLabel(id)}.`
  if (id === 'google' && mode === 'bare-text') return 'Google is unavailable for bare text.'
  if (['grok', 'google'].includes(id) && ['ask', 'plan'].includes(mode)) return `${providerLabel(id)} is unavailable for restricted ${mode} calls.`
  return ''
}
