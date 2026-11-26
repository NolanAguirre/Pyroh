export const getTtsMode = (settings, config) =>
  settings?.ttsMode === 'cloud' && config?.wavenetAvailable === true ? 'cloud' : 'local'

export const getTtsPath = (mode, resource) =>
  `/api/voice/${mode === 'cloud' ? 'wavenet/' : ''}${resource}`

export const getTtsSelection = (settings, mode) => {
  const savedMode = settings?.ttsMode === 'cloud' ? 'cloud' : 'local'
  if (mode !== savedMode) return { voice: '', speakerId: '' }
  return { voice: settings?.ttsVoice || '', speakerId: settings?.ttsSpeakerId ?? '' }
}
